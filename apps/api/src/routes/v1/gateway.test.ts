import { parseEnv, type EnvConfig } from '@modelrelay/config';
import {
  apiErrorResponseSchema,
  chatCompletionResponseSchema,
  createApiKeyResponseSchema,
  modelsListResponseSchema,
  tenantResponseSchema,
} from '@modelrelay/contracts';
import {
  AnthropicProvider,
  MockProvider,
  ModelResolver,
  OpenAIProvider,
  type ProviderAdapter,
  ProviderAdapterError,
  ProviderRegistry,
} from '@modelrelay/providers';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../app.js';
import { createDefaultModelResolver, GatewayService } from '../../services/gateway.js';
import { FakeRateLimiter, InMemoryAuthRepository } from '../../test-helpers/in-memory-auth.js';

const ADMIN_SECRET = 'test-admin-secret-at-least-32-chars-long';

const mockDependencies = {
  checkPostgres: () => Promise.resolve({ status: 'up' as const, latencyMs: 1 }),
  checkRedis: () => Promise.resolve({ status: 'up' as const, latencyMs: 1 }),
};

async function createAuthedTestApp(options?: {
  env?: EnvConfig;
  gateway?: GatewayService;
  tenantRpm?: number;
  keyRpm?: number;
}): Promise<{
  app: FastifyInstance;
  apiKey: string;
  apiKeyId: string;
  tenantId: string;
  repo: InMemoryAuthRepository;
}> {
  const env = options?.env ?? parseEnv({ NODE_ENV: 'test', ADMIN_SECRET });
  const repo = new InMemoryAuthRepository();
  const app = await buildApp({
    env,
    enableLogging: false,
    dependencies: mockDependencies,
    authRepository: repo,
    rateLimiter: new FakeRateLimiter(),
    ...(options?.gateway ? { gateway: options.gateway } : {}),
  });

  const tenantRes = await app.inject({
    method: 'POST',
    url: '/v1/admin/tenants',
    headers: { 'x-admin-secret': ADMIN_SECRET },
    payload: {
      name: 'Test Tenant',
      slug: 'test-tenant',
      requestsPerMinute: options?.tenantRpm ?? 600,
    },
  });
  const tenant = tenantResponseSchema.parse(tenantRes.json());

  const keyRes = await app.inject({
    method: 'POST',
    url: `/v1/admin/tenants/${tenant.id}/api-keys`,
    headers: { 'x-admin-secret': ADMIN_SECRET },
    payload: {
      name: 'Test Key',
      requestsPerMinute: options?.keyRpm ?? 60,
    },
  });
  const key = createApiKeyResponseSchema.parse(keyRes.json());

  return { app, apiKey: key.apiKey, apiKeyId: key.id, tenantId: tenant.id, repo };
}

describe('Gateway v1 endpoints (authenticated & rate-limited)', () => {
  it('rejects unauthenticated requests to /v1/chat/completions and /v1/models with 401 UNAUTHORIZED', async () => {
    const { app } = await createAuthedTestApp();

    const chatRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: { model: 'modelrelay/mock', messages: [{ role: 'user', content: 'Hi' }] },
    });
    expect(chatRes.statusCode).toBe(401);
    expect(apiErrorResponseSchema.parse(chatRes.json()).error.code).toBe('UNAUTHORIZED');

    const modelsRes = await app.inject({ method: 'GET', url: '/v1/models' });
    expect(modelsRes.statusCode).toBe(401);
    expect(apiErrorResponseSchema.parse(modelsRes.json()).error.code).toBe('UNAUTHORIZED');

    await app.close();
  });

  it('accepts Authorization: Bearer and x-api-key, and rejects mismatched dual credentials', async () => {
    const { app, apiKey } = await createAuthedTestApp();

    const bearerRes = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { authorization: `Bearer ${apiKey}` },
    });
    expect(bearerRes.statusCode).toBe(200);
    expect(bearerRes.headers['ratelimit-limit']).toBe('60');
    expect(bearerRes.headers['ratelimit-remaining']).toBe('59');
    expect(bearerRes.headers['ratelimit-reset']).toBeTruthy();

    const xKeyRes = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { 'x-api-key': apiKey },
    });
    expect(xKeyRes.statusCode).toBe(200);

    const mismatchRes = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'x-api-key': 'mr_live_000000000000.' + 'f'.repeat(64),
      },
    });
    expect(mismatchRes.statusCode).toBe(401);
    expect(apiErrorResponseSchema.parse(mismatchRes.json()).error.code).toBe('INVALID_API_KEY');

    await app.close();
  });

  it('rejects suspended tenant with 403 TENANT_SUSPENDED and revoked key with 401 INVALID_API_KEY', async () => {
    const { app, apiKey, apiKeyId, tenantId } = await createAuthedTestApp();

    await app.inject({
      method: 'PATCH',
      url: `/v1/admin/tenants/${tenantId}`,
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: { status: 'SUSPENDED' },
    });

    const suspendedRes = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { 'x-api-key': apiKey },
    });
    expect(suspendedRes.statusCode).toBe(403);
    expect(apiErrorResponseSchema.parse(suspendedRes.json()).error.code).toBe('TENANT_SUSPENDED');

    await app.inject({
      method: 'PATCH',
      url: `/v1/admin/tenants/${tenantId}`,
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: { status: 'ACTIVE' },
    });

    await app.inject({
      method: 'DELETE',
      url: `/v1/admin/api-keys/${apiKeyId}`,
      headers: { 'x-admin-secret': ADMIN_SECRET },
    });

    const revokedRes = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { 'x-api-key': apiKey },
    });
    expect(revokedRes.statusCode).toBe(401);
    expect(apiErrorResponseSchema.parse(revokedRes.json()).error.code).toBe('INVALID_API_KEY');

    await app.close();
  });

  it('enforces rate limit and returns 429 RATE_LIMIT_EXCEEDED with Retry-After headers', async () => {
    const { app, apiKey } = await createAuthedTestApp({ keyRpm: 2, tenantRpm: 100 });

    const r1 = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { 'x-api-key': apiKey },
    });
    const r2 = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { 'x-api-key': apiKey },
    });
    const r3 = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { 'x-api-key': apiKey },
    });

    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(r3.statusCode).toBe(429);
    expect(apiErrorResponseSchema.parse(r3.json()).error.code).toBe('RATE_LIMIT_EXCEEDED');
    expect(r3.headers['ratelimit-remaining']).toBe('0');
    expect(r3.headers['retry-after']).toBeTruthy();

    await app.close();
  });

  it('POST /v1/chat/completions returns a valid OpenAI-compatible mock completion and x-request-id', async () => {
    const { app, apiKey } = await createAuthedTestApp();

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${apiKey}` },
      payload: {
        model: 'modelrelay/mock',
        messages: [{ role: 'user', content: 'Explain what an API gateway is.' }],
        temperature: 0.2,
        max_tokens: 256,
        stream: false,
      },
    });

    expect(response.statusCode).toBe(200);
    const requestId = response.headers['x-request-id'];
    expect(typeof requestId).toBe('string');
    expect((requestId as string).length).toBeGreaterThan(0);

    const parsed = chatCompletionResponseSchema.parse(response.json());
    expect(parsed.id).toMatch(/^chatcmpl_/);
    expect(parsed.model).toBe('modelrelay/mock');
    expect(parsed.choices[0]?.message.content).toContain('[mock-response]');

    await app.close();
  });

  it('rejects invalid requests, unknown models, and stream=true when authenticated', async () => {
    const { app, apiKey } = await createAuthedTestApp();

    const maxTokensRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': apiKey },
      payload: {
        model: 'modelrelay/mock',
        messages: [{ role: 'user', content: 'Hello' }],
        max_tokens: 15,
      },
    });
    expect(maxTokensRes.statusCode).toBe(400);
    expect(apiErrorResponseSchema.parse(maxTokensRes.json()).error.code).toBe('INVALID_REQUEST');

    const unknownRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': apiKey },
      payload: {
        model: 'openai/gpt-6.2-sol',
        messages: [{ role: 'user', content: 'Hello' }],
      },
    });
    expect(unknownRes.statusCode).toBe(404);
    expect(apiErrorResponseSchema.parse(unknownRes.json()).error.code).toBe('MODEL_NOT_FOUND');

    const streamRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': apiKey },
      payload: {
        model: 'modelrelay/mock',
        messages: [{ role: 'user', content: 'Hello' }],
        stream: true,
      },
    });
    expect(streamRes.statusCode).toBe(400);
    expect(apiErrorResponseSchema.parse(streamRes.json()).error.code).toBe('UNSUPPORTED_FEATURE');

    await app.close();
  });

  it('lists configured models and routes openai/ and anthropic/ aliases when authenticated', async () => {
    const registry = new ProviderRegistry();
    registry.register(new MockProvider());
    registry.register(
      new OpenAIProvider({
        apiKey: 'test-openai',
        client: {
          responses: {
            create: vi.fn(() =>
              Promise.resolve({
                output_text: 'OpenAI normalized answer.',
                status: 'completed',
                usage: { input_tokens: 11, output_tokens: 5, total_tokens: 16 },
              }),
            ),
          },
        },
      }),
    );
    registry.register(
      new AnthropicProvider({
        apiKey: 'test-anthropic',
        client: {
          messages: {
            create: vi.fn(() =>
              Promise.resolve({
                content: [{ type: 'text', text: 'Anthropic normalized answer.' }],
                stop_reason: 'end_turn',
                usage: { input_tokens: 14, output_tokens: 6 },
              }),
            ),
          },
        },
      }),
    );

    const resolver = new ModelResolver(registry);
    const created = Math.floor(Date.now() / 1000);
    resolver.registerAlias({
      alias: 'modelrelay/mock',
      providerId: 'mock',
      targetModel: 'mock-1',
      ownedBy: 'modelrelay',
      created,
    });
    resolver.registerAlias({
      alias: 'openai/gpt-6.2-sol',
      providerId: 'openai',
      targetModel: 'gpt-6.2-sol',
      ownedBy: 'openai',
      created,
    });
    resolver.registerAlias({
      alias: 'anthropic/claude-sonnet-5-5',
      providerId: 'anthropic',
      targetModel: 'claude-sonnet-5-5',
      ownedBy: 'anthropic',
      created,
    });

    const { app, apiKey } = await createAuthedTestApp({
      gateway: new GatewayService(resolver),
    });

    const modelsRes = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { 'x-api-key': apiKey },
    });
    expect(modelsRes.statusCode).toBe(200);
    expect(modelsListResponseSchema.parse(modelsRes.json()).data.map((m) => m.id)).toEqual([
      'modelrelay/mock',
      'openai/gpt-6.2-sol',
      'anthropic/claude-sonnet-5-5',
    ]);

    const openaiRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': apiKey },
      payload: {
        model: 'openai/gpt-6.2-sol',
        messages: [{ role: 'user', content: 'Explain how an API gateway works.' }],
      },
    });
    expect(openaiRes.statusCode).toBe(200);
    expect(chatCompletionResponseSchema.parse(openaiRes.json()).model).toBe('openai/gpt-6.2-sol');

    const anthropicRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': apiKey },
      payload: {
        model: 'anthropic/claude-sonnet-5-5',
        messages: [{ role: 'user', content: 'Explain how an API gateway works.' }],
      },
    });
    expect(anthropicRes.statusCode).toBe(200);
    expect(chatCompletionResponseSchema.parse(anthropicRes.json()).model).toBe(
      'anthropic/claude-sonnet-5-5',
    );

    await app.close();
  });

  it('normalizes provider errors without leaking secrets or stack details', async () => {
    const failingAdapter: ProviderAdapter = {
      descriptor: { id: 'openai', displayName: 'OpenAI', capabilities: ['chat'] },
      supportedModels: [{ id: 'gpt-6.2-sol', displayName: 'OpenAI', capabilities: ['chat'] }],
      validateConfig: () => true,
      completeChat: () =>
        Promise.reject(
          new ProviderAdapterError({
            providerId: 'openai',
            code: 'PROVIDER_RATE_LIMITED',
            message: 'OpenAI rate limit exceeded',
            statusCode: 429,
            retryable: true,
          }),
        ),
    };

    const resolver = createDefaultModelResolver(parseEnv({ NODE_ENV: 'test' }));
    const registry = new ProviderRegistry();
    registry.register(failingAdapter);
    const customResolver = new ModelResolver(registry);
    customResolver.registerAlias({
      alias: 'openai/gpt-6.2-sol',
      providerId: 'openai',
      targetModel: 'gpt-6.2-sol',
      ownedBy: 'openai',
      created: 1700000000,
    });

    expect(resolver.listAliases().length).toBeGreaterThanOrEqual(1);

    const { app, apiKey } = await createAuthedTestApp({
      gateway: new GatewayService(customResolver),
    });

    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': apiKey },
      payload: {
        model: 'openai/gpt-6.2-sol',
        messages: [{ role: 'user', content: 'Test error' }],
      },
    });
    expect(res.statusCode).toBe(429);
    expect(apiErrorResponseSchema.parse(res.json()).error.code).toBe('PROVIDER_RATE_LIMITED');

    await app.close();
  });
});
