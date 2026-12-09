import { randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import type { EnvConfig } from '@modelrelay/config';
import type { ApiErrorResponse } from '@modelrelay/contracts';
import { AppError, LOG_REDACT_PATHS } from '@modelrelay/core';
import Fastify, { type FastifyInstance } from 'fastify';
import type { ReadinessDependencies } from './infra/dependencies.js';
import { healthRoutes } from './routes/health.js';
import { v1ChatRoutes } from './routes/v1/chat.js';
import { v1ModelsRoutes } from './routes/v1/models.js';
import { createDefaultModelResolver, GatewayService } from './services/gateway.js';

export interface BuildAppOptions {
  env: EnvConfig;
  dependencies: Pick<ReadinessDependencies, 'checkPostgres' | 'checkRedis'>;
  gateway?: GatewayService;
  enableLogging?: boolean;
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const { env, dependencies, enableLogging = true } = options;
  const gateway = options.gateway ?? new GatewayService(createDefaultModelResolver(env));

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
  await app.register(v1ChatRoutes, { gateway });
  await app.register(v1ModelsRoutes, { gateway });

  return app;
}
