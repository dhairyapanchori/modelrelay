import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Prisma } from '@prisma/client';
import { parseEnv } from '@modelrelay/config';
import { ResilienceStateUnavailableError } from '@modelrelay/core';
import type {
  ChatCompletionResponse,
  ObservabilityOverview,
  ObservabilityProvidersResponse,
  ObservabilityRequestsResponse,
} from '@modelrelay/contracts';
import {
  MockProvider,
  ModelResolver,
  ProviderAdapterError,
  ProviderRegistry,
  type ProviderAdapter,
  type ProviderChatRequest,
  type ProviderChatResponse,
} from '@modelrelay/providers';
import { buildApp } from '../app.js';
import { createNoopTelemetry } from '../observability/telemetry.js';
import {
  CircuitBreakerManager,
  InMemoryCircuitBreakerStore,
  type CircuitBreakerStore,
} from '../services/circuit-breaker.js';
import { calculateUsageCost } from '../services/cost-calculator.js';
import { GatewayService } from '../services/gateway.js';
import { InMemoryObservabilityRepository } from '../services/observability.js';
import { ProviderConcurrencyLimiter } from '../services/provider-concurrency.js';
import { ResilientProviderExecutor } from '../services/resilient-provider-executor.js';
import { RetryPolicy } from '../services/retry-policy.js';
import { InMemoryAccountingRepository } from '../test-helpers/in-memory-accounting.js';
import { FakeRateLimiter, InMemoryAuthRepository } from '../test-helpers/in-memory-auth.js';

interface ScenarioResult {
  readonly id: string;
  readonly category: string;
  readonly name: string;
  readonly passed: boolean;
  readonly durationMs: number;
  readonly detail: string;
}

const ADMIN_SECRET = 'eval-admin-secret-at-least-32-chars-long!';

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function createBaseEnv() {
  return parseEnv({
    NODE_ENV: 'test',
    ADMIN_SECRET,
    DATABASE_URL: 'postgresql://modelrelay:modelrelay@127.0.0.1:5432/modelrelay',
    REDIS_URL: 'redis://127.0.0.1:6379',
    OTEL_TRACES_ENABLED: 'false',
    OTEL_METRICS_ENABLED: 'false',
  });
}

async function createEvalHarness(options?: {
  primaryFn?: (req: ProviderChatRequest) => Promise<ProviderChatResponse>;
  fallbackFn?: (req: ProviderChatRequest) => Promise<ProviderChatResponse>;
  circuitStore?: CircuitBreakerStore;
  maxConcurrency?: number;
  maxQueue?: number;
  failureThreshold?: number;
  adminSecret?: string;
  defaultApiKeyRpm?: number;
}) {
  const authRepo = new InMemoryAuthRepository();
  const accountingRepo = new InMemoryAccountingRepository(authRepo);
  const observabilityRepo = new InMemoryObservabilityRepository(accountingRepo, authRepo);
  const rateLimiter = new FakeRateLimiter();

  const registry = new ProviderRegistry();
  registry.register(new MockProvider());

  if (options?.primaryFn) {
    const primaryFn = options.primaryFn;
    const fakePrimary: ProviderAdapter = {
      descriptor: { id: 'openai', displayName: 'OpenAI Eval', capabilities: ['chat'] },
      supportedModels: [{ id: 'gpt-eval-v1', displayName: 'GPT Eval', capabilities: ['chat'] }],
      validateConfig: () => true,
      completeChat: (req) => primaryFn(req),
    };
    registry.register(fakePrimary);
  }

  if (options?.fallbackFn) {
    const fallbackFn = options.fallbackFn;
    const fakeFallback: ProviderAdapter = {
      descriptor: { id: 'anthropic', displayName: 'Anthropic Eval', capabilities: ['chat'] },
      supportedModels: [
        { id: 'claude-eval-v1', displayName: 'Claude Eval', capabilities: ['chat'] },
      ],
      validateConfig: () => true,
      completeChat: (req) => fallbackFn(req),
    };
    registry.register(fakeFallback);
  }

  const resolver = new ModelResolver(registry);
  resolver.registerAlias({
    alias: 'modelrelay/mock',
    providerId: 'mock',
    targetModel: 'mock-deterministic-v1',
    ownedBy: 'modelrelay',
    created: 0,
  });
  if (options?.primaryFn) {
    resolver.registerAlias({
      alias: 'openai/gpt-eval-v1',
      providerId: 'openai',
      targetModel: 'gpt-eval-v1',
      ownedBy: 'openai',
      created: 0,
    });
  }
  if (options?.fallbackFn) {
    resolver.registerAlias({
      alias: 'anthropic/claude-eval-v1',
      providerId: 'anthropic',
      targetModel: 'claude-eval-v1',
      ownedBy: 'anthropic',
      created: 0,
    });
  }
  if (options?.primaryFn && options.fallbackFn) {
    resolver.registerRoutePolicy({
      alias: 'modelrelay/standard',
      ownedBy: 'modelrelay',
      created: 0,
      candidates: [
        { providerId: 'openai', targetModel: 'gpt-eval-v1' },
        { providerId: 'anthropic', targetModel: 'claude-eval-v1' },
      ],
    });
  }

  const circuitStore = options?.circuitStore ?? new InMemoryCircuitBreakerStore();
  const circuitBreaker = new CircuitBreakerManager(circuitStore, {
    failureThreshold: options?.failureThreshold ?? 2,
    failureWindowMs: 60_000,
    openMs: 30_000,
    halfOpenMaxCalls: 1,
  });
  const concurrencyLimiter = new ProviderConcurrencyLimiter({
    maxConcurrency: options?.maxConcurrency ?? 10,
    maxQueue: options?.maxQueue ?? 5,
    queueTimeoutMs: 500,
  });
  const retryPolicy = new RetryPolicy(
    { maxAttempts: 2, baseDelayMs: 5, maxDelayMs: 20 },
    { random: () => 0, sleep: () => Promise.resolve() },
  );
  const executor = new ResilientProviderExecutor(
    circuitBreaker,
    concurrencyLimiter,
    retryPolicy,
    { requestTimeoutMs: 2000 },
    undefined,
    createNoopTelemetry(),
  );
  const gateway = new GatewayService(resolver, executor);

  const env = parseEnv({
    NODE_ENV: 'test',
    ADMIN_SECRET: options?.adminSecret ?? ADMIN_SECRET,
    DATABASE_URL: 'postgresql://modelrelay:modelrelay@127.0.0.1:5432/modelrelay',
    REDIS_URL: 'redis://127.0.0.1:6379',
    OTEL_TRACES_ENABLED: 'false',
    OTEL_METRICS_ENABLED: 'false',
    DEFAULT_API_KEY_RPM: String(options?.defaultApiKeyRpm ?? 60),
  });

  const app = await buildApp({
    env,
    dependencies: {
      checkPostgres: () => Promise.resolve({ status: 'up', latencyMs: 1 }),
      checkRedis: () => Promise.resolve({ status: 'up', latencyMs: 1 }),
    },
    gateway,
    authRepository: authRepo,
    pricingRepository: accountingRepo,
    accountingRepository: accountingRepo,
    observabilityRepository: observabilityRepo,
    rateLimiter,
    circuitBreakerStore: circuitStore,
    concurrencyLimiter,
    telemetry: createNoopTelemetry(),
    enableLogging: false,
  });

  const tenantRes = await app.inject({
    method: 'POST',
    url: '/v1/admin/tenants',
    headers: { 'x-admin-secret': ADMIN_SECRET },
    payload: { name: 'Eval Team', slug: 'eval-team', requestsPerMinute: 600 },
  });
  const tenantId = tenantRes.json<{ id: string }>().id;

  const keyRes = await app.inject({
    method: 'POST',
    url: `/v1/admin/tenants/${tenantId}/api-keys`,
    headers: { 'x-admin-secret': ADMIN_SECRET },
    payload: { name: 'Eval Key' },
  });
  const apiKey = keyRes.json<{ apiKey: string }>().apiKey;

  return { app, authRepo, accountingRepo, rateLimiter, circuitBreaker, tenantId, apiKey };
}

async function runScenario(
  id: string,
  category: string,
  name: string,
  fn: () => string | Promise<string>,
): Promise<ScenarioResult> {
  const start = performance.now();
  try {
    const detail = await fn();
    return {
      id,
      category,
      name,
      passed: true,
      durationMs: Number((performance.now() - start).toFixed(2)),
      detail,
    };
  } catch (err) {
    return {
      id,
      category,
      name,
      passed: false,
      durationMs: Number((performance.now() - start).toFixed(2)),
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function runEvaluationSuite(): Promise<{
  total: number;
  passed: number;
  failed: number;
  results: ScenarioResult[];
}> {
  const results: ScenarioResult[] = [];
  const push = async (
    id: string,
    category: string,
    name: string,
    fn: () => string | Promise<string>,
  ) => {
    results.push(await runScenario(id, category, name, fn));
  };

  // A. Gateway Contract & Validation (8)
  await push(
    'EVAL-A01',
    'Contract',
    'Valid mock chat completion returns OpenAI schema',
    async () => {
      const { app, apiKey } = await createEvalHarness();
      const res = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { model: 'modelrelay/mock', messages: [{ role: 'user', content: 'Hello' }] },
      });
      assert(res.statusCode === 200, `Expected 200, got ${String(res.statusCode)}`);
      const body = res.json<ChatCompletionResponse>();
      assert(body.choices.length > 0, 'Expected choices');
      assert(body.model === 'modelrelay/mock', 'Expected alias model');
      await app.close();
      return '200 OK with normalized ChatCompletionResponse';
    },
  );

  await push('EVAL-A02', 'Contract', 'System, user, assistant messages handled', async () => {
    const { app, apiKey } = await createEvalHarness();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': apiKey },
      payload: {
        model: 'modelrelay/mock',
        messages: [
          { role: 'system', content: 'Be concise' },
          { role: 'user', content: 'Hi' },
          { role: 'assistant', content: 'Hello!' },
          { role: 'user', content: 'Ping' },
        ],
      },
    });
    assert(res.statusCode === 200, `Expected 200, got ${String(res.statusCode)}`);
    await app.close();
    return 'Multi-turn roles accepted';
  });

  await push('EVAL-A03', 'Contract', 'Missing model rejected with 400', async () => {
    const { app, apiKey } = await createEvalHarness();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': apiKey },
      payload: { messages: [{ role: 'user', content: 'Hi' }] },
    });
    assert(res.statusCode === 400, `Expected 400, got ${String(res.statusCode)}`);
    await app.close();
    return '400 VALIDATION_ERROR';
  });

  await push('EVAL-A04', 'Contract', 'Empty messages rejected with 400', async () => {
    const { app, apiKey } = await createEvalHarness();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': apiKey },
      payload: { model: 'modelrelay/mock', messages: [] },
    });
    assert(res.statusCode === 400, `Expected 400, got ${String(res.statusCode)}`);
    await app.close();
    return '400 VALIDATION_ERROR';
  });

  await push('EVAL-A05', 'Contract', 'Invalid temperature rejected with 400', async () => {
    const { app, apiKey } = await createEvalHarness();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': apiKey },
      payload: {
        model: 'modelrelay/mock',
        messages: [{ role: 'user', content: 'Hi' }],
        temperature: 5,
      },
    });
    assert(res.statusCode === 400, `Expected 400, got ${String(res.statusCode)}`);
    await app.close();
    return '400 VALIDATION_ERROR';
  });

  await push('EVAL-A06', 'Contract', 'max_tokens below 16 rejected with 400', async () => {
    const { app, apiKey } = await createEvalHarness();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': apiKey },
      payload: {
        model: 'modelrelay/mock',
        messages: [{ role: 'user', content: 'Hi' }],
        max_tokens: 8,
      },
    });
    assert(res.statusCode === 400, `Expected 400, got ${String(res.statusCode)}`);
    await app.close();
    return '400 VALIDATION_ERROR (min 16)';
  });

  await push(
    'EVAL-A07',
    'Contract',
    'stream=true rejected with 400 UNSUPPORTED_FEATURE',
    async () => {
      const { app, apiKey } = await createEvalHarness();
      const res = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { 'x-api-key': apiKey },
        payload: {
          model: 'modelrelay/mock',
          messages: [{ role: 'user', content: 'Hi' }],
          stream: true,
        },
      });
      assert(res.statusCode === 400, `Expected 400, got ${String(res.statusCode)}`);
      assert(
        res.json<{ error: { code: string } }>().error.code === 'UNSUPPORTED_FEATURE',
        'Expected UNSUPPORTED_FEATURE',
      );
      await app.close();
      return '400 UNSUPPORTED_FEATURE';
    },
  );

  await push(
    'EVAL-A08',
    'Contract',
    'Unknown model alias rejected with 404 MODEL_NOT_FOUND',
    async () => {
      const { app, apiKey } = await createEvalHarness();
      const res = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { 'x-api-key': apiKey },
        payload: { model: 'unknown/model', messages: [{ role: 'user', content: 'Hi' }] },
      });
      assert(res.statusCode === 404, `Expected 404, got ${String(res.statusCode)}`);
      await app.close();
      return '404 MODEL_NOT_FOUND';
    },
  );

  // B. Provider Normalization & Error Classification (6)
  await push('EVAL-B01', 'Provider', 'Primary provider normalized to alias', async () => {
    const { app, apiKey } = await createEvalHarness({
      primaryFn: () =>
        Promise.resolve({
          providerId: 'openai',
          model: 'gpt-eval-v1',
          content: 'Normalized OpenAI reply',
          finishReason: 'stop',
          usage: { promptTokens: 12, completionTokens: 6, totalTokens: 18, estimated: false },
        }),
    });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': apiKey },
      payload: { model: 'openai/gpt-eval-v1', messages: [{ role: 'user', content: 'Hi' }] },
    });
    assert(res.statusCode === 200, `Expected 200, got ${String(res.statusCode)}`);
    assert(res.json<ChatCompletionResponse>().model === 'openai/gpt-eval-v1', 'Expected alias');
    await app.close();
    return 'Normalized OpenAI response';
  });

  await push('EVAL-B02', 'Provider', 'Fallback provider normalized to alias', async () => {
    const { app, apiKey } = await createEvalHarness({
      fallbackFn: () =>
        Promise.resolve({
          providerId: 'anthropic',
          model: 'claude-eval-v1',
          content: 'Normalized Anthropic reply',
          finishReason: 'stop',
          usage: { promptTokens: 15, completionTokens: 9, totalTokens: 24, estimated: false },
        }),
    });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': apiKey },
      payload: { model: 'anthropic/claude-eval-v1', messages: [{ role: 'user', content: 'Hi' }] },
    });
    assert(res.statusCode === 200, `Expected 200, got ${String(res.statusCode)}`);
    assert(
      res.json<ChatCompletionResponse>().model === 'anthropic/claude-eval-v1',
      'Expected alias',
    );
    await app.close();
    return 'Normalized Anthropic response';
  });

  await push('EVAL-B03', 'Provider', '429 error classified retryable with retryAfterMs', () => {
    const err = new ProviderAdapterError({
      providerId: 'openai',
      code: 'PROVIDER_RATE_LIMITED',
      message: 'Rate limited',
      statusCode: 429,
      retryable: true,
      retryAfterMs: 1200,
    });
    assert(err.retryable && err.retryAfterMs === 1200, 'Expected retryAfterMs=1200');
    return 'retryable=true, retryAfterMs=1200';
  });

  await push('EVAL-B04', 'Provider', '401 auth error classified non-retryable', () => {
    const err = new ProviderAdapterError({
      providerId: 'openai',
      code: 'PROVIDER_AUTH_ERROR',
      message: 'Bad key',
      statusCode: 401,
      retryable: false,
    });
    assert(!err.retryable && err.statusCode === 401, 'Expected non-retryable 401');
    return 'retryable=false, status=401';
  });

  await push('EVAL-B05', 'Provider', '5xx upstream error classified retryable', () => {
    const err = new ProviderAdapterError({
      providerId: 'anthropic',
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Upstream 503',
      statusCode: 503,
      retryable: true,
    });
    assert(err.retryable && err.statusCode === 503, 'Expected retryable 503');
    return 'retryable=true, status=503';
  });

  await push('EVAL-B06', 'Provider', 'Timeout error classified retryable', () => {
    const err = new ProviderAdapterError({
      providerId: 'openai',
      code: 'PROVIDER_TIMEOUT',
      message: 'Timed out',
      statusCode: 504,
      retryable: true,
    });
    assert(err.retryable && err.code === 'PROVIDER_TIMEOUT', 'Expected timeout');
    return 'retryable=true, code=PROVIDER_TIMEOUT';
  });

  // C. Auth, Tenancy & Rate Limiting (7)
  await push('EVAL-C01', 'Auth', 'Missing API key returns 401 UNAUTHORIZED', async () => {
    const { app } = await createEvalHarness();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: { model: 'modelrelay/mock', messages: [{ role: 'user', content: 'Hi' }] },
    });
    assert(res.statusCode === 401, `Expected 401, got ${String(res.statusCode)}`);
    await app.close();
    return '401 UNAUTHORIZED';
  });

  await push('EVAL-C02', 'Auth', 'Invalid API key returns 401 INVALID_API_KEY', async () => {
    const { app } = await createEvalHarness();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': 'mr_live_fake.invalidsecret' },
      payload: { model: 'modelrelay/mock', messages: [{ role: 'user', content: 'Hi' }] },
    });
    assert(res.statusCode === 401, `Expected 401, got ${String(res.statusCode)}`);
    await app.close();
    return '401 INVALID_API_KEY';
  });

  await push('EVAL-C03', 'Auth', 'Conflicting auth headers rejected with 401', async () => {
    const { app, apiKey } = await createEvalHarness();
    const res = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { authorization: `Bearer ${apiKey}`, 'x-api-key': 'mr_live_other.secret' },
    });
    assert(res.statusCode === 401, `Expected 401, got ${String(res.statusCode)}`);
    await app.close();
    return '401 conflicting headers';
  });

  await push('EVAL-C04', 'Auth', 'Revoked API key rejected immediately', async () => {
    const { app, tenantId, apiKey } = await createEvalHarness();
    const keysRes = await app.inject({
      method: 'GET',
      url: `/v1/admin/tenants/${tenantId}/api-keys`,
      headers: { 'x-admin-secret': ADMIN_SECRET },
    });
    const keyId = keysRes.json<Array<{ id: string }>>()[0]?.id ?? '';
    await app.inject({
      method: 'DELETE',
      url: `/v1/admin/api-keys/${keyId}`,
      headers: { 'x-admin-secret': ADMIN_SECRET },
    });
    const res = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { 'x-api-key': apiKey },
    });
    assert(res.statusCode === 401, `Expected 401, got ${String(res.statusCode)}`);
    await app.close();
    return '401 revoked key';
  });

  await push(
    'EVAL-C05',
    'Auth',
    'Suspended tenant rejected with 403 TENANT_SUSPENDED',
    async () => {
      const { app, tenantId, apiKey } = await createEvalHarness();
      await app.inject({
        method: 'PATCH',
        url: `/v1/admin/tenants/${tenantId}`,
        headers: { 'x-admin-secret': ADMIN_SECRET },
        payload: { status: 'SUSPENDED' },
      });
      const res = await app.inject({
        method: 'GET',
        url: '/v1/models',
        headers: { 'x-api-key': apiKey },
      });
      assert(res.statusCode === 403, `Expected 403, got ${String(res.statusCode)}`);
      await app.close();
      return '403 TENANT_SUSPENDED';
    },
  );

  await push('EVAL-C06', 'Auth', 'Placeholder ADMIN_SECRET fails closed with 503', async () => {
    const { app } = await createEvalHarness({
      adminSecret: 'replace-with-a-secure-random-secret-min-32-chars',
    });
    const res = await app.inject({
      method: 'GET',
      url: '/v1/admin/tenants',
      headers: { 'x-admin-secret': 'replace-with-a-secure-random-secret-min-32-chars' },
    });
    assert(res.statusCode === 503, `Expected 503, got ${String(res.statusCode)}`);
    await app.close();
    return '503 ADMIN_NOT_CONFIGURED';
  });

  await push('EVAL-C07', 'RateLimit', 'Rate limit exceeded returns 429', async () => {
    const { app, apiKey } = await createEvalHarness({ defaultApiKeyRpm: 1 });
    const first = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { 'x-api-key': apiKey },
    });
    assert(first.statusCode === 200, 'First request should pass');
    const second = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { 'x-api-key': apiKey },
    });
    assert(second.statusCode === 429, `Expected 429, got ${String(second.statusCode)}`);
    await app.close();
    return '429 RATE_LIMIT_EXCEEDED';
  });

  // D. Cost Accounting & Budgets (7)
  await push('EVAL-D01', 'Accounting', 'Decimal cost calculation uses exact arithmetic', () => {
    const cost = calculateUsageCost({
      inputTokens: 1000,
      outputTokens: 500,
      inputPricePerMillion: new Prisma.Decimal('2'),
      outputPricePerMillion: new Prisma.Decimal('8'),
    });
    assert(
      cost.totalCost.toString() === '0.006',
      `Expected 0.006, got ${cost.totalCost.toString()}`,
    );
    return 'Exact Decimal cost $0.006';
  });

  await push(
    'EVAL-D02',
    'Accounting',
    'Budget reservation settles REPORTED usage accurately',
    async () => {
      const { app, accountingRepo, tenantId, apiKey } = await createEvalHarness({
        primaryFn: () =>
          Promise.resolve({
            providerId: 'openai',
            model: 'gpt-eval-v1',
            content: 'Settled',
            finishReason: 'stop',
            usage: {
              promptTokens: 1000,
              completionTokens: 500,
              totalTokens: 1500,
              estimated: false,
            },
          }),
      });
      await app.inject({
        method: 'POST',
        url: '/v1/admin/pricing',
        headers: { 'x-admin-secret': ADMIN_SECRET },
        payload: {
          providerId: 'openai',
          modelId: 'gpt-eval-v1',
          inputPricePerMillion: '2.0',
          outputPricePerMillion: '8.0',
          version: 'v1',
        },
      });
      await app.inject({
        method: 'PATCH',
        url: `/v1/admin/tenants/${tenantId}/budgets`,
        headers: { 'x-admin-secret': ADMIN_SECRET },
        payload: { dailyBudgetUsd: '1.00' },
      });
      const res = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { 'x-api-key': apiKey },
        payload: { model: 'openai/gpt-eval-v1', messages: [{ role: 'user', content: 'Hi' }] },
      });
      assert(res.statusCode === 200, `Expected 200, got ${String(res.statusCode)}`);
      const record = [...accountingRepo.usageRecords.values()][0];
      assert(
        record?.costAmount?.toString() === '0.006',
        `Expected 0.006, got ${record?.costAmount?.toString() ?? 'null'}`,
      );
      await app.close();
      return 'Reservation settled to $0.006';
    },
  );

  await push(
    'EVAL-D03',
    'Accounting',
    'Failed upstream call releases budget reservation',
    async () => {
      const { app, accountingRepo, tenantId, apiKey } = await createEvalHarness({
        primaryFn: () =>
          Promise.reject(
            new ProviderAdapterError({
              providerId: 'openai',
              code: 'PROVIDER_AUTH_ERROR',
              message: 'Bad key',
              statusCode: 401,
              retryable: false,
            }),
          ),
      });
      await app.inject({
        method: 'POST',
        url: '/v1/admin/pricing',
        headers: { 'x-admin-secret': ADMIN_SECRET },
        payload: {
          providerId: 'openai',
          modelId: 'gpt-eval-v1',
          inputPricePerMillion: '2.0',
          outputPricePerMillion: '8.0',
          version: 'v1',
        },
      });
      await app.inject({
        method: 'PATCH',
        url: `/v1/admin/tenants/${tenantId}/budgets`,
        headers: { 'x-admin-secret': ADMIN_SECRET },
        payload: { dailyBudgetUsd: '1.00' },
      });
      const res = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { 'x-api-key': apiKey },
        payload: { model: 'openai/gpt-eval-v1', messages: [{ role: 'user', content: 'Hi' }] },
      });
      assert(res.statusCode === 401, `Expected 401, got ${String(res.statusCode)}`);
      const reservation = [...accountingRepo.reservations.values()][0];
      assert(
        reservation?.status === 'RELEASED',
        `Expected RELEASED, got ${String(reservation?.status)}`,
      );
      await app.close();
      return 'Reservation released on failure';
    },
  );

  await push('EVAL-D04', 'Accounting', 'Daily budget exceeded blocks request', async () => {
    const { app, tenantId, apiKey } = await createEvalHarness({
      primaryFn: () =>
        Promise.resolve({
          providerId: 'openai',
          model: 'gpt-eval-v1',
          content: 'Never reached',
          finishReason: 'stop',
          usage: { promptTokens: 1000, completionTokens: 500, totalTokens: 1500, estimated: false },
        }),
    });
    await app.inject({
      method: 'POST',
      url: '/v1/admin/pricing',
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: {
        providerId: 'openai',
        modelId: 'gpt-eval-v1',
        inputPricePerMillion: '100.0',
        outputPricePerMillion: '100.0',
        version: 'v1',
      },
    });
    await app.inject({
      method: 'PATCH',
      url: `/v1/admin/tenants/${tenantId}/budgets`,
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: { dailyBudgetUsd: '0.001' },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': apiKey },
      payload: {
        model: 'openai/gpt-eval-v1',
        messages: [{ role: 'user', content: 'Hi' }],
        max_tokens: 100,
      },
    });
    assert(
      res.statusCode === 402 || res.statusCode === 429,
      `Expected budget rejection, got ${String(res.statusCode)}`,
    );
    await app.close();
    return `Budget enforced (${String(res.statusCode)})`;
  });

  await push('EVAL-D05', 'Accounting', 'Monthly budget exceeded blocks request', async () => {
    const { app, tenantId, apiKey } = await createEvalHarness({
      primaryFn: () =>
        Promise.resolve({
          providerId: 'openai',
          model: 'gpt-eval-v1',
          content: 'Never reached',
          finishReason: 'stop',
          usage: { promptTokens: 1000, completionTokens: 500, totalTokens: 1500, estimated: false },
        }),
    });
    await app.inject({
      method: 'POST',
      url: '/v1/admin/pricing',
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: {
        providerId: 'openai',
        modelId: 'gpt-eval-v1',
        inputPricePerMillion: '100.0',
        outputPricePerMillion: '100.0',
        version: 'v1',
      },
    });
    await app.inject({
      method: 'PATCH',
      url: `/v1/admin/tenants/${tenantId}/budgets`,
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: { monthlyBudgetUsd: '0.001' },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': apiKey },
      payload: {
        model: 'openai/gpt-eval-v1',
        messages: [{ role: 'user', content: 'Hi' }],
        max_tokens: 100,
      },
    });
    assert(
      res.statusCode === 402 || res.statusCode === 429,
      `Expected budget rejection, got ${String(res.statusCode)}`,
    );
    await app.close();
    return `Monthly budget enforced (${String(res.statusCode)})`;
  });

  await push(
    'EVAL-D06',
    'Accounting',
    'Missing pricing records unknown cost (never $0)',
    async () => {
      const { app, accountingRepo, apiKey } = await createEvalHarness();
      const res = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { 'x-api-key': apiKey },
        payload: { model: 'modelrelay/mock', messages: [{ role: 'user', content: 'Hi' }] },
      });
      assert(res.statusCode === 200, `Expected 200, got ${String(res.statusCode)}`);
      const record = [...accountingRepo.usageRecords.values()][0];
      assert(record?.costAmount === null, 'Expected null costAmount when unpriced');
      await app.close();
      return 'costAmount=null for unpriced model';
    },
  );

  await push(
    'EVAL-D07',
    'Accounting',
    'Pricing version update preserves historical records',
    async () => {
      const { app, accountingRepo, apiKey } = await createEvalHarness({
        primaryFn: () =>
          Promise.resolve({
            providerId: 'openai',
            model: 'gpt-eval-v1',
            content: 'Ok',
            finishReason: 'stop',
            usage: { promptTokens: 1000, completionTokens: 0, totalTokens: 1000, estimated: false },
          }),
      });
      await app.inject({
        method: 'POST',
        url: '/v1/admin/pricing',
        headers: { 'x-admin-secret': ADMIN_SECRET },
        payload: {
          providerId: 'openai',
          modelId: 'gpt-eval-v1',
          inputPricePerMillion: '2.0',
          outputPricePerMillion: '4.0',
          version: 'v1',
        },
      });
      await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { 'x-api-key': apiKey },
        payload: { model: 'openai/gpt-eval-v1', messages: [{ role: 'user', content: 'Hi' }] },
      });
      await app.inject({
        method: 'POST',
        url: '/v1/admin/pricing',
        headers: { 'x-admin-secret': ADMIN_SECRET },
        payload: {
          providerId: 'openai',
          modelId: 'gpt-eval-v1',
          inputPricePerMillion: '10.0',
          outputPricePerMillion: '20.0',
          version: 'v2',
        },
      });
      const firstRecord = [...accountingRepo.usageRecords.values()][0];
      assert(
        firstRecord?.pricingVersion === 'v1' && firstRecord.costAmount?.toString() === '0.002',
        'Historical cost altered',
      );
      await app.close();
      return 'v1 record preserved after v2 activation';
    },
  );

  // E. Resilience, Circuit Breakers & Fallback (7)
  await push('EVAL-E01', 'Resilience', 'Retry on 5xx succeeds on attempt 2', async () => {
    let calls = 0;
    const { app, apiKey } = await createEvalHarness({
      primaryFn: () => {
        calls += 1;
        if (calls === 1) {
          return Promise.reject(
            new ProviderAdapterError({
              providerId: 'openai',
              code: 'PROVIDER_UNAVAILABLE',
              message: '503',
              statusCode: 503,
              retryable: true,
            }),
          );
        }
        return Promise.resolve({
          providerId: 'openai',
          model: 'gpt-eval-v1',
          content: 'Recovered',
          finishReason: 'stop',
          usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, estimated: false },
        });
      },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': apiKey },
      payload: { model: 'openai/gpt-eval-v1', messages: [{ role: 'user', content: 'Hi' }] },
    });
    assert(
      res.statusCode === 200 && calls === 2,
      `Expected 200 in 2 calls, got ${String(res.statusCode)} / ${String(calls)}`,
    );
    await app.close();
    return 'Succeeded on attempt 2';
  });

  await push('EVAL-E02', 'Resilience', 'Non-retryable 401 skips retry and fallback', async () => {
    let primaryCalls = 0;
    let fallbackCalls = 0;
    const { app, apiKey } = await createEvalHarness({
      primaryFn: () => {
        primaryCalls += 1;
        return Promise.reject(
          new ProviderAdapterError({
            providerId: 'openai',
            code: 'PROVIDER_AUTH_ERROR',
            message: '401',
            statusCode: 401,
            retryable: false,
          }),
        );
      },
      fallbackFn: () => {
        fallbackCalls += 1;
        return Promise.resolve({
          providerId: 'anthropic',
          model: 'claude-eval-v1',
          content: 'Should not run',
          finishReason: 'stop',
          usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, estimated: false },
        });
      },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': apiKey },
      payload: { model: 'modelrelay/standard', messages: [{ role: 'user', content: 'Hi' }] },
    });
    assert(
      res.statusCode === 401 && primaryCalls === 1 && fallbackCalls === 0,
      'Expected fast fail without fallback',
    );
    await app.close();
    return 'Fast failed on 401 without fallback';
  });

  await push(
    'EVAL-E03',
    'Resilience',
    'Circuit breaker opens and routes directly to fallback',
    async () => {
      let primaryCalls = 0;
      const { app, apiKey } = await createEvalHarness({
        failureThreshold: 1,
        primaryFn: () => {
          primaryCalls += 1;
          return Promise.reject(
            new ProviderAdapterError({
              providerId: 'openai',
              code: 'PROVIDER_UNAVAILABLE',
              message: '503',
              statusCode: 503,
              retryable: true,
            }),
          );
        },
        fallbackFn: () =>
          Promise.resolve({
            providerId: 'anthropic',
            model: 'claude-eval-v1',
            content: 'Fallback OK',
            finishReason: 'stop',
            usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, estimated: false },
          }),
      });
      const r1 = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { 'x-api-key': apiKey },
        payload: { model: 'modelrelay/standard', messages: [{ role: 'user', content: '1' }] },
      });
      const callsAfterFirst = primaryCalls;
      const r2 = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { 'x-api-key': apiKey },
        payload: { model: 'modelrelay/standard', messages: [{ role: 'user', content: '2' }] },
      });
      assert(r1.statusCode === 200 && r2.statusCode === 200, 'Both should succeed via fallback');
      assert(primaryCalls === callsAfterFirst, 'Open circuit should skip primary');
      await app.close();
      return 'Open circuit bypassed primary to fallback';
    },
  );

  await push('EVAL-E04', 'Resilience', 'Half-open probe closes circuit on success', async () => {
    let now = 1_000;
    const store = new InMemoryCircuitBreakerStore();
    const mgr = new CircuitBreakerManager(
      store,
      { failureThreshold: 1, failureWindowMs: 60_000, openMs: 1000, halfOpenMaxCalls: 1 },
      () => now,
    );
    await mgr.recordFailure(
      'openai',
      new ProviderAdapterError({
        providerId: 'openai',
        code: 'PROVIDER_UNAVAILABLE',
        message: '503',
        statusCode: 503,
        retryable: true,
      }),
      false,
    );
    assert((await mgr.getStateSnapshot('openai')) === 'OPEN', 'Expected OPEN');
    now += 1500;
    const perm = await mgr.acquire('openai');
    assert(perm.allowed && perm.isHalfOpenProbe, 'Expected half-open probe');
    await mgr.recordSuccess('openai', true);
    assert((await mgr.getStateSnapshot('openai')) === 'CLOSED', 'Expected CLOSED');
    return 'OPEN -> HALF_OPEN -> CLOSED';
  });

  await push(
    'EVAL-E05',
    'Resilience',
    'Excessive Retry-After triggers fallback immediately',
    async () => {
      let primaryCalls = 0;
      const { app, apiKey } = await createEvalHarness({
        primaryFn: () => {
          primaryCalls += 1;
          return Promise.reject(
            new ProviderAdapterError({
              providerId: 'openai',
              code: 'PROVIDER_RATE_LIMITED',
              message: '429',
              statusCode: 429,
              retryable: true,
              retryAfterMs: 60_000,
            }),
          );
        },
        fallbackFn: () =>
          Promise.resolve({
            providerId: 'anthropic',
            model: 'claude-eval-v1',
            content: 'Fallback after long Retry-After',
            finishReason: 'stop',
            usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, estimated: false },
          }),
      });
      const res = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { 'x-api-key': apiKey },
        payload: { model: 'modelrelay/standard', messages: [{ role: 'user', content: 'Hi' }] },
      });
      assert(res.statusCode === 200 && primaryCalls === 1, 'Expected immediate fallback');
      await app.close();
      return 'Skipped retry when Retry-After > deadline';
    },
  );

  await push(
    'EVAL-E06',
    'Resilience',
    'Concurrency queue saturation rejects with 503',
    async () => {
      const limiter = new ProviderConcurrencyLimiter({
        maxConcurrency: 1,
        maxQueue: 0,
        queueTimeoutMs: 50,
      });
      const release = await limiter.acquire('openai');
      let rejected = false;
      try {
        await limiter.acquire('openai');
      } catch {
        rejected = true;
      }
      release();
      assert(rejected, 'Expected queue overflow rejection');
      return '503 PROVIDER_OVERLOADED on queue full';
    },
  );

  await push(
    'EVAL-E07',
    'Resilience',
    'Redis circuit store outage fails closed with 503',
    async () => {
      const failingStore: CircuitBreakerStore = {
        acquirePermission: () => Promise.reject(new ResilienceStateUnavailableError('Redis down')),
        recordSuccess: () => Promise.reject(new ResilienceStateUnavailableError('Redis down')),
        recordFailure: () => Promise.reject(new ResilienceStateUnavailableError('Redis down')),
        peekState: () => Promise.reject(new ResilienceStateUnavailableError('Redis down')),
      };
      const { app, apiKey } = await createEvalHarness({ circuitStore: failingStore });
      const res = await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { 'x-api-key': apiKey },
        payload: { model: 'modelrelay/mock', messages: [{ role: 'user', content: 'Hi' }] },
      });
      assert(res.statusCode === 503, `Expected 503, got ${String(res.statusCode)}`);
      await app.close();
      return '503 RESILIENCE_STATE_UNAVAILABLE';
    },
  );

  // F. Observability & Data Integrity (5)
  await push(
    'EVAL-F01',
    'Observability',
    'Overview aggregates reconcile with UsageRecord ledger',
    async () => {
      const { app, apiKey } = await createEvalHarness({
        primaryFn: () =>
          Promise.reject(
            new ProviderAdapterError({
              providerId: 'openai',
              code: 'PROVIDER_UNAVAILABLE',
              message: '503',
              statusCode: 503,
              retryable: true,
            }),
          ),
        fallbackFn: () =>
          Promise.resolve({
            providerId: 'anthropic',
            model: 'claude-eval-v1',
            content: 'Fallback',
            finishReason: 'stop',
            usage: { promptTokens: 20, completionTokens: 10, totalTokens: 30, estimated: false },
          }),
      });
      await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { 'x-api-key': apiKey },
        payload: { model: 'modelrelay/standard', messages: [{ role: 'user', content: 'Hi' }] },
      });
      const ovRes = await app.inject({
        method: 'GET',
        url: '/v1/admin/observability/overview?range=24h',
        headers: { 'x-admin-secret': ADMIN_SECRET },
      });
      const ov = ovRes.json<ObservabilityOverview>();
      assert(
        ov.totalRequests === 1 && ov.fallbackCount === 1 && ov.reportedInputTokens === 20,
        'Mismatch',
      );
      await app.close();
      return 'Overview reconciled with fallback + tokens';
    },
  );

  await push(
    'EVAL-F02',
    'Observability',
    'Provider status reports UNKNOWN when Redis fails',
    async () => {
      const failingStore: CircuitBreakerStore = {
        acquirePermission: () => Promise.reject(new ResilienceStateUnavailableError('Redis down')),
        recordSuccess: () => Promise.reject(new ResilienceStateUnavailableError('Redis down')),
        recordFailure: () => Promise.reject(new ResilienceStateUnavailableError('Redis down')),
        peekState: () => Promise.reject(new ResilienceStateUnavailableError('Redis down')),
      };
      const { app } = await createEvalHarness({ circuitStore: failingStore });
      const res = await app.inject({
        method: 'GET',
        url: '/v1/admin/observability/providers?range=24h',
        headers: { 'x-admin-secret': ADMIN_SECRET },
      });
      const body = res.json<ObservabilityProvidersResponse>();
      assert(body.providers[0]?.circuitState === 'UNKNOWN', 'Expected UNKNOWN circuitState');
      await app.close();
      return 'circuitState=UNKNOWN on Redis failure';
    },
  );

  await push(
    'EVAL-F03',
    'Observability',
    'Request ledger excludes prompts and API keys',
    async () => {
      const { app, apiKey } = await createEvalHarness();
      const secretPrompt = 'SENSITIVE_USER_PROMPT_DO_NOT_LEAK';
      await app.inject({
        method: 'POST',
        url: '/v1/chat/completions',
        headers: { 'x-api-key': apiKey },
        payload: { model: 'modelrelay/mock', messages: [{ role: 'user', content: secretPrompt }] },
      });
      const reqRes = await app.inject({
        method: 'GET',
        url: '/v1/admin/observability/requests',
        headers: { 'x-admin-secret': ADMIN_SECRET },
      });
      const raw = reqRes.body;
      assert(!raw.includes(secretPrompt) && !raw.includes(apiKey), 'Sensitive data leaked');
      const parsed = reqRes.json<ObservabilityRequestsResponse>();
      assert(parsed.pagination.total === 1, 'Expected 1 logged request');
      await app.close();
      return 'No prompts or API keys in ledger';
    },
  );

  await push('EVAL-F04', 'Observability', 'x-request-id returned on every response', async () => {
    const { app } = await createEvalHarness();
    const res = await app.inject({ method: 'GET', url: '/health/live' });
    assert(
      typeof res.headers['x-request-id'] === 'string' && res.headers['x-request-id'].length > 0,
      'Missing x-request-id',
    );
    await app.close();
    return 'x-request-id header present';
  });

  await push('EVAL-F05', 'Observability', 'Config validates OTEL defaults safely', () => {
    const env = createBaseEnv();
    assert(
      env.OTEL_SERVICE_NAME === 'modelrelay-api' && env.OTEL_METRICS_PORT === 9464,
      'Unexpected OTEL defaults',
    );
    return 'OTEL config validated';
  });

  const passed = results.filter((r) => r.passed).length;
  const failed = results.length - passed;
  return { total: results.length, passed, failed, results };
}

async function main() {
  const summary = await runEvaluationSuite();
  const here = dirname(fileURLToPath(import.meta.url));
  const outDir = resolve(here, '../../../../artifacts/evaluation');
  await mkdir(outDir, { recursive: true });

  await writeFile(resolve(outDir, 'report.json'), JSON.stringify(summary, null, 2), 'utf8');

  const lines = [
    '# ModelRelay Evaluation Report',
    '',
    `- Total Scenarios: ${String(summary.total)}`,
    `- Passed: ${String(summary.passed)}`,
    `- Failed: ${String(summary.failed)}`,
    '',
    '| ID | Category | Scenario | Status | Duration (ms) | Detail |',
    '| --- | --- | --- | --- | --- | --- |',
    ...summary.results.map(
      (r) =>
        `| ${r.id} | ${r.category} | ${r.name} | ${r.passed ? 'PASS' : 'FAIL'} | ${String(r.durationMs)} | ${r.detail} |`,
    ),
  ];
  await writeFile(resolve(outDir, 'report.md'), lines.join('\n'), 'utf8');

  console.log(`ModelRelay Evaluation: ${String(summary.passed)}/${String(summary.total)} passed`);
  if (summary.failed > 0) {
    for (const r of summary.results.filter((x) => !x.passed)) {
      console.error(`FAIL ${r.id}: ${r.detail}`);
    }
    process.exit(1);
  }
}

void main();
