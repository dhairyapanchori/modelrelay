/**
 * Vendor-neutral provider abstraction boundary for ModelRelay.
 *
 * All provider adapters (mock now; OpenAI, Anthropic, etc. in Phase 3+)
 * implement these contracts so API routes remain provider-agnostic.
 */

export type ProviderId = 'mock' | 'openai' | 'anthropic' | 'google' | 'azure-openai' | 'custom';

export type ProviderCapability = 'chat' | 'streaming' | 'embeddings' | 'tool_calling';

export type ProviderChatRole = 'system' | 'user' | 'assistant';

export interface ProviderChatMessage {
  readonly role: ProviderChatRole;
  readonly content: string;
}

export interface ProviderChatRequest {
  readonly model: string;
  readonly messages: readonly ProviderChatMessage[];
  readonly temperature?: number;
  readonly maxTokens?: number;
}

export interface ProviderTokenUsage {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  /**
   * True when token counts are simulated/estimated (e.g., MockProvider)
   * rather than reported by an upstream LLM provider.
   */
  readonly estimated?: boolean;
}

export interface ProviderChatResponse {
  readonly providerId: ProviderId;
  readonly model: string;
  readonly content: string;
  readonly finishReason: 'stop' | 'length';
  readonly usage: ProviderTokenUsage;
}

export interface ProviderModelInfo {
  readonly id: string;
  readonly displayName: string;
  readonly capabilities: readonly ProviderCapability[];
}

export interface ProviderDescriptor {
  readonly id: ProviderId;
  readonly displayName: string;
  readonly capabilities: readonly ProviderCapability[];
}

export interface ProviderExecutionOptions {
  readonly signal?: AbortSignal;
}

export interface ProviderAdapter {
  readonly descriptor: ProviderDescriptor;
  readonly supportedModels: readonly ProviderModelInfo[];

  /**
   * Validates that adapter-specific configuration is well-formed.
   * Does not perform network calls.
   */
  validateConfig(config: Record<string, unknown>): boolean;

  /**
   * Executes a non-streaming chat completion request and returns a
   * normalized internal response.
   */
  completeChat(
    request: ProviderChatRequest,
    options?: ProviderExecutionOptions,
  ): Promise<ProviderChatResponse>;
}

/**
 * Normalized error boundary thrown by provider adapters.
 */
export class ProviderAdapterError extends Error {
  public readonly providerId: ProviderId;
  public readonly code: string;
  public readonly statusCode: number;
  public readonly retryable: boolean;
  public readonly retryAfterMs?: number;

  constructor(options: {
    providerId: ProviderId;
    code: string;
    message: string;
    statusCode?: number;
    retryable?: boolean;
    retryAfterMs?: number;
  }) {
    super(options.message);
    this.name = 'ProviderAdapterError';
    this.providerId = options.providerId;
    this.code = options.code;
    this.statusCode = options.statusCode ?? 502;
    this.retryable = options.retryable ?? false;
    if (options.retryAfterMs !== undefined) {
      this.retryAfterMs = options.retryAfterMs;
    }
  }
}
