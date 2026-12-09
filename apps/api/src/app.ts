import { randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import type { EnvConfig } from '@modelrelay/config';
import type { ApiErrorResponse } from '@modelrelay/contracts';
import { AppError, LOG_REDACT_PATHS, RateLimitExceededError } from '@modelrelay/core';
import Fastify, { type FastifyInstance } from 'fastify';
import type { ReadinessDependencies } from './infra/dependencies.js';
import { createAdminAuthPreHandler } from './plugins/admin-auth.js';
import { createGatewayAuthPreHandler } from './plugins/api-key-auth.js';
import { PrismaAuthRepository, type AuthRepository } from './repositories/auth-repository.js';
import { adminApiKeyRoutes } from './routes/admin/api-keys.js';
import { adminTenantRoutes } from './routes/admin/tenants.js';
import { healthRoutes } from './routes/health.js';
import { v1ChatRoutes } from './routes/v1/chat.js';
import { v1ModelsRoutes } from './routes/v1/models.js';
import { ApiKeyService } from './services/api-keys.js';
import { createDefaultModelResolver, GatewayService } from './services/gateway.js';
import { RedisRateLimiter, type RateLimiter } from './services/rate-limiter.js';
import { TenantService } from './services/tenants.js';

export interface BuildAppOptions {
  env: EnvConfig;
  dependencies: Pick<ReadinessDependencies, 'checkPostgres' | 'checkRedis'> &
    Partial<Pick<ReadinessDependencies, 'prisma' | 'redis'>>;
  gateway?: GatewayService;
  authRepository?: AuthRepository;
  rateLimiter?: RateLimiter;
  enableLogging?: boolean;
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const { env, dependencies, enableLogging = true } = options;
  const gateway = options.gateway ?? new GatewayService(createDefaultModelResolver(env));

  const authRepository =
    options.authRepository ??
    (dependencies.prisma ? new PrismaAuthRepository(dependencies.prisma) : undefined);
  if (!authRepository) {
    throw new Error('BuildAppOptions requires dependencies.prisma or authRepository');
  }

  const rateLimiter =
    options.rateLimiter ??
    (dependencies.redis ? new RedisRateLimiter(dependencies.redis) : undefined);
  if (!rateLimiter) {
    throw new Error('BuildAppOptions requires dependencies.redis or rateLimiter');
  }

  const tenantService = new TenantService(authRepository, env.DEFAULT_TENANT_RPM);
  const apiKeyService = new ApiKeyService(authRepository, env.DEFAULT_API_KEY_RPM);
  const gatewayAuth = createGatewayAuthPreHandler(apiKeyService, rateLimiter);
  const adminAuth = createAdminAuthPreHandler(env.ADMIN_SECRET);

  const app = Fastify({
    bodyLimit: env.BODY_LIMIT_BYTES,
    genReqId: () => randomUUID(),
    logger: enableLogging
      ? {
          level: env.LOG_LEVEL,
          redact: {
            paths: LOG_REDACT_PATHS,
            censor: '[REDACTED]',
          },
        }
      : false,
  });

  app.addHook('onSend', async (request, reply, payload) => {
    void reply.header('x-request-id', request.id);
    return payload;
  });

  await app.register(cors, {
    origin: env.CORS_ORIGIN === '*' ? true : env.CORS_ORIGIN.split(',').map((o) => o.trim()),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });

  app.setNotFoundHandler((request, reply) => {
    const payload: ApiErrorResponse = {
      error: {
        code: 'NOT_FOUND',
        message: `Route ${request.method} ${request.url} not found`,
        requestId: request.id,
      },
    };
    return reply.code(404).send(payload);
  });

  app.setErrorHandler((error, request, reply) => {
    const statusCode =
      error instanceof AppError
        ? error.statusCode
        : typeof (error as { statusCode?: unknown }).statusCode === 'number'
          ? (error as { statusCode: number }).statusCode
          : 500;

    const code = error instanceof AppError ? error.code : 'INTERNAL_ERROR';

    if (error instanceof RateLimitExceededError) {
      for (const [headerName, headerValue] of Object.entries(error.headers)) {
        void reply.header(headerName, headerValue);
      }
    }

    if (statusCode >= 500) {
      request.log.error({ err: error, requestId: request.id }, 'Unhandled request error');
    }

    const message =
      statusCode >= 500 && !(error instanceof AppError)
        ? 'Internal server error'
        : error instanceof Error
          ? error.message
          : 'Request error';

    const payload: ApiErrorResponse = {
      error: {
        code,
        message,
        requestId: request.id,
      },
    };
    return reply.code(statusCode).send(payload);
  });

  await app.register(healthRoutes, { dependencies });
  await app.register(adminTenantRoutes, { tenantService, adminAuth });
  await app.register(adminApiKeyRoutes, { apiKeyService, adminAuth });
  await app.register(v1ChatRoutes, { gateway, gatewayAuth });
  await app.register(v1ModelsRoutes, { gateway, gatewayAuth });

  return app;
}
