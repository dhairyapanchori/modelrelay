import { parseEnv } from '@modelrelay/config';
import {
  apiErrorResponseSchema,
  chatCompletionResponseSchema,
  modelsListResponseSchema,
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
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../app.js';
import { createDefaultModelResolver, GatewayService } from '../../services/gateway.js';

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

  it('rejects empty messages array, invalid temperature, and max_tokens < 16', async () => {
    const app = await buildApp({ env, enableLogging: false, dependencies: mockDependencies });

    const emptyRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: { model: 'modelrelay/mock', messages: [] },
    });
    expect(emptyRes.statusCode).toBe(400);
    expect(apiErrorResponseSchema.parse(emptyRes.json()).error.code).toBe('INVALID_REQUEST');

    const tempRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        model: 'modelrelay/mock',
        messages: [{ role: 'user', content: 'Hello' }],
        temperature: 3.5,
      },
    });
    expect(tempRes.statusCode).toBe(400);
    expect(apiErrorResponseSchema.parse(tempRes.json()).error.code).toBe('INVALID_REQUEST');

    const maxTokensRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        model: 'modelrelay/mock',
        messages: [{ role: 'user', content: 'Hello' }],
        max_tokens: 15,
      },
    });
    expect(maxTokensRes.statusCode).toBe(400);
    expect(apiErrorResponseSchema.parse(maxTokensRes.json()).error.code).toBe('INVALID_REQUEST');

    await app.close();
  });

  it('returns 404 MODEL_NOT_FOUND for unknown or unconfigured model alias', async () => {
    const app = await buildApp({ env, enableLogging: false, dependencies: mockDependencies });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        model: 'openai/gpt-6.2-sol',
        messages: [{ role: 'user', content: 'Hello' }],
      },
    });

    expect(response.statusCode).toBe(404);
    const parsed = apiErrorResponseSchema.parse(response.json());
    expect(parsed.error.code).toBe('MODEL_NOT_FOUND');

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
    expect(apiErrorResponseSchema.parse(response.json()).error.code).toBe('UNSUPPORTED_FEATURE');

    await app.close();
  });

  it('lists only mock model when external provider keys are absent, and lists all when configured', async () => {
    const noKeysApp = await buildApp({
      env: parseEnv({ NODE_ENV: 'test' }),
      enableLogging: false,
      dependencies: mockDependencies,
    });
    const noKeysRes = await noKeysApp.inject({ method: 'GET', url: '/v1/models' });
    expect(noKeysRes.statusCode).toBe(200);
    const noKeysList = modelsListResponseSchema.parse(noKeysRes.json());
    expect(noKeysList.data.map((m) => m.id)).toEqual(['modelrelay/mock']);
    await noKeysApp.close();

    const bothKeysEnv = parseEnv({
      NODE_ENV: 'test',
      OPENAI_API_KEY: 'test-openai-key',
      ANTHROPIC_API_KEY: 'test-anthropic-key',
      OPENAI_MODEL: 'gpt-6.2-sol',
      ANTHROPIC_MODEL: 'claude-sonnet-5-5',
    });
    const resolver = createDefaultModelResolver(bothKeysEnv);
    const bothApp = await buildApp({
      env: bothKeysEnv,
      enableLogging: false,
      dependencies: mockDependencies,
      gateway: new GatewayService(resolver),
    });
    const bothRes = await bothApp.inject({ method: 'GET', url: '/v1/models' });
    expect(bothRes.statusCode).toBe(200);
    const bothList = modelsListResponseSchema.parse(bothRes.json());
    expect(bothList.data.map((m) => m.id)).toEqual([
      'modelrelay/mock',
      'openai/gpt-6.2-sol',
      'anthropic/claude-sonnet-5-5',
    ]);
    await bothApp.close();
  });

  it('routes openai/ and anthropic/ aliases through their adapters and returns normalized responses', async () => {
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

    const app = await buildApp({
      env,
      enableLogging: false,
      dependencies: mockDependencies,
      gateway: new GatewayService(resolver),
    });

    const openaiRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        model: 'openai/gpt-6.2-sol',
        messages: [{ role: 'user', content: 'Explain how an API gateway works.' }],
      },
    });
    expect(openaiRes.statusCode).toBe(200);
    const openaiBody = chatCompletionResponseSchema.parse(openaiRes.json());
    expect(openaiBody.model).toBe('openai/gpt-6.2-sol');
    expect(openaiBody.choices[0]?.message.content).toBe('OpenAI normalized answer.');
    expect(openaiBody.usage).toEqual({
      prompt_tokens: 11,
      completion_tokens: 5,
      total_tokens: 16,
    });

    const anthropicRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        model: 'anthropic/claude-sonnet-5-5',
        messages: [{ role: 'user', content: 'Explain how an API gateway works.' }],
      },
    });
    expect(anthropicRes.statusCode).toBe(200);
    const anthropicBody = chatCompletionResponseSchema.parse(anthropicRes.json());
    expect(anthropicBody.model).toBe('anthropic/claude-sonnet-5-5');
    expect(anthropicBody.choices[0]?.message.content).toBe('Anthropic normalized answer.');
    expect(anthropicBody.usage).toEqual({
      prompt_tokens: 14,
      completion_tokens: 6,
      total_tokens: 20,
    });

    await app.close();
  });

  it('normalizes provider errors and unexpected failures without leaking secrets or stack details', async () => {
    const rateLimitedAdapter: ProviderAdapter = {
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

    const unexpectedFailAdapter: ProviderAdapter = {
      descriptor: { id: 'mock', displayName: 'Failing Mock', capabilities: ['chat'] },
      supportedModels: [{ id: 'mock-1', displayName: 'Failing Mock', capabilities: ['chat'] }],
      validateConfig: () => true,
      completeChat: () => Promise.reject(new Error('SECRET_INTERNAL_STACK_DETAIL')),
    };

    const registry = new ProviderRegistry();
    registry.register(rateLimitedAdapter);
    registry.register(unexpectedFailAdapter);
    const resolver = new ModelResolver(registry);
    resolver.registerAlias({
      alias: 'openai/gpt-6.2-sol',
      providerId: 'openai',
      targetModel: 'gpt-6.2-sol',
      ownedBy: 'openai',
      created: 1700000000,
    });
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

    const rateRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        model: 'openai/gpt-6.2-sol',
        messages: [{ role: 'user', content: 'Test rate limit' }],
      },
    });
    expect(rateRes.statusCode).toBe(429);
    expect(apiErrorResponseSchema.parse(rateRes.json()).error.code).toBe('PROVIDER_RATE_LIMITED');

    const failRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      payload: {
        model: 'modelrelay/mock',
        messages: [{ role: 'user', content: 'Trigger failure' }],
      },
    });
    expect(failRes.statusCode).toBe(502);
    const failBody = apiErrorResponseSchema.parse(failRes.json());
    expect(failBody.error.code).toBe('PROVIDER_ERROR');
    expect(failBody.error.message).not.toContain('SECRET_INTERNAL_STACK_DETAIL');
    expect(failBody.error.requestId).toBe(failRes.headers['x-request-id']);

    await app.close();
  });
});
