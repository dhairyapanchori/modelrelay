import {
  ProviderAdapterError,
  type ProviderAdapter,
  type ProviderChatRequest,
  type ProviderChatResponse,
  type ProviderDescriptor,
  type ProviderExecutionOptions,
  type ProviderModelInfo,
} from './types.js';

function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return 0;
  }
  return Math.max(1, Math.ceil(trimmed.length / 4));
}

/**
 * Deterministic local mock provider for testing the full ModelRelay gateway
 * request lifecycle without external API keys or network access.
 *
 * NOTE: Responses are deterministic placeholders and token counts are
 * simulated estimates (not real LLM provider measurements).
 */
export class MockProvider implements ProviderAdapter {
  public readonly descriptor: ProviderDescriptor = {
    id: 'mock',
    displayName: 'ModelRelay Deterministic Mock',
    capabilities: ['chat'],
  };

  public readonly supportedModels: readonly ProviderModelInfo[] = [
    {
      id: 'mock-1',
      displayName: 'ModelRelay Mock v1',
      capabilities: ['chat'],
    },
  ];

  public validateConfig(_config: Record<string, unknown>): boolean {
    return true;
  }

  public completeChat(
    request: ProviderChatRequest,
    options?: ProviderExecutionOptions,
  ): Promise<ProviderChatResponse> {
    if (options?.signal?.aborted) {
      return Promise.reject(
        new ProviderAdapterError({
          providerId: 'mock',
          code: 'PROVIDER_TIMEOUT',
          message: 'MockProvider request aborted',
          statusCode: 504,
          retryable: true,
        }),
      );
    }

    const lastUserMessage = [...request.messages].reverse().find((msg) => msg.role === 'user');
    const summaryPrompt = lastUserMessage
      ? lastUserMessage.content.slice(0, 120)
      : (request.messages[request.messages.length - 1]?.content.slice(0, 120) ?? '');

    const systemCount = request.messages.filter((m) => m.role === 'system').length;
    const tempLabel =
      request.temperature !== undefined ? ` temperature=${String(request.temperature)}` : '';

    const fullContent =
      `[mock-response] Deterministic output from ${request.model}` +
      ` (messages=${String(request.messages.length)}, system=${String(systemCount)}${tempLabel}): ` +
      summaryPrompt;

    const maxChars =
      request.maxTokens !== undefined ? Math.max(16, request.maxTokens * 4) : fullContent.length;
    const truncated = fullContent.length > maxChars;
    const content = truncated ? fullContent.slice(0, maxChars) : fullContent;

    const promptTokens = request.messages.reduce(
      (sum, msg) => sum + estimateTokens(msg.content),
      0,
    );
    const completionTokens = estimateTokens(content);

    return Promise.resolve({
      providerId: 'mock',
      model: request.model,
      content,
      finishReason: truncated ? 'length' : 'stop',
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        estimated: true,
      },
    });
  }
}
