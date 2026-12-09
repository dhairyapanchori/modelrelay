import { parseEnv } from '@modelrelay/config';
import {
  apiErrorResponseSchema,
  chatCompletionResponseSchema,
  createApiKeyResponseSchema,
  modelsListResponseSchema,
  tenantBudgetSummarySchema,
  tenantResponseSchema,
  usageListResponseSchema,
} from '@modelrelay/contracts';
import { AllProvidersUnavailableError, ProviderExecutionError } from '@modelrelay/core';
import {
  ModelResolver,
  ProviderAdapterError,
  ProviderRegistry,
  type ProviderAdapter,
} from '@modelrelay/providers';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { InMemoryAccountingRepository } from '../test-helpers/in-memory-accounting.js';
import { FakeRateLimiter, InMemoryAuthRepository } from '../test-helpers/in-memory-auth.js';
import { CircuitBreakerManager, InMemoryCircuitBreakerStore } from './circuit-breaker.js';
import { GatewayService } from './gateway.js';
import { ProviderConcurrencyLimiter } from './provider-concurrency.js';
import { ResilientProviderExecutor } from './resilient-provider-executor.js';
import { RetryPolicy } from './retry-policy.js';

const ADMIN_SECRET = 'test-admin-secret-at-least-32-chars-long';

const mockDependencies = {
  checkPostgres: () => Promise.resolve({ status: 'up' as const, latencyMs: 1 }),
  checkRedis: () => Promise.resolve({ status: 'up' as const, latencyMs: 1 }),
};

describe('ResilientProviderExecutor & Phase 5 Fallback Accounting', () => {
  it('fails over from primary to fallback on retryable failure and preserves public alias', async () => {
    const primaryAdapter: ProviderAdapter = {
      descriptor: { id: 'openai', displayName: 'OpenAI', capabilities: ['chat'] },
      supportedModels: [{ id: 'gpt-6.2-sol', displayName: 'OpenAI', capabilities: ['chat'] }],
      validateConfig: () => true,
      completeChat: vi.fn(() =>
        Promise.reject(
          new ProviderAdapterError({
            providerId: 'openai',
            code: 'PROVIDER_UNAVAILABLE',
            message: 'OpenAI 503',
            statusCode: 503,
            retryable: true,
          }),
        ),
      ),
    };

    const fallbackAdapter: ProviderAdapter = {
      descriptor: { id: 'anthropic', displayName: 'Anthropic', capabilities: ['chat'] },
      supportedModels: [
        { id: 'claude-sonnet-5-5', displayName: 'Anthropic', capabilities: ['chat'] },
      ],
      validateConfig: () => true,
      completeChat: vi.fn(() =>
        Promise.resolve({
          providerId: 'anthropic' as const,
          model: 'claude-sonnet-5-5',
          content: 'Fallback response from Anthropic',
          finishReason: 'stop' as const,
          usage: { promptTokens: 1000, completionTokens: 500, totalTokens: 1500, estimated: false },
        }),
      ),
    };

    const registry = new ProviderRegistry();
    registry.register(primaryAdapter);
    registry.register(fallbackAdapter);
    const resolver = new ModelResolver(registry);
    resolver.registerRoutePolicy({
      alias: 'modelrelay/standard',
      candidates: [
        { providerId: 'openai', targetModel: 'gpt-6.2-sol' },
        { providerId: 'anthropic', targetModel: 'claude-sonnet-5-5' },
      ],
      ownedBy: 'modelrelay',
      created: 1700000000,
    });

    const executor = new ResilientProviderExecutor(
      new CircuitBreakerManager(new InMemoryCircuitBreakerStore(), {
        failureThreshold: 2,
        failureWindowMs: 30000,
        openMs: 30000,
        halfOpenMaxCalls: 1,
      }),
      new ProviderConcurrencyLimiter({ maxConcurrency: 5, maxQueue: 5, queueTimeoutMs: 500 }),
      new RetryPolicy(
        { maxAttempts: 2, baseDelayMs: 10, maxDelayMs: 50 },
        { sleep: () => Promise.resolve(), random: () => 0 },
      ),
      { requestTimeoutMs: 30000 },
    );

    const authRepo = new InMemoryAuthRepository();
    const accountingRepo = new InMemoryAccountingRepository(authRepo);
    const env = parseEnv({ NODE_ENV: 'test', ADMIN_SECRET });

    const app = await buildApp({
      env,
      enableLogging: false,
      dependencies: mockDependencies,
      authRepository: authRepo,
      pricingRepository: accountingRepo,
      accountingRepository: accountingRepo,
      rateLimiter: new FakeRateLimiter(),
      gateway: new GatewayService(resolver, executor),
    });

    const tenant = tenantResponseSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/admin/tenants',
          headers: { 'x-admin-secret': ADMIN_SECRET },
          payload: { name: 'Fallback Team', slug: 'fallback-team' },
        })
      ).json(),
    );
    const key = createApiKeyResponseSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: `/v1/admin/tenants/${tenant.id}/api-keys`,
          headers: { 'x-admin-secret': ADMIN_SECRET },
          payload: { name: 'Key' },
        })
      ).json(),
    );

    // Configure DIFFERENT prices: OpenAI = $2/$8, Anthropic = $4/$16
    await app.inject({
      method: 'POST',
      url: '/v1/admin/pricing',
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: {
        providerId: 'openai',
        modelId: 'gpt-6.2-sol',
        inputPricePerMillion: '2.00',
        outputPricePerMillion: '8.00',
        currency: 'USD',
        version: 'openai-v1',
      },
    });
    await app.inject({
      method: 'POST',
      url: '/v1/admin/pricing',
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: {
        providerId: 'anthropic',
        modelId: 'claude-sonnet-5-5',
        inputPricePerMillion: '4.00',
        outputPricePerMillion: '16.00',
        currency: 'USD',
        version: 'anthropic-v1',
      },
    });

    await app.inject({
      method: 'PATCH',
      url: `/v1/admin/tenants/${tenant.id}/budgets`,
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: { dailyBudgetUsd: '1.00' },
    });

    // Logical route appears in /v1/models
    const modelsRes = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { 'x-api-key': key.apiKey },
    });
    expect(modelsListResponseSchema.parse(modelsRes.json()).data.map((m) => m.id)).toContain(
      'modelrelay/standard',
    );

    // Request succeeds via fallback:
    // - Reserved using max candidate price (anthropic-v1)
    // - Settled using actual selected provider pricing (anthropic: 1000/1M*4 + 500/1M*16 = $0.012)
    // - Public response.model remains "modelrelay/standard"
    const chatRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': key.apiKey },
      payload: {
        model: 'modelrelay/standard',
        messages: [{ role: 'user', content: 'Test fallback' }],
        max_tokens: 100,
      },
    });
    expect(chatRes.statusCode).toBe(200);
    const body = chatCompletionResponseSchema.parse(chatRes.json());
    expect(body.model).toBe('modelrelay/standard');
    expect(body.choices[0]?.message.content).toBe('Fallback response from Anthropic');

    // Only ONE reservation & ONE usage record created, settled at Anthropic's pricing!
    expect(accountingRepo.reservations.size).toBe(1);
    const usage = usageListResponseSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/admin/tenants/${tenant.id}/usage`,
          headers: { 'x-admin-secret': ADMIN_SECRET },
        })
      ).json(),
    );
    expect(usage.data).toHaveLength(1);
    expect(usage.data[0]?.providerId).toBe('anthropic');
    expect(usage.data[0]?.pricingVersion).toBe('anthropic-v1');
    expect(usage.data[0]?.costAmount).toBe('0.01200000');

    const budget = tenantBudgetSummarySchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/admin/tenants/${tenant.id}/budgets`,
          headers: { 'x-admin-secret': ADMIN_SECRET },
        })
      ).json(),
    );
    expect(budget.dailySpentUsd).toBe('0.01200000');
    expect(budget.dailyReservedUsd).toBe('0.00000000');

    await app.close();
  });

  it('does not fallback on non-retryable auth failure and fails closed if fallback pricing is missing', async () => {
    const authFailPrimary: ProviderAdapter = {
      descriptor: { id: 'openai', displayName: 'OpenAI', capabilities: ['chat'] },
      supportedModels: [{ id: 'gpt-6.2-sol', displayName: 'OpenAI', capabilities: ['chat'] }],
      validateConfig: () => true,
      completeChat: vi.fn(() =>
        Promise.reject(
          new ProviderAdapterError({
            providerId: 'openai',
            code: 'PROVIDER_AUTH_ERROR',
            message: 'Bad key',
            statusCode: 502,
            retryable: false,
          }),
        ),
      ),
    };
    const fallbackSpy = vi.fn();
    const fallbackAdapter: ProviderAdapter = {
      descriptor: { id: 'anthropic', displayName: 'Anthropic', capabilities: ['chat'] },
      supportedModels: [
        { id: 'claude-sonnet-5-5', displayName: 'Anthropic', capabilities: ['chat'] },
      ],
      validateConfig: () => true,
      completeChat: fallbackSpy,
    };

    const registry = new ProviderRegistry();
    registry.register(authFailPrimary);
    registry.register(fallbackAdapter);
    const resolver = new ModelResolver(registry);
    resolver.registerRoutePolicy({
      alias: 'modelrelay/standard',
      candidates: [
        { providerId: 'openai', targetModel: 'gpt-6.2-sol' },
        { providerId: 'anthropic', targetModel: 'claude-sonnet-5-5' },
      ],
      ownedBy: 'modelrelay',
      created: 1700000000,
    });

    const executor = new ResilientProviderExecutor(
      new CircuitBreakerManager(new InMemoryCircuitBreakerStore(), {
        failureThreshold: 5,
        failureWindowMs: 30000,
        openMs: 30000,
        halfOpenMaxCalls: 1,
      }),
      new ProviderConcurrencyLimiter({ maxConcurrency: 5, maxQueue: 5, queueTimeoutMs: 500 }),
      new RetryPolicy({ maxAttempts: 2, baseDelayMs: 10, maxDelayMs: 50 }),
      { requestTimeoutMs: 30000 },
    );

    await expect(
      executor.executeRoute({
        route: resolver.resolveRoute('modelrelay/standard'),
        request: { messages: [{ role: 'user', content: 'Hi' }] },
      }),
    ).rejects.toBeInstanceOf(ProviderExecutionError);
    expect(fallbackSpy).not.toHaveBeenCalled();

    // Missing fallback pricing under active budget -> 503 MODEL_PRICING_NOT_CONFIGURED before calling any provider
    const authRepo = new InMemoryAuthRepository();
    const accountingRepo = new InMemoryAccountingRepository(authRepo);
    const app = await buildApp({
      env: parseEnv({ NODE_ENV: 'test', ADMIN_SECRET }),
      enableLogging: false,
      dependencies: mockDependencies,
      authRepository: authRepo,
      pricingRepository: accountingRepo,
      accountingRepository: accountingRepo,
      rateLimiter: new FakeRateLimiter(),
      gateway: new GatewayService(resolver, executor),
    });

    const tenant = tenantResponseSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/admin/tenants',
          headers: { 'x-admin-secret': ADMIN_SECRET },
          payload: { name: 'Team', slug: 'team-no-fb-price' },
        })
      ).json(),
    );
    const key = createApiKeyResponseSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: `/v1/admin/tenants/${tenant.id}/api-keys`,
          headers: { 'x-admin-secret': ADMIN_SECRET },
          payload: { name: 'Key' },
        })
      ).json(),
    );

    // Only price OpenAI, omit Anthropic pricing
    await app.inject({
      method: 'POST',
      url: '/v1/admin/pricing',
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: {
        providerId: 'openai',
        modelId: 'gpt-6.2-sol',
        inputPricePerMillion: '2.00',
        outputPricePerMillion: '8.00',
        currency: 'USD',
        version: 'v1',
      },
    });
    await app.inject({
      method: 'PATCH',
      url: `/v1/admin/tenants/${tenant.id}/budgets`,
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: { dailyBudgetUsd: '5.00' },
    });

    const blockedRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': key.apiKey },
      payload: {
        model: 'modelrelay/standard',
        messages: [{ role: 'user', content: 'Hi' }],
      },
    });
    expect(blockedRes.statusCode).toBe(503);
    expect(apiErrorResponseSchema.parse(blockedRes.json()).error.code).toBe(
      'MODEL_PRICING_NOT_CONFIGURED',
    );
    expect(fallbackSpy).not.toHaveBeenCalled();

    await app.close();
  });

  it('skips OPEN circuit primary and returns ALL_PROVIDERS_UNAVAILABLE when all circuits are open', async () => {
    const store = new InMemoryCircuitBreakerStore();
    const cb = new CircuitBreakerManager(
      store,
      { failureThreshold: 1, failureWindowMs: 30000, openMs: 30000, halfOpenMaxCalls: 1 },
      () => 1000,
    );

    const outage = new ProviderAdapterError({
      providerId: 'openai',
      code: 'PROVIDER_UNAVAILABLE',
      message: '503',
      statusCode: 503,
      retryable: true,
    });
    await cb.recordFailure('openai', outage, false);
    await cb.recordFailure('anthropic', outage, false);

    const registry = new ProviderRegistry();
    registry.register({
      descriptor: { id: 'openai', displayName: 'OpenAI', capabilities: ['chat'] },
      supportedModels: [{ id: 'gpt-6.2-sol', displayName: 'OpenAI', capabilities: ['chat'] }],
      validateConfig: () => true,
      completeChat: vi.fn(),
    });
    registry.register({
      descriptor: { id: 'anthropic', displayName: 'Anthropic', capabilities: ['chat'] },
      supportedModels: [
        { id: 'claude-sonnet-5-5', displayName: 'Anthropic', capabilities: ['chat'] },
      ],
      validateConfig: () => true,
      completeChat: vi.fn(),
    });

    const resolver = new ModelResolver(registry);
    resolver.registerRoutePolicy({
      alias: 'modelrelay/standard',
      candidates: [
        { providerId: 'openai', targetModel: 'gpt-6.2-sol' },
        { providerId: 'anthropic', targetModel: 'claude-sonnet-5-5' },
      ],
      ownedBy: 'modelrelay',
      created: 1700000000,
    });

    const executor = new ResilientProviderExecutor(
      cb,
      new ProviderConcurrencyLimiter({ maxConcurrency: 5, maxQueue: 5, queueTimeoutMs: 500 }),
      new RetryPolicy({ maxAttempts: 2, baseDelayMs: 10, maxDelayMs: 50 }),
      { requestTimeoutMs: 30000 },
      () => 1000,
    );

    await expect(
      executor.executeRoute({
        route: resolver.resolveRoute('modelrelay/standard'),
        request: { messages: [{ role: 'user', content: 'Hi' }] },
      }),
    ).rejects.toBeInstanceOf(AllProvidersUnavailableError);
  });
});
