import { randomUUID } from 'node:crypto';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import type { EnvConfig } from '@modelrelay/config';
import type { ApiErrorResponse } from '@modelrelay/contracts';
import { AppError, LOG_REDACT_PATHS, RateLimitExceededError } from '@modelrelay/core';
import Fastify, { type FastifyInstance } from 'fastify';
import type { ReadinessDependencies } from './infra/dependencies.js';
import { createNoopTelemetry, type TelemetryService } from './observability/telemetry.js';
import { createAdminAuthPreHandler } from './plugins/admin-auth.js';
import { createGatewayAuthPreHandler } from './plugins/api-key-auth.js';
import {
  PrismaAccountingRepository,
  type AccountingRepository,
} from './repositories/accounting-repository.js';
import { PrismaAuthRepository, type AuthRepository } from './repositories/auth-repository.js';
import { adminApiKeyRoutes } from './routes/admin/api-keys.js';
import { adminAuditRoutes } from './routes/admin/audit-logs.js';
import { adminAuthRoutes } from './routes/admin/auth.js';
import { adminBudgetRoutes } from './routes/admin/budgets.js';
import { adminObservabilityRoutes } from './routes/admin/observability.js';
import { adminPricingRoutes } from './routes/admin/pricing.js';
import { adminTenantRoutes } from './routes/admin/tenants.js';
import { adminUsageRoutes } from './routes/admin/usage.js';
import { healthRoutes } from './routes/health.js';
import { v1ChatRoutes } from './routes/v1/chat.js';
import { v1ModelsRoutes } from './routes/v1/models.js';
import {
  AdminAuditService,
  InMemoryAdminAuditRepository,
  PrismaAdminAuditRepository,
  type AdminAuditRepository,
} from './services/admin-audit.js';
import {
  AdminSessionService,
  InMemoryAdminSessionStore,
  RedisAdminSessionStore,
  type AdminSessionStore,
} from './services/admin-sessions.js';
import { ApiKeyService } from './services/api-keys.js';
import { BudgetReservationService } from './services/budget-reservations.js';
import {
  CircuitBreakerManager,
  InMemoryCircuitBreakerStore,
  RedisCircuitBreakerStore,
  type CircuitBreakerStore,
} from './services/circuit-breaker.js';
import { createDefaultModelResolver, GatewayService } from './services/gateway.js';
import {
  ObservabilityService,
  PrismaObservabilityRepository,
  type ObservabilityRepository,
} from './services/observability.js';
import {
  PricingService,
  PrismaPricingRepository,
  type PricingRepository,
} from './services/pricing.js';
import { ProviderConcurrencyLimiter } from './services/provider-concurrency.js';
import { RedisRateLimiter, type RateLimiter } from './services/rate-limiter.js';
import { ResilientProviderExecutor } from './services/resilient-provider-executor.js';
import { RetryPolicy } from './services/retry-policy.js';
import { TenantService } from './services/tenants.js';
import { Utf8TokenEstimator } from './services/token-estimator.js';
import { UsageAccountingService } from './services/usage-accounting.js';

export interface BuildAppOptions {
  env: EnvConfig;
  dependencies: Pick<ReadinessDependencies, 'checkPostgres' | 'checkRedis'> &
    Partial<Pick<ReadinessDependencies, 'prisma' | 'redis'>>;
  gateway?: GatewayService;
  authRepository?: AuthRepository;
  pricingRepository?: PricingRepository;
  accountingRepository?: AccountingRepository;
  observabilityRepository?: ObservabilityRepository;
  adminAuditRepository?: AdminAuditRepository;
  adminSessionStore?: AdminSessionStore;
  rateLimiter?: RateLimiter;
  circuitBreakerStore?: CircuitBreakerStore;
  concurrencyLimiter?: ProviderConcurrencyLimiter;
  telemetry?: TelemetryService;
  enableLogging?: boolean;
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const { env, dependencies, enableLogging = true } = options;
  const telemetry = options.telemetry ?? createNoopTelemetry();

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

  const circuitBreakerStore =
    options.circuitBreakerStore ??
    (dependencies.redis
      ? new RedisCircuitBreakerStore(dependencies.redis)
      : new InMemoryCircuitBreakerStore());

  const circuitBreaker = new CircuitBreakerManager(circuitBreakerStore, {
    failureThreshold: env.CIRCUIT_BREAKER_FAILURE_THRESHOLD,
    failureWindowMs: env.CIRCUIT_BREAKER_FAILURE_WINDOW_MS,
    openMs: env.CIRCUIT_BREAKER_OPEN_MS,
    halfOpenMaxCalls: env.CIRCUIT_BREAKER_HALF_OPEN_MAX_CALLS,
  });

  const concurrencyLimiter =
    options.concurrencyLimiter ??
    new ProviderConcurrencyLimiter({
      maxConcurrency: env.PROVIDER_MAX_CONCURRENCY,
      maxQueue: env.PROVIDER_MAX_QUEUE,
      queueTimeoutMs: env.PROVIDER_QUEUE_TIMEOUT_MS,
    });

  const retryPolicy = new RetryPolicy({
    maxAttempts: env.RETRY_MAX_ATTEMPTS_PER_PROVIDER,
    baseDelayMs: env.RETRY_BASE_DELAY_MS,
    maxDelayMs: env.RETRY_MAX_DELAY_MS,
  });

  const executor = new ResilientProviderExecutor(
    circuitBreaker,
    concurrencyLimiter,
    retryPolicy,
    {
      requestTimeoutMs: env.GATEWAY_REQUEST_TIMEOUT_MS,
    },
    undefined,
    telemetry,
  );

  const gateway = options.gateway ?? new GatewayService(createDefaultModelResolver(env), executor);

  const pricingRepository =
    options.pricingRepository ??
    (dependencies.prisma ? new PrismaPricingRepository(dependencies.prisma) : undefined);

  const accountingRepository =
    options.accountingRepository ??
    (dependencies.prisma ? new PrismaAccountingRepository(dependencies.prisma) : undefined);

  const observabilityRepository =
    options.observabilityRepository ??
    (dependencies.prisma ? new PrismaObservabilityRepository(dependencies.prisma) : undefined);

  const allowedOrigins =
    env.CORS_ORIGIN === '*' ? [] : env.CORS_ORIGIN.split(',').map((o) => o.trim());

  const adminSessionStore =
    options.adminSessionStore ??
    (dependencies.redis
      ? new RedisAdminSessionStore(dependencies.redis)
      : new InMemoryAdminSessionStore());

  const adminSessionService = new AdminSessionService(
    adminSessionStore,
    env.ADMIN_SECRET,
    env.ADMIN_SESSION_TTL_SECONDS,
    env.ADMIN_LOGIN_RPM,
  );

  const adminAuditRepository =
    options.adminAuditRepository ??
    (dependencies.prisma
      ? new PrismaAdminAuditRepository(dependencies.prisma)
      : new InMemoryAdminAuditRepository());

  const adminAuditService = new AdminAuditService(adminAuditRepository);

  const tenantService = new TenantService(authRepository, env.DEFAULT_TENANT_RPM);
  const apiKeyService = new ApiKeyService(authRepository, env.DEFAULT_API_KEY_RPM);
  const gatewayAuth = createGatewayAuthPreHandler(apiKeyService, rateLimiter, telemetry);
  const adminAuth = createAdminAuthPreHandler({
    adminSecret: env.ADMIN_SECRET,
    adminSecretHeaderEnabled: env.ADMIN_SECRET_HEADER_ENABLED,
    sessionService: adminSessionService,
    allowedOrigins,
  });

  let pricingService: PricingService | undefined;
  let budgetService: BudgetReservationService | undefined;
  let usageAccounting: UsageAccountingService | undefined;

  if (pricingRepository && accountingRepository) {
    pricingService = new PricingService(pricingRepository);
    const tokenEstimator = new Utf8TokenEstimator({
      charsPerToken: env.TOKEN_ESTIMATOR_CHARS_PER_TOKEN,
      messageOverheadTokens: env.TOKEN_ESTIMATOR_MESSAGE_OVERHEAD,
      defaultMaxTokens: env.PROVIDER_DEFAULT_MAX_TOKENS,
    });
    budgetService = new BudgetReservationService(
      accountingRepository,
      pricingService,
      tokenEstimator,
      {
        bufferBps: env.BUDGET_RESERVATION_BUFFER_BPS,
        ttlSeconds: env.BUDGET_RESERVATION_TTL_SECONDS,
      },
    );
    usageAccounting = new UsageAccountingService(accountingRepository, budgetService, telemetry);
  }

  const app = Fastify({
    bodyLimit: env.BODY_LIMIT_BYTES,
    trustProxy: env.TRUST_PROXY,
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

  app.addHook('onResponse', (request, reply, done) => {
    const routeTemplate = request.routeOptions.url || 'unmatched';
    const durationSec = Math.max(0, reply.elapsedTime / 1000);
    telemetry.recordHttpRequest(request.method, routeTemplate, reply.statusCode, durationSec);
    const traceCtx = telemetry.getActiveTraceContext();
    if (traceCtx) {
      request.log.debug(
        {
          requestId: request.id,
          traceId: traceCtx.traceId,
          spanId: traceCtx.spanId,
          method: request.method,
          route: routeTemplate,
          statusCode: reply.statusCode,
        },
        'Request trace correlation',
      );
    }

    if (
      routeTemplate.startsWith('/v1/admin/') &&
      !routeTemplate.startsWith('/v1/admin/auth/') &&
      (request.method === 'POST' ||
        request.method === 'PATCH' ||
        request.method === 'PUT' ||
        request.method === 'DELETE')
    ) {
      const params = request.params as Record<string, string | undefined>;
      const resourceId = params.tenantId ?? params.apiKeyId ?? null;
      void adminAuditService.log({
        action: `${request.method} ${routeTemplate}`,
        actor: request.adminActor ?? 'unauthenticated',
        resourceType: routeTemplate.includes('api-keys')
          ? 'api_key'
          : routeTemplate.includes('tenants')
            ? 'tenant'
            : routeTemplate.includes('pricing')
              ? 'pricing'
              : null,
        resourceId,
        requestId: request.id,
        traceId: traceCtx?.traceId ?? null,
        outcome: reply.statusCode < 400 ? 'SUCCEEDED' : 'FAILED',
        metadata: { statusCode: reply.statusCode },
      });
    }
    done();
  });

  app.addHook('onClose', async () => {
    await concurrencyLimiter.shutdown(env.PROVIDER_SHUTDOWN_GRACE_MS);
  });

  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    hsts: env.NODE_ENV === 'production' ? { maxAge: 31536000, includeSubDomains: true } : false,
    referrerPolicy: { policy: 'no-referrer' },
  });

  await app.register(cors, {
    origin: env.CORS_ORIGIN === '*' ? true : allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'content-type',
      'authorization',
      'x-api-key',
      'x-admin-secret',
      'x-csrf-token',
    ],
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
  await app.register(adminAuthRoutes, {
    sessionService: adminSessionService,
    auditService: adminAuditService,
    isProduction: env.NODE_ENV === 'production',
    sessionTtlSeconds: env.ADMIN_SESSION_TTL_SECONDS,
    allowedOrigins,
  });
  await app.register(adminAuditRoutes, { auditService: adminAuditService, adminAuth });
  await app.register(adminTenantRoutes, { tenantService, adminAuth });
  await app.register(adminApiKeyRoutes, { apiKeyService, adminAuth });

  if (pricingService && budgetService && usageAccounting) {
    await app.register(adminPricingRoutes, { pricingService, adminAuth });
    await app.register(adminBudgetRoutes, { budgetService, adminAuth });
    await app.register(adminUsageRoutes, { usageAccounting, adminAuth });
  }

  if (observabilityRepository) {
    const configuredProviders = [
      'mock',
      ...(env.OPENAI_API_KEY ? ['openai'] : []),
      ...(env.ANTHROPIC_API_KEY ? ['anthropic'] : []),
    ];
    const observabilityService = new ObservabilityService(
      observabilityRepository,
      circuitBreaker,
      concurrencyLimiter,
      configuredProviders,
    );
    await app.register(adminObservabilityRoutes, { observabilityService, adminAuth });
  }

  await app.register(v1ChatRoutes, {
    gateway,
    gatewayAuth,
    ...(usageAccounting ? { usageAccounting } : {}),
  });
  await app.register(v1ModelsRoutes, { gateway, gatewayAuth });

  return app;
}
