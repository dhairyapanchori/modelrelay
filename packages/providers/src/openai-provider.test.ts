import OpenAI from 'openai';
import { describe, expect, it, vi } from 'vitest';
import {
  OpenAIProvider,
  type OpenAIClientLike,
  type OpenAIResponsesCreateParams,
} from './openai-provider.js';
import type { ProviderAdapterError } from './types.js';

describe('OpenAIProvider', () => {
  it('maps system, user, and assistant messages, temperature, max_output_tokens, and usage', async () => {
    let capturedParams: OpenAIResponsesCreateParams | undefined;
    const mockClient: OpenAIClientLike = {
      responses: {
        create: vi.fn((params: OpenAIResponsesCreateParams) => {
          capturedParams = params;
          return Promise.resolve({
            output_text: 'An API gateway routes and governs requests.',
            status: 'completed',
            usage: {
              input_tokens: 24,
              output_tokens: 12,
              total_tokens: 36,
            },
          });
        }),
      },
    };

    const provider = new OpenAIProvider({
      apiKey: 'test-key-not-real',
      defaultModel: 'gpt-6.2-sol',
      defaultMaxTokens: 1024,
      client: mockClient,
    });

    const result = await provider.completeChat({
      model: 'gpt-6.2-sol',
      messages: [
        { role: 'system', content: 'System rule 1.' },
        { role: 'user', content: 'Hi' },
        { role: 'system', content: 'System rule 2.' },
        { role: 'assistant', content: 'Hello!' },
        { role: 'user', content: 'Explain API gateways.' },
      ],
      temperature: 0.2,
      maxTokens: 256,
    });

    expect(capturedParams).toEqual({
      model: 'gpt-6.2-sol',
      instructions: 'System rule 1.\n\nSystem rule 2.',
      input: [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello!' },
        { role: 'user', content: 'Explain API gateways.' },
      ],
      temperature: 0.2,
      max_output_tokens: 256,
      stream: false,
    });

    expect(result).toEqual({
      providerId: 'openai',
      model: 'gpt-6.2-sol',
      content: 'An API gateway routes and governs requests.',
      finishReason: 'stop',
      usage: {
        promptTokens: 24,
        completionTokens: 12,
        totalTokens: 36,
        estimated: false,
      },
    });
  });

  it('maps incomplete max_output_tokens responses to finishReason=length', async () => {
    const mockClient: OpenAIClientLike = {
      responses: {
        create: vi.fn(() =>
          Promise.resolve({
            output_text: 'Partial output',
            status: 'incomplete',
            incomplete_details: { reason: 'max_output_tokens' },
            usage: { input_tokens: 10, output_tokens: 16, total_tokens: 26 },
          }),
        ),
      },
    };

    const provider = new OpenAIProvider({ apiKey: 'test-key', client: mockClient });
    const result = await provider.completeChat({
      model: 'gpt-6.2-sol',
      messages: [{ role: 'user', content: 'Write a long essay.' }],
      maxTokens: 16,
    });

    expect(result.finishReason).toBe('length');
  });

  it('normalizes authentication, rate limit, timeout, and network errors safely', async () => {
    const makeProvider = (err: unknown) =>
      new OpenAIProvider({
        apiKey: 'test-key',
        client: {
          responses: {
            create: vi.fn(() => Promise.reject(err as Error)),
          },
        },
      });

    const headers = new Headers();

    await expect(
      makeProvider(
        new OpenAI.AuthenticationError(
          401,
          { message: 'sk-secret-leak' },
          'sk-secret-leak',
          headers,
        ),
      ).completeChat({ model: 'gpt-6.2-sol', messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({
      name: 'ProviderAdapterError',
      providerId: 'openai',
      code: 'PROVIDER_AUTH_ERROR',
      retryable: false,
    } satisfies Partial<ProviderAdapterError>);

    try {
      await makeProvider(
        new OpenAI.AuthenticationError(
          401,
          { message: 'sk-secret-leak' },
          'sk-secret-leak',
          headers,
        ),
      ).completeChat({ model: 'gpt-6.2-sol', messages: [{ role: 'user', content: 'hi' }] });
    } catch (err) {
      expect((err as Error).message).not.toContain('sk-secret-leak');
    }

    await expect(
      makeProvider(
        new OpenAI.RateLimitError(429, { message: 'rate limit' }, 'rate limit', headers),
      ).completeChat({ model: 'gpt-6.2-sol', messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({
      code: 'PROVIDER_RATE_LIMITED',
      statusCode: 429,
      retryable: true,
    });

    await expect(
      makeProvider(new OpenAI.APIConnectionTimeoutError({ message: 'timed out' })).completeChat({
        model: 'gpt-6.2-sol',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toMatchObject({
      code: 'PROVIDER_TIMEOUT',
      statusCode: 504,
      retryable: true,
    });

    await expect(
      makeProvider(new OpenAI.APIConnectionError({ message: 'ECONNREFUSED' })).completeChat({
        model: 'gpt-6.2-sol',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
      statusCode: 503,
      retryable: true,
    });
  });
});
