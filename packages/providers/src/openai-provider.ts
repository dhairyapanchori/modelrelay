import OpenAI from 'openai';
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

export const DEFAULT_OPENAI_MODEL = 'gpt-6.2-sol';
export const DEFAULT_PROVIDER_TIMEOUT_MS = 30000;
export const DEFAULT_PROVIDER_MAX_TOKENS = 1024;

export interface OpenAIResponseInputItem {
  role: 'user' | 'assistant';
  content: string;
}

export interface OpenAIResponsesCreateParams {
  model: string;
  input: OpenAIResponseInputItem[];
  instructions?: string;
  temperature?: number;
  max_output_tokens?: number;
  stream?: false;
}

export interface OpenAIResponsesResult {
  output_text?: string;
  status?: string;
  incomplete_details?: {
    reason?: string | null;
  } | null;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
  } | null;
}

export interface OpenAIClientLike {
  responses: {
    create(
      params: OpenAIResponsesCreateParams,
      options?: { signal?: AbortSignal },
    ): Promise<OpenAIResponsesResult>;
  };
}

export interface OpenAIProviderConfig {
  apiKey: string;
  defaultModel?: string;
  timeoutMs?: number;
  defaultMaxTokens?: number;
  client?: OpenAIClientLike;
}

function normalizeOpenAIError(error: unknown): ProviderAdapterError {
  if (error instanceof ProviderAdapterError) {
    return error;
  }

  if (
    error instanceof OpenAI.AuthenticationError ||
    error instanceof OpenAI.PermissionDeniedError
  ) {
    return new ProviderAdapterError({
      providerId: 'openai',
      code: 'PROVIDER_AUTH_ERROR',
      message: 'OpenAI authentication or permission check failed',
      statusCode: 502,
      retryable: false,
    });
  }

  if (error instanceof OpenAI.RateLimitError) {
    const retryAfterMs = parseRetryAfterMs(error.headers as HeaderBag | undefined);
    return new ProviderAdapterError({
      providerId: 'openai',
      code: 'PROVIDER_RATE_LIMITED',
      message: 'OpenAI rate limit exceeded',
      statusCode: 429,
      retryable: true,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    });
  }

  if (
    error instanceof OpenAI.APIConnectionTimeoutError ||
    error instanceof OpenAI.APIUserAbortError ||
    (error instanceof Error && error.name === 'AbortError')
  ) {
    return new ProviderAdapterError({
      providerId: 'openai',
      code: 'PROVIDER_TIMEOUT',
      message: 'OpenAI request timed out',
      statusCode: 504,
      retryable: true,
    });
  }

  if (error instanceof OpenAI.APIConnectionError) {
    return new ProviderAdapterError({
      providerId: 'openai',
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Unable to reach OpenAI upstream service',
      statusCode: 503,
      retryable: true,
    });
  }

  if (
    error instanceof OpenAI.BadRequestError ||
    error instanceof OpenAI.UnprocessableEntityError ||
    error instanceof OpenAI.NotFoundError
  ) {
    return new ProviderAdapterError({
      providerId: 'openai',
      code: 'PROVIDER_REQUEST_REJECTED',
      message: 'OpenAI rejected the upstream request',
      statusCode: 400,
      retryable: false,
    });
  }

  if (error instanceof OpenAI.InternalServerError) {
    const retryAfterMs = parseRetryAfterMs(error.headers as HeaderBag | undefined);
    return new ProviderAdapterError({
      providerId: 'openai',
      code: 'PROVIDER_UNAVAILABLE',
      message: 'OpenAI upstream service encountered an error',
      statusCode: 502,
      retryable: true,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    });
  }

  if (error instanceof OpenAI.APIError) {
    const status = typeof error.status === 'number' ? error.status : 502;
    const retryAfterMs = parseRetryAfterMs(error.headers as HeaderBag | undefined);
    return new ProviderAdapterError({
      providerId: 'openai',
      code: status >= 500 ? 'PROVIDER_UNAVAILABLE' : 'PROVIDER_REQUEST_REJECTED',
      message: 'OpenAI upstream request failed',
      statusCode: status >= 500 ? 502 : 400,
      retryable: status >= 500,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    });
  }

  return new ProviderAdapterError({
    providerId: 'openai',
    code: 'PROVIDER_ERROR',
    message: 'OpenAI provider execution failed',
    statusCode: 502,
    retryable: false,
  });
}

/**
 * OpenAI provider adapter backed by the official OpenAI Responses API.
 */
export class OpenAIProvider implements ProviderAdapter {
  public readonly descriptor: ProviderDescriptor = {
    id: 'openai',
    displayName: 'OpenAI',
    capabilities: ['chat'],
  };

  public readonly supportedModels: readonly ProviderModelInfo[];
  private readonly defaultModel: string;
  private readonly defaultMaxTokens: number;
  private readonly client: OpenAIClientLike;

  constructor(config: OpenAIProviderConfig) {
    if (!config.client && config.apiKey.trim().length === 0) {
      throw new Error('OpenAI API key is required');
    }

    this.defaultModel = config.defaultModel ?? DEFAULT_OPENAI_MODEL;
    this.defaultMaxTokens = config.defaultMaxTokens ?? DEFAULT_PROVIDER_MAX_TOKENS;
    this.supportedModels = [
      {
        id: this.defaultModel,
        displayName: `OpenAI (${this.defaultModel})`,
        capabilities: ['chat'],
      },
    ];

    this.client =
      config.client ??
      (new OpenAI({
        apiKey: config.apiKey,
        maxRetries: 0,
        timeout: config.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS,
      }) as unknown as OpenAIClientLike);
  }

  public validateConfig(config: Record<string, unknown>): boolean {
    return typeof config['apiKey'] === 'string' && config['apiKey'].trim().length > 0;
  }

  public async completeChat(
    request: ProviderChatRequest,
    options?: ProviderExecutionOptions,
  ): Promise<ProviderChatResponse> {
    const systemParts: string[] = [];
    const input: OpenAIResponseInputItem[] = [];

    for (const msg of request.messages) {
      if (msg.role === 'system') {
        systemParts.push(msg.content);
      } else {
        input.push({
          role: msg.role,
          content: msg.content,
        });
      }
    }

    const instructions = systemParts.length > 0 ? systemParts.join('\n\n') : undefined;
    const targetModel = request.model.trim().length > 0 ? request.model : this.defaultModel;
    const maxOutputTokens = request.maxTokens ?? this.defaultMaxTokens;

    const params: OpenAIResponsesCreateParams = {
      model: targetModel,
      input,
      max_output_tokens: maxOutputTokens,
      stream: false,
      ...(instructions !== undefined ? { instructions } : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    };

    try {
      const response = await this.client.responses.create(
        params,
        options?.signal ? { signal: options.signal } : undefined,
      );
      const promptTokens = response.usage?.input_tokens ?? 0;
      const completionTokens = response.usage?.output_tokens ?? 0;
      const totalTokens = response.usage?.total_tokens ?? promptTokens + completionTokens;
      const finishReason =
        response.status === 'incomplete' &&
        response.incomplete_details?.reason === 'max_output_tokens'
          ? 'length'
          : 'stop';

      return {
        providerId: 'openai',
        model: targetModel,
        content: response.output_text ?? '',
        finishReason,
        usage: {
          promptTokens,
          completionTokens,
          totalTokens,
          estimated: false,
        },
      };
    } catch (error) {
      throw normalizeOpenAIError(error);
    }
  }
}
