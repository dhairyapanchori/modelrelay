import { randomUUID } from 'node:crypto';
import type { EnvConfig } from '@modelrelay/config';
import type {
  ChatCompletionRequest,
  ChatCompletionResponse,
  ModelsListResponse,
} from '@modelrelay/contracts';
import {
  ProviderExecutionError,
  UnknownModelError,
  UnknownProviderError,
  UnsupportedFeatureError,
} from '@modelrelay/core';
import {
  AnthropicProvider,
  MockProvider,
  ModelNotFoundError,
  ModelResolver,
  OpenAIProvider,
  ProviderAdapterError,
  ProviderNotRegisteredError,
  ProviderRegistry,
  type ProviderId,
  type ProviderTokenUsage,
  type ResolvedModel,
} from '@modelrelay/providers';

export interface GatewayChatExecutionResult {
  response: ChatCompletionResponse;
  providerId: ProviderId;
  targetModel: string;
  usage: ProviderTokenUsage;
}

export function createDefaultModelResolver(env: EnvConfig): ModelResolver {
  const registry = new ProviderRegistry();
  const createdTimestamp = Math.floor(Date.now() / 1000);

  registry.register(new MockProvider());
  const resolver = new ModelResolver(registry);
  resolver.registerAlias({
    alias: 'modelrelay/mock',
    providerId: 'mock',
    targetModel: 'mock-1',
    ownedBy: 'modelrelay',
    created: createdTimestamp,
  });

  if (env.OPENAI_API_KEY) {
    registry.register(
      new OpenAIProvider({
        apiKey: env.OPENAI_API_KEY,
        defaultModel: env.OPENAI_MODEL,
        timeoutMs: env.PROVIDER_TIMEOUT_MS,
        defaultMaxTokens: env.PROVIDER_DEFAULT_MAX_TOKENS,
      }),
    );
    resolver.registerAlias({
      alias: `openai/${env.OPENAI_MODEL}`,
      providerId: 'openai',
      targetModel: env.OPENAI_MODEL,
      ownedBy: 'openai',
      created: createdTimestamp,
    });
  }

  if (env.ANTHROPIC_API_KEY) {
    registry.register(
      new AnthropicProvider({
        apiKey: env.ANTHROPIC_API_KEY,
        defaultModel: env.ANTHROPIC_MODEL,
        timeoutMs: env.PROVIDER_TIMEOUT_MS,
        defaultMaxTokens: env.PROVIDER_DEFAULT_MAX_TOKENS,
      }),
    );
    resolver.registerAlias({
      alias: `anthropic/${env.ANTHROPIC_MODEL}`,
      providerId: 'anthropic',
      targetModel: env.ANTHROPIC_MODEL,
      ownedBy: 'anthropic',
      created: createdTimestamp,
    });
  }

  return resolver;
}

export class GatewayService {
  constructor(private readonly resolver: ModelResolver) {}

  public resolveForChat(request: ChatCompletionRequest): ResolvedModel {
    if (request.stream) {
      throw new UnsupportedFeatureError(
        'Streaming responses (stream=true) are not supported in Phase 5; set stream=false or omit it.',
      );
    }

    try {
      return this.resolver.resolve(request.model);
    } catch (error) {
      if (error instanceof ModelNotFoundError) {
        throw new UnknownModelError(error.modelAlias);
      }
      if (error instanceof ProviderNotRegisteredError) {
        throw new UnknownProviderError(error.providerId);
      }
      throw error;
    }
  }

  public async executeResolvedChat(
    resolved: ResolvedModel,
    request: ChatCompletionRequest,
  ): Promise<GatewayChatExecutionResult> {
    try {
      const providerResponse = await resolved.adapter.completeChat({
        model: resolved.targetModel,
        messages: request.messages,
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
        ...(request.max_tokens !== undefined ? { maxTokens: request.max_tokens } : {}),
      });

      const response: ChatCompletionResponse = {
        id: `chatcmpl_${randomUUID().replace(/-/g, '')}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: resolved.alias,
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: providerResponse.content,
            },
            finish_reason: providerResponse.finishReason,
          },
        ],
        usage: {
          prompt_tokens: providerResponse.usage.promptTokens,
          completion_tokens: providerResponse.usage.completionTokens,
          total_tokens: providerResponse.usage.totalTokens,
        },
      };

      return {
        response,
        providerId: providerResponse.providerId,
        targetModel: resolved.targetModel,
        usage: providerResponse.usage,
      };
    } catch (error) {
      if (error instanceof ProviderAdapterError) {
        throw new ProviderExecutionError(error.message, error.statusCode, error.code);
      }
      throw new ProviderExecutionError('Upstream provider execution failed');
    }
  }

  public async createChatCompletion(
    request: ChatCompletionRequest,
  ): Promise<ChatCompletionResponse> {
    const resolved = this.resolveForChat(request);
    const execution = await this.executeResolvedChat(resolved, request);
    return execution.response;
  }

  public listModels(): ModelsListResponse {
    const aliases = this.resolver.listAliases();
    return {
      object: 'list',
      data: aliases.map((entry) => ({
        id: entry.alias,
        object: 'model',
        created: entry.created,
        owned_by: entry.ownedBy,
        provider: entry.providerId,
      })),
    };
  }
}
