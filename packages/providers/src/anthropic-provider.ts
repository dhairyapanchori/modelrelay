import Anthropic from '@anthropic-ai/sdk';
import { DEFAULT_PROVIDER_MAX_TOKENS, DEFAULT_PROVIDER_TIMEOUT_MS } from './openai-provider.js';
import { parseRetryAfterMs, type HeaderBag } from './retry-after.js';
import {
  ProviderAdapterError,
  type ProviderAdapter,
  type ProviderChatRequest,
  type ProviderChatResponse,
  type ProviderDescriptor,
  type ProviderExecutionOptions,
  type ProviderModelInfo,
} from './types.js';

export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-5';

export interface AnthropicMessageInput {
  role: 'user' | 'assistant';
  content: string;
}

export interface AnthropicMessagesCreateParams {
  model: string;
  max_tokens: number;
  messages: AnthropicMessageInput[];
  system?: string;
  temperature?: number;
  stream?: false;
}

export interface AnthropicContentBlock {
  type: string;
  text?: string;
}

export interface AnthropicMessagesResult {
  content: AnthropicContentBlock[];
  stop_reason?: string | null;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
  } | null;
}

export interface AnthropicClientLike {
  messages: {
    create(
      params: AnthropicMessagesCreateParams,
      options?: { signal?: AbortSignal },
    ): Promise<AnthropicMessagesResult>;
  };
}

export interface AnthropicProviderConfig {
  apiKey: string;
  defaultModel?: string;
  timeoutMs?: number;
  defaultMaxTokens?: number;
  client?: AnthropicClientLike;
}

function normalizeAnthropicError(error: unknown): ProviderAdapterError {
  if (error instanceof ProviderAdapterError) {
    return error;
  }

  if (
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError
  ) {
    return new ProviderAdapterError({
      providerId: 'anthropic',
      code: 'PROVIDER_AUTH_ERROR',
      message: 'Anthropic authentication or permission check failed',
      statusCode: 502,
      retryable: false,
    });
  }

  if (error instanceof Anthropic.RateLimitError) {
    const retryAfterMs = parseRetryAfterMs(error.headers as HeaderBag | undefined);
    return new ProviderAdapterError({
      providerId: 'anthropic',
      code: 'PROVIDER_RATE_LIMITED',
      message: 'Anthropic rate limit exceeded',
      statusCode: 429,
      retryable: true,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    });
  }

  if (
    error instanceof Anthropic.APIConnectionTimeoutError ||
    error instanceof Anthropic.RequestTimeoutError ||
    error instanceof Anthropic.GatewayTimeoutError ||
    error instanceof Anthropic.APIUserAbortError ||
    (error instanceof Error && error.name === 'AbortError')
  ) {
    return new ProviderAdapterError({
      providerId: 'anthropic',
      code: 'PROVIDER_TIMEOUT',
      message: 'Anthropic request timed out',
      statusCode: 504,
      retryable: true,
    });
  }

  if (error instanceof Anthropic.APIConnectionError) {
    return new ProviderAdapterError({
      providerId: 'anthropic',
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Unable to reach Anthropic upstream service',
      statusCode: 503,
      retryable: true,
    });
  }

  if (
    error instanceof Anthropic.BadRequestError ||
    error instanceof Anthropic.UnprocessableEntityError ||
    error instanceof Anthropic.NotFoundError
  ) {
    return new ProviderAdapterError({
      providerId: 'anthropic',
      code: 'PROVIDER_REQUEST_REJECTED',
      message: 'Anthropic rejected the upstream request',
      statusCode: 400,
      retryable: false,
    });
  }

  if (
    error instanceof Anthropic.InternalServerError ||
    error instanceof Anthropic.OverloadedError ||
    error instanceof Anthropic.ServiceUnavailableError
  ) {
    const retryAfterMs = parseRetryAfterMs(error.headers as HeaderBag | undefined);
    return new ProviderAdapterError({
      providerId: 'anthropic',
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Anthropic upstream service encountered an error',
      statusCode: 502,
      retryable: true,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    });
  }

  if (error instanceof Anthropic.APIError) {
    const status = typeof error.status === 'number' ? error.status : 502;
    const retryAfterMs = parseRetryAfterMs(error.headers as HeaderBag | undefined);
    return new ProviderAdapterError({
      providerId: 'anthropic',
      code: status >= 500 ? 'PROVIDER_UNAVAILABLE' : 'PROVIDER_REQUEST_REJECTED',
      message: 'Anthropic upstream request failed',
      statusCode: status >= 500 ? 502 : 400,
      retryable: status >= 500,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    });
  }

  return new ProviderAdapterError({
    providerId: 'anthropic',
    code: 'PROVIDER_ERROR',
    message: 'Anthropic provider execution failed',
    statusCode: 502,
    retryable: false,
  });
}

/**
 * Anthropic provider adapter backed by the official Anthropic Messages API.
 */
export class AnthropicProvider implements ProviderAdapter {
  public readonly descriptor: ProviderDescriptor = {
    id: 'anthropic',
    displayName: 'Anthropic',
    capabilities: ['chat'],
  };

  public readonly supportedModels: readonly ProviderModelInfo[];
  private readonly defaultModel: string;
  private readonly defaultMaxTokens: number;
  private readonly client: AnthropicClientLike;

  constructor(config: AnthropicProviderConfig) {
    if (!config.client && config.apiKey.trim().length === 0) {
      throw new Error('Anthropic API key is required');
    }

    this.defaultModel = config.defaultModel ?? DEFAULT_ANTHROPIC_MODEL;
    this.defaultMaxTokens = config.defaultMaxTokens ?? DEFAULT_PROVIDER_MAX_TOKENS;
    this.supportedModels = [
      {
        id: this.defaultModel,
        displayName: `Anthropic (${this.defaultModel})`,
        capabilities: ['chat'],
      },
    ];

    this.client =
      config.client ??
      (new Anthropic({
        apiKey: config.apiKey,
        maxRetries: 0,
        timeout: config.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS,
      }) as unknown as AnthropicClientLike);
  }

  public validateConfig(config: Record<string, unknown>): boolean {
    return typeof config['apiKey'] === 'string' && config['apiKey'].trim().length > 0;
  }

  public async completeChat(
    request: ProviderChatRequest,
    options?: ProviderExecutionOptions,
  ): Promise<ProviderChatResponse> {
    const systemParts: string[] = [];
    const messages: AnthropicMessageInput[] = [];

    for (const msg of request.messages) {
      if (msg.role === 'system') {
        systemParts.push(msg.content);
      } else {
        messages.push({
          role: msg.role,
          content: msg.content,
        });
      }
    }

    const system = systemParts.length > 0 ? systemParts.join('\n\n') : undefined;
    const targetModel = request.model.trim().length > 0 ? request.model : this.defaultModel;
    const maxTokens = request.maxTokens ?? this.defaultMaxTokens;

    const params: AnthropicMessagesCreateParams = {
      model: targetModel,
      max_tokens: maxTokens,
      messages,
      stream: false,
      ...(system !== undefined ? { system } : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    };

    try {
      const response = await this.client.messages.create(
        params,
        options?.signal ? { signal: options.signal } : undefined,
      );
      const text = response.content
        .filter((block): block is { type: 'text'; text: string } => {
          return block.type === 'text' && typeof block.text === 'string';
        })
        .map((block) => block.text)
        .join('');

      const promptTokens = response.usage?.input_tokens ?? 0;
      const completionTokens = response.usage?.output_tokens ?? 0;
      const totalTokens = promptTokens + completionTokens;
      const finishReason = response.stop_reason === 'max_tokens' ? 'length' : 'stop';

      return {
        providerId: 'anthropic',
        model: targetModel,
        content: text,
        finishReason,
        usage: {
          promptTokens,
          completionTokens,
          totalTokens,
          estimated: false,
        },
      };
    } catch (error) {
      throw normalizeAnthropicError(error);
    }
  }
}
