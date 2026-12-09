import { parseEnv } from '@modelrelay/config';
import {
  apiErrorResponseSchema,
  chatCompletionResponseSchema,
  modelsListResponseSchema,
} from '@modelrelay/contracts';
import { ModelResolver, type ProviderAdapter, ProviderRegistry } from '@modelrelay/providers';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { GatewayService } from '../../services/gateway.js';

const mockDependencies = {
  checkPostgres: () => Promise.resolve({ status: 'up' as const, latencyMs: 1 }),
  checkRedis: () => Promise.resolve({ status: 'up' as const, latencyMs: 1 }),
};

describe('Gateway v1 endpoints', () => {
  const env = parseEnv({ NODE_ENV: 'test' });

  it('POST /v1/chat/completions returns a valid OpenAI-compatible mock completion and x-request-id', async () => {
    const app = await buildApp({ env, enableLogging: false, dependencies: mockDependencies });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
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

    const parsed = chatCompletionResponseSchema.safeParse(response.json());
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.id).toMatch(/^chatcmpl_/);
      expect(parsed.data.object).toBe('chat.completion');
      expect(parsed.data.model).toBe('modelrelay/mock');
      expect(parsed.data.choices[0]?.message.role).toBe('assistant');
      expect(parsed.data.choices[0]?.message.content).toContain('[mock-response]');
      expect(parsed.data.usage.total_tokens).toBe(
        parsed.data.usage.prompt_tokens + parsed.data.usage.completion_tokens,
      );
    }

    await app.close();
  });

  it('handles system, user, and assistant messages', async () => {
    const app = await buildApp({ env, enableLogging: false, dependencies: mockDependencies });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        model: 'modelrelay/mock',
        messages: [
          { role: 'system', content: 'You are concise.' },
          { role: 'user', content: 'Hi' },
          { role: 'assistant', content: 'Hello!' },
          { role: 'user', content: 'Summarize ModelRelay.' },
        ],
      },
    });

    expect(response.statusCode).toBe(200);
    const body = chatCompletionResponseSchema.parse(response.json());
    expect(body.choices[0]?.message.content).toContain('messages=4');
    expect(body.choices[0]?.message.content).toContain('system=1');

    await app.close();
  });

  it('rejects missing model with 400 INVALID_REQUEST and requestId', async () => {
    const app = await buildApp({ env, enableLogging: false, dependencies: mockDependencies });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        messages: [{ role: 'user', content: 'Hello' }],
      },
    });

    expect(response.statusCode).toBe(400);
    const parsed = apiErrorResponseSchema.safeParse(response.json());
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.error.code).toBe('INVALID_REQUEST');
      expect(parsed.data.error.requestId).toBe(response.headers['x-request-id']);
    }

    await app.close();
  });

  it('rejects empty messages array with 400 INVALID_REQUEST', async () => {
    const app = await buildApp({ env, enableLogging: false, dependencies: mockDependencies });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        model: 'modelrelay/mock',
        messages: [],
      },
    });

    expect(response.statusCode).toBe(400);
    const parsed = apiErrorResponseSchema.safeParse(response.json());
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.error.code).toBe('INVALID_REQUEST');
    }

    await app.close();
  });

  it('rejects out-of-range temperature with 400 INVALID_REQUEST', async () => {
    const app = await buildApp({ env, enableLogging: false, dependencies: mockDependencies });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        model: 'modelrelay/mock',
        messages: [{ role: 'user', content: 'Hello' }],
        temperature: 3.5,
      },
    });

    expect(response.statusCode).toBe(400);
    const parsed = apiErrorResponseSchema.safeParse(response.json());
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.error.code).toBe('INVALID_REQUEST');
    }

    await app.close();
  });

  it('returns 404 MODEL_NOT_FOUND for unknown model alias', async () => {
    const app = await buildApp({ env, enableLogging: false, dependencies: mockDependencies });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        model: 'openai/gpt-4o',
        messages: [{ role: 'user', content: 'Hello' }],
      },
    });

    expect(response.statusCode).toBe(404);
    const parsed = apiErrorResponseSchema.safeParse(response.json());
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.error.code).toBe('MODEL_NOT_FOUND');
    }

    await app.close();
  });

  it('returns 400 UNSUPPORTED_FEATURE when stream=true', async () => {
    const app = await buildApp({ env, enableLogging: false, dependencies: mockDependencies });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        model: 'modelrelay/mock',
        messages: [{ role: 'user', content: 'Hello' }],
        stream: true,
      },
    });

    expect(response.statusCode).toBe(400);
    const parsed = apiErrorResponseSchema.safeParse(response.json());
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.error.code).toBe('UNSUPPORTED_FEATURE');
    }

    await app.close();
  });

  it('GET /v1/models returns registered model aliases from ModelResolver', async () => {
    const app = await buildApp({ env, enableLogging: false, dependencies: mockDependencies });

    const response = await app.inject({
      method: 'GET',
      url: '/v1/models',
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['x-request-id']).toBeTruthy();

    const parsed = modelsListResponseSchema.safeParse(response.json());
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.object).toBe('list');
      expect(parsed.data.data).toHaveLength(1);
      expect(parsed.data.data[0]?.id).toBe('modelrelay/mock');
      expect(parsed.data.data[0]?.provider).toBe('mock');
    }

    await app.close();
  });

  it('normalizes unexpected provider errors into 502 PROVIDER_ERROR without leaking internal details', async () => {
    const failingAdapter: ProviderAdapter = {
      descriptor: {
        id: 'mock',
        displayName: 'Failing Mock',
        capabilities: ['chat'],
      },
      supportedModels: [{ id: 'mock-1', displayName: 'Failing Mock', capabilities: ['chat'] }],
      validateConfig: () => true,
      completeChat: () => Promise.reject(new Error('SECRET_INTERNAL_STACK_DETAIL')),
    };

    const registry = new ProviderRegistry();
    registry.register(failingAdapter);
    const resolver = new ModelResolver(registry);
    resolver.registerAlias({
      alias: 'modelrelay/mock',
      providerId: 'mock',
      targetModel: 'mock-1',
      ownedBy: 'modelrelay',
      created: 1700000000,
    });

    const app = await buildApp({
      env,
      enableLogging: false,
      dependencies: mockDependencies,
      gateway: new GatewayService(resolver),
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        model: 'modelrelay/mock',
        messages: [{ role: 'user', content: 'Trigger failure' }],
      },
    });

    expect(response.statusCode).toBe(502);
    const parsed = apiErrorResponseSchema.safeParse(response.json());
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.error.code).toBe('PROVIDER_ERROR');
      expect(parsed.data.error.message).not.toContain('SECRET_INTERNAL_STACK_DETAIL');
      expect(parsed.data.error.requestId).toBe(response.headers['x-request-id']);
    }

    await app.close();
  });
});
