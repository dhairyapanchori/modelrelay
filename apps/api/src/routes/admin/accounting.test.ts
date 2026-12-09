import { parseEnv } from '@modelrelay/config';
import {
  apiErrorResponseSchema,
  chatCompletionResponseSchema,
  createApiKeyResponseSchema,
  pricingListResponseSchema,
  pricingResponseSchema,
  tenantBudgetSummarySchema,
  tenantResponseSchema,
  usageListResponseSchema,
  usageSummaryResponseSchema,
} from '@modelrelay/contracts';
import {
  MockProvider,
  ModelResolver,
  OpenAIProvider,
  ProviderAdapterError,
  ProviderRegistry,
  type ProviderAdapter,
} from '@modelrelay/providers';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../app.js';
import { GatewayService } from '../../services/gateway.js';
import { InMemoryAccountingRepository } from '../../test-helpers/in-memory-accounting.js';
import { FakeRateLimiter, InMemoryAuthRepository } from '../../test-helpers/in-memory-auth.js';

const ADMIN_SECRET = 'test-admin-secret-at-least-32-chars-long';

const mockDependencies = {
  checkPostgres: () => Promise.resolve({ status: 'up' as const, latencyMs: 1 }),
  checkRedis: () => Promise.resolve({ status: 'up' as const, latencyMs: 1 }),
};

describe('Admin Pricing, Budgets, Usage & Metered Gateway Integration', () => {
  it('enforces budget reservation before provider call, settles REPORTED usage, releases on failure, and exposes admin summaries', async () => {
    const env = parseEnv({ NODE_ENV: 'test', ADMIN_SECRET });
    const authRepo = new InMemoryAuthRepository();
    const accountingRepo = new InMemoryAccountingRepository(authRepo);

    const openAiSpy = vi.fn(() =>
      Promise.resolve({
        output_text: 'Metered response',
        status: 'completed',
        usage: { input_tokens: 1000, output_tokens: 500, total_tokens: 1500 },
      }),
    );

    const registry = new ProviderRegistry();
    registry.register(new MockProvider());
    registry.register(
      new OpenAIProvider({
        apiKey: 'test-key',
        client: { responses: { create: openAiSpy } },
      }),
    );
    const resolver = new ModelResolver(registry);
    resolver.registerAlias({
      alias: 'modelrelay/mock',
      providerId: 'mock',
      targetModel: 'mock-1',
      ownedBy: 'modelrelay',
      created: 1700000000,
    });
    resolver.registerAlias({
      alias: 'openai/gpt-6.2-sol',
      providerId: 'openai',
      targetModel: 'gpt-6.2-sol',
      ownedBy: 'openai',
      created: 1700000000,
    });

    const app = await buildApp({
      env,
      enableLogging: false,
      dependencies: mockDependencies,
      authRepository: authRepo,
      pricingRepository: accountingRepo,
      accountingRepository: accountingRepo,
      rateLimiter: new FakeRateLimiter(),
      gateway: new GatewayService(resolver),
    });

    // 1. Create tenant & API key
    const tenantRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/tenants',
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: { name: 'Metered Team', slug: 'metered-team' },
    });
    const tenant = tenantResponseSchema.parse(tenantRes.json());

    const keyRes = await app.inject({
      method: 'POST',
      url: `/v1/admin/tenants/${tenant.id}/api-keys`,
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: { name: 'Gateway Key' },
    });
    const key = createApiKeyResponseSchema.parse(keyRes.json());

    // 2. Configure pricing via admin API
    const priceRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/pricing',
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: {
        providerId: 'openai',
        modelId: 'gpt-6.2-sol',
        inputPricePerMillion: '2.00',
        outputPricePerMillion: '8.00',
        currency: 'USD',
        version: 'test-2026-12',
      },
    });
    expect(priceRes.statusCode).toBe(201);
    expect(pricingResponseSchema.parse(priceRes.json()).isActive).toBe(true);

    const listPricesRes = await app.inject({
      method: 'GET',
      url: '/v1/admin/pricing',
      headers: { 'x-admin-secret': ADMIN_SECRET },
    });
    expect(listPricesRes.statusCode).toBe(200);
    expect(pricingListResponseSchema.parse(listPricesRes.json())).toHaveLength(1);

    // 3. Configure tight daily budget ($0.01) so 1st request succeeds ($0.006) & 2nd is blocked before provider call!
    const budgetPatchRes = await app.inject({
      method: 'PATCH',
      url: `/v1/admin/tenants/${tenant.id}/budgets`,
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: { dailyBudgetUsd: '0.01', monthlyBudgetUsd: '1.00' },
    });
    expect(budgetPatchRes.statusCode).toBe(200);
    expect(tenantBudgetSummarySchema.parse(budgetPatchRes.json()).dailyBudgetUsd).toBe(
      '0.01000000',
    );

    // 4. First request succeeds & settles $0.00600000
    const chatRes1 = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': key.apiKey },
      payload: {
        model: 'openai/gpt-6.2-sol',
        messages: [{ role: 'user', content: 'Explain metering.' }],
        max_tokens: 256,
      },
    });
    expect(chatRes1.statusCode).toBe(200);
    const chatBody = chatCompletionResponseSchema.parse(chatRes1.json());
    expect(chatBody.usage.total_tokens).toBe(1500);
    expect(JSON.stringify(chatBody)).not.toContain('0.006');
    expect(openAiSpy).toHaveBeenCalledTimes(1);

    // 5. Second request with max_tokens=1000 exceeds remaining $0.004 -> 402 BUDGET_EXCEEDED without calling OpenAI
    const chatRes2 = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': key.apiKey },
      payload: {
        model: 'openai/gpt-6.2-sol',
        messages: [{ role: 'user', content: 'Exceed budget.' }],
        max_tokens: 1000,
      },
    });
    expect(chatRes2.statusCode).toBe(402);
    expect(apiErrorResponseSchema.parse(chatRes2.json()).error.code).toBe('BUDGET_EXCEEDED');
    expect(openAiSpy).toHaveBeenCalledTimes(1);

    // 6. Inspect usage list & summary
    const usageListRes = await app.inject({
      method: 'GET',
      url: `/v1/admin/tenants/${tenant.id}/usage`,
      headers: { 'x-admin-secret': ADMIN_SECRET },
    });
    expect(usageListRes.statusCode).toBe(200);
    const usageList = usageListResponseSchema.parse(usageListRes.json());
    expect(usageList.data).toHaveLength(1);
    expect(usageList.data[0]?.costAmount).toBe('0.00600000');
    expect(usageList.data[0]?.usageSource).toBe('REPORTED');
    expect(usageList.data[0]?.requestId).toBe(chatRes1.headers['x-request-id']);

    const summaryRes = await app.inject({
      method: 'GET',
      url: `/v1/admin/tenants/${tenant.id}/usage/summary?period=daily`,
      headers: { 'x-admin-secret': ADMIN_SECRET },
    });
    expect(summaryRes.statusCode).toBe(200);
    const summary = usageSummaryResponseSchema.parse(summaryRes.json());
    expect(summary.totalKnownCost).toBe('0.00600000');
    expect(summary.totalReportedInputTokens).toBe(1000);
    expect(summary.totalReportedOutputTokens).toBe(500);

    const budgetGetRes = await app.inject({
      method: 'GET',
      url: `/v1/admin/tenants/${tenant.id}/budgets`,
      headers: { 'x-admin-secret': ADMIN_SECRET },
    });
    expect(budgetGetRes.statusCode).toBe(200);
    const budgetSummary = tenantBudgetSummarySchema.parse(budgetGetRes.json());
    expect(budgetSummary.dailySpentUsd).toBe('0.00600000');
    expect(budgetSummary.dailyRemainingUsd).toBe('0.00400000');

    await app.close();
  });

  it('releases reservation and records FAILED usage when provider fails', async () => {
    const env = parseEnv({ NODE_ENV: 'test', ADMIN_SECRET });
    const authRepo = new InMemoryAuthRepository();
    const accountingRepo = new InMemoryAccountingRepository(authRepo);

    const failingProvider: ProviderAdapter = {
      descriptor: { id: 'openai', displayName: 'OpenAI', capabilities: ['chat'] },
      supportedModels: [{ id: 'gpt-6.2-sol', displayName: 'OpenAI', capabilities: ['chat'] }],
      validateConfig: () => true,
      completeChat: () =>
        Promise.reject(
          new ProviderAdapterError({
            providerId: 'openai',
            code: 'PROVIDER_ERROR',
            message: 'Upstream failure',
            statusCode: 502,
            retryable: false,
          }),
        ),
    };

    const registry = new ProviderRegistry();
    registry.register(failingProvider);
    const resolver = new ModelResolver(registry);
    resolver.registerAlias({
      alias: 'openai/gpt-6.2-sol',
      providerId: 'openai',
      targetModel: 'gpt-6.2-sol',
      ownedBy: 'openai',
      created: 1700000000,
    });

    const app = await buildApp({
      env,
      enableLogging: false,
      dependencies: mockDependencies,
      authRepository: authRepo,
      pricingRepository: accountingRepo,
      accountingRepository: accountingRepo,
      rateLimiter: new FakeRateLimiter(),
      gateway: new GatewayService(resolver),
    });

    const tenant = tenantResponseSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/admin/tenants',
          headers: { 'x-admin-secret': ADMIN_SECRET },
          payload: { name: 'Fail Team', slug: 'fail-team' },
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

    const failRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': key.apiKey },
      payload: {
        model: 'openai/gpt-6.2-sol',
        messages: [{ role: 'user', content: 'Fail' }],
        max_tokens: 100,
      },
    });
    expect(failRes.statusCode).toBe(502);

    const budgetSummary = tenantBudgetSummarySchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/admin/tenants/${tenant.id}/budgets`,
          headers: { 'x-admin-secret': ADMIN_SECRET },
        })
      ).json(),
    );
    expect(budgetSummary.dailyReservedUsd).toBe('0.00000000');
    expect(budgetSummary.dailySpentUsd).toBe('0.00000000');

    const usageList = usageListResponseSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/admin/tenants/${tenant.id}/usage`,
          headers: { 'x-admin-secret': ADMIN_SECRET },
        })
      ).json(),
    );
    expect(usageList.data).toHaveLength(1);
    expect(usageList.data[0]?.status).toBe('FAILED');
    expect(usageList.data[0]?.inputTokens).toBeNull();
    expect(usageList.data[0]?.costAmount).toBeNull();

    await app.close();
  });
});
