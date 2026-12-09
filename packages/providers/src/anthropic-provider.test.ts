import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import {
  AnthropicProvider,
  type AnthropicClientLike,
  type AnthropicMessagesCreateParams,
} from './anthropic-provider.js';

describe('AnthropicProvider', () => {
  it('extracts system messages, combines multiple text blocks, applies default max_tokens, and normalizes usage', async () => {
    let capturedParams: AnthropicMessagesCreateParams | undefined;
    const mockClient: AnthropicClientLike = {
      messages: {
        create: vi.fn((params: AnthropicMessagesCreateParams) => {
          capturedParams = params;
          return Promise.resolve({
            content: [
              { type: 'text', text: 'First block. ' },
              { type: 'thinking', text: 'ignored-non-text' },
              { type: 'text', text: 'Second block.' },
            ],
            stop_reason: 'end_turn',
            usage: {
              input_tokens: 18,
              output_tokens: 9,
            },
          });
        }),
      },
    };

    const provider = new AnthropicProvider({
      apiKey: 'test-anthropic-key',
      defaultModel: 'claude-sonnet-5-5',
      defaultMaxTokens: 1024,
      client: mockClient,
    });

    const result = await provider.completeChat({
      model: 'claude-sonnet-5-5',
      messages: [
        { role: 'system', content: 'Rule A.' },
        { role: 'user', content: 'Question 1' },
        { role: 'system', content: 'Rule B.' },
        { role: 'assistant', content: 'Answer 1' },
        { role: 'user', content: 'Question 2' },
      ],
      temperature: 0.3,
    });

    expect(capturedParams).toEqual({
      model: 'claude-sonnet-5-5',
      system: 'Rule A.\n\nRule B.',
      max_tokens: 1024,
      temperature: 0.3,
      messages: [
        { role: 'user', content: 'Question 1' },
        { role: 'assistant', content: 'Answer 1' },
        { role: 'user', content: 'Question 2' },
      ],
      stream: false,
    });

    expect(result).toEqual({
      providerId: 'anthropic',
      model: 'claude-sonnet-5-5',
      content: 'First block. Second block.',
      finishReason: 'stop',
      usage: {
        promptTokens: 18,
        completionTokens: 9,
        totalTokens: 27,
        estimated: false,
      },
    });
  });

  it('maps stop_reason=max_tokens to finishReason=length', async () => {
    const mockClient: AnthropicClientLike = {
      messages: {
        create: vi.fn(() =>
          Promise.resolve({
            content: [{ type: 'text', text: 'Truncated' }],
            stop_reason: 'max_tokens',
            usage: { input_tokens: 10, output_tokens: 32 },
          }),
        ),
      },
    };

    const provider = new AnthropicProvider({ apiKey: 'test-key', client: mockClient });
    const result = await provider.completeChat({
      model: 'claude-sonnet-5-5',
      messages: [{ role: 'user', content: 'Go' }],
      maxTokens: 32,
    });

    expect(result.finishReason).toBe('length');
  });

  it('normalizes authentication, rate limit, timeout, and network errors safely', async () => {
    const makeProvider = (err: unknown) =>
      new AnthropicProvider({
        apiKey: 'test-key',
        client: {
          messages: {
            create: vi.fn(() => Promise.reject(err as Error)),
          },
        },
      });

    const headers = new Headers();

    await expect(
      makeProvider(
        new Anthropic.AuthenticationError(
          401,
          { message: 'secret-anthropic-token' },
          'secret-anthropic-token',
          headers,
        ),
      ).completeChat({ model: 'claude-sonnet-5-5', messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({
      providerId: 'anthropic',
      code: 'PROVIDER_AUTH_ERROR',
      retryable: false,
    });

    await expect(
      makeProvider(
        new Anthropic.RateLimitError(429, { message: 'rate limit' }, 'rate limit', headers),
      ).completeChat({ model: 'claude-sonnet-5-5', messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({
      code: 'PROVIDER_RATE_LIMITED',
      statusCode: 429,
      retryable: true,
    });

    await expect(
      makeProvider(new Anthropic.APIConnectionTimeoutError({ message: 'timeout' })).completeChat({
        model: 'claude-sonnet-5-5',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toMatchObject({
      code: 'PROVIDER_TIMEOUT',
      statusCode: 504,
      retryable: true,
    });

    await expect(
      makeProvider(new Anthropic.APIConnectionError({ message: 'network down' })).completeChat({
        model: 'claude-sonnet-5-5',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
      statusCode: 503,
      retryable: true,
    });
  });
});
