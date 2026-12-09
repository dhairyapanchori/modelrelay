import { describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { parseEnv } from '@modelrelay/config';
import type {
  ObservabilityOverview,
  ObservabilityProvidersResponse,
  ObservabilityRequestsResponse,
  ObservabilityTimeseriesResponse,
} from '@modelrelay/contracts';
import { buildApp } from '../../app.js';
import type { CircuitBreakerStore } from '../../services/circuit-breaker.js';
import {
  ObservabilityService,
  InMemoryObservabilityRepository,
} from '../../services/observability.js';
import { InMemoryAccountingRepository } from '../../test-helpers/in-memory-accounting.js';
import { FakeRateLimiter, InMemoryAuthRepository } from '../../test-helpers/in-memory-auth.js';

const TEST_ADMIN_SECRET = 'phase7-test-admin-secret-at-least-32-chars!!';

function createTestEnv(adminSecret = TEST_ADMIN_SECRET) {
  return parseEnv({
    NODE_ENV: 'test',
    ADMIN_SECRET: adminSecret,
    DATABASE_URL: 'postgresql://modelrelay:modelrelay@127.0.0.1:5432/modelrelay',
    REDIS_URL: 'redis://127.0.0.1:6379',
  });
}

describe('Admin Observability Routes', () => {
  async function setupFixture(options?: { failingCircuitStore?: boolean; adminSecret?: string }) {
    const authRepo = new InMemoryAuthRepository();
    const accountingRepo = new InMemoryAccountingRepository(authRepo);
    const observabilityRepo = new InMemoryObservabilityRepository(accountingRepo, authRepo);
    const rateLimiter = new FakeRateLimiter();

    const tenantA = await authRepo.createTenant({
      name: 'Alpha AI',
      slug: 'alpha-ai',
      requestsPerMinute: 600,
    });
    const tenantB = await authRepo.createTenant({
      name: 'Beta Labs',
      slug: 'beta-labs',
      requestsPerMinute: 600,
    });
    accountingRepo.tenantBudgets.set(tenantA.id, {
      id: tenantA.id,
      dailyBudgetUsd: new Prisma.Decimal('25.00'),
      monthlyBudgetUsd: new Prisma.Decimal('250.00'),
    });
    accountingRepo.tenantBudgets.set(tenantB.id, {
      id: tenantB.id,
      dailyBudgetUsd: null,
      monthlyBudgetUsd: null,
    });

    const now = new Date();
    accountingRepo.usageRecords.set('req-1', {
      id: 'u1',
      requestId: 'req-1',
      tenantId: tenantA.id,
      apiKeyId: 'key-1',
      providerId: 'openai',
      modelId: 'gpt-6.2-sol',
      requestedModelAlias: 'modelrelay/standard',
      attemptCount: 1,
      fallbackUsed: false,
      traceId: '0123456789abcdef0123456789abcdef',
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
      usageSource: 'REPORTED',
      costAmount: new Prisma.Decimal('0.00120000'),
      currency: 'USD',
      pricingId: 'p1',
      pricingVersion: 'v1',
      latencyMs: 120,
      status: 'SUCCEEDED',
      errorCode: null,
      createdAt: new Date(now.getTime() - 10 * 60 * 1000),
    });

    accountingRepo.usageRecords.set('req-2', {
      id: 'u2',
      requestId: 'req-2',
      tenantId: tenantA.id,
      apiKeyId: 'key-1',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-5-5',
      requestedModelAlias: 'modelrelay/standard',
      attemptCount: 3,
      fallbackUsed: true,
      traceId: 'fedcba9876543210fedcba9876543210',
      inputTokens: 200,
      outputTokens: 100,
      totalTokens: 300,
      usageSource: 'REPORTED',
      costAmount: new Prisma.Decimal('0.00300000'),
      currency: 'USD',
      pricingId: 'p2',
      pricingVersion: 'v1',
      latencyMs: 420,
      status: 'SUCCEEDED',
      errorCode: null,
      createdAt: new Date(now.getTime() - 5 * 60 * 1000),
    });

    accountingRepo.usageRecords.set('req-3', {
      id: 'u3',
      requestId: 'req-3',
      tenantId: tenantB.id,
      apiKeyId: 'key-2',
      providerId: 'mock',
      modelId: 'mock-deterministic-v1',
      requestedModelAlias: 'modelrelay/mock',
      attemptCount: 1,
      fallbackUsed: false,
      traceId: null,
      inputTokens: 40,
      outputTokens: 20,
      totalTokens: 60,
      usageSource: 'ESTIMATED',
      costAmount: null,
      currency: 'USD',
      pricingId: null,
      pricingVersion: null,
      latencyMs: 15,
      status: 'FAILED',
      errorCode: 'PROVIDER_TIMEOUT',
      createdAt: new Date(now.getTime() - 2 * 60 * 1000),
    });

    const failingStore: CircuitBreakerStore | undefined = options?.failingCircuitStore
      ? {
          acquirePermission: () => Promise.reject(new Error('Redis connection refused')),
          recordSuccess: () => Promise.reject(new Error('Redis connection refused')),
          recordFailure: () => Promise.reject(new Error('Redis connection refused')),
          peekState: () => Promise.reject(new Error('Redis connection refused')),
        }
      : undefined;

    const app = await buildApp({
      env: createTestEnv(options?.adminSecret),
      dependencies: {
        checkPostgres: () => Promise.resolve({ status: 'up' as const, latencyMs: 1 }),
        checkRedis: () => Promise.resolve({ status: 'up' as const, latencyMs: 1 }),
      },
      authRepository: authRepo,
      pricingRepository: accountingRepo,
      accountingRepository: accountingRepo,
      observabilityRepository: observabilityRepo,
      rateLimiter,
      ...(failingStore ? { circuitBreakerStore: failingStore } : {}),
      enableLogging: false,
    });

    return { app, tenantA, tenantB };
  }

  it('requires valid x-admin-secret and rejects placeholder secret', async () => {
    const { app } = await setupFixture();
    const unauth = await app.inject({
      method: 'GET',
      url: '/v1/admin/observability/overview',
    });
    expect(unauth.statusCode).toBe(401);

    const { app: unconfiguredApp } = await setupFixture({
      adminSecret: 'replace-with-a-secure-random-secret-min-32-chars',
    });
    const unconfigured = await unconfiguredApp.inject({
      method: 'GET',
      url: '/v1/admin/observability/overview',
      headers: { 'x-admin-secret': 'replace-with-a-secure-random-secret-min-32-chars' },
    });
    expect(unconfigured.statusCode).toBe(503);

    await app.close();
    await unconfiguredApp.close();
  });

  it('reconciles overview aggregates with persisted UsageRecord rows', async () => {
    const { app } = await setupFixture();
    const res = await app.inject({
      method: 'GET',
      url: '/v1/admin/observability/overview?range=24h',
      headers: { 'x-admin-secret': TEST_ADMIN_SECRET },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<ObservabilityOverview>();

    expect(body.totalRequests).toBe(3);
    expect(body.successfulRequests).toBe(2);
    expect(body.failedRequests).toBe(1);
    expect(body.fallbackCount).toBe(1);
    expect(body.reportedInputTokens).toBe(300);
    expect(body.reportedOutputTokens).toBe(150);
    expect(body.estimatedTokens).toBe(60);
    expect(body.knownTotalCostUsd).toBe('0.0042');
    expect(body.unknownCostRequests).toBe(1);
    expect(body.activeTenants).toBe(2);
    expect(body.teamBreakdown).toHaveLength(2);
    expect(body.providerBreakdown).toHaveLength(3);

    await app.close();
  });

  it('returns timeseries buckets and provider status with UNKNOWN when Redis is unavailable', async () => {
    const { app } = await setupFixture({ failingCircuitStore: true });

    const tsRes = await app.inject({
      method: 'GET',
      url: '/v1/admin/observability/timeseries?range=24h',
      headers: { 'x-admin-secret': TEST_ADMIN_SECRET },
    });
    expect(tsRes.statusCode).toBe(200);
    const tsBody = tsRes.json<ObservabilityTimeseriesResponse>();
    expect(tsBody.bucketInterval).toBe('hour');
    expect(tsBody.points.length).toBeGreaterThanOrEqual(1);

    const provRes = await app.inject({
      method: 'GET',
      url: '/v1/admin/observability/providers?range=24h',
      headers: { 'x-admin-secret': TEST_ADMIN_SECRET },
    });
    expect(provRes.statusCode).toBe(200);
    const provBody = provRes.json<ObservabilityProvidersResponse>();
    const mockStatus = provBody.providers.find((p) => p.providerId === 'mock');
    expect(mockStatus?.circuitState).toBe('UNKNOWN');
    expect(mockStatus?.configured).toBe(true);

    await app.close();
  });

  it('supports paginated and filtered request logs without leaking secrets or prompts', async () => {
    const { app, tenantA } = await setupFixture();

    const res = await app.inject({
      method: 'GET',
      url: `/v1/admin/observability/requests?tenantId=${tenantA.id}&fallbackUsed=true&page=1&pageSize=10`,
      headers: { 'x-admin-secret': TEST_ADMIN_SECRET },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<ObservabilityRequestsResponse>();
    expect(body.pagination.total).toBe(1);
    expect(body.data[0]?.requestId).toBe('req-2');
    expect(body.data[0]?.fallbackUsed).toBe(true);
    expect(body.data[0]?.attemptCount).toBe(3);
    expect(JSON.stringify(body)).not.toContain('mr_live_');
    expect(JSON.stringify(body)).not.toContain(TEST_ADMIN_SECRET);

    await app.close();
  });

  it('verifies ObservabilityService export is instantiable', () => {
    expect(ObservabilityService).toBeTypeOf('function');
  });
});
