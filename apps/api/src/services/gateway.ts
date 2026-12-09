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
  type ResolvedRoute,
} from '@modelrelay/providers';
import { CircuitBreakerManager, InMemoryCircuitBreakerStore } from './circuit-breaker.js';
import { ProviderConcurrencyLimiter } from './provider-concurrency.js';
import {
  ResilientProviderExecutor,
  type ResilientExecutionMetadata,
} from './resilient-provider-executor.js';
import { RetryPolicy } from './retry-policy.js';

export interface GatewayChatExecutionResult {
  response: ChatCompletionResponse;
  providerId: ProviderId;
  targetModel: string;
  usage: ProviderTokenUsage;
  metadata?: ResilientExecutionMetadata;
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

  for (const policy of env.MODEL_ROUTE_POLICIES_JSON) {
    resolver.registerRoutePolicy({
      alias: policy.alias,
      candidates: policy.candidates.map((c) => ({
        providerId: c.providerId,
        targetModel: c.modelId,
      })),
      ownedBy: 'modelrelay',
      created: createdTimestamp,
    });
  }

  return resolver;
}

function createDefaultExecutor(): ResilientProviderExecutor {
  const cb = new CircuitBreakerManager(new InMemoryCircuitBreakerStore(), {
    failureThreshold: 5,
    failureWindowMs: 30000,
    openMs: 30000,
    halfOpenMaxCalls: 1,
  });
  const limiter = new ProviderConcurrencyLimiter({
    maxConcurrency: 20,
    maxQueue: 40,
    queueTimeoutMs: 1000,
  });
  const retry = new RetryPolicy({
    maxAttempts: 1,
    baseDelayMs: 250,
    maxDelayMs: 3000,
  });
  return new ResilientProviderExecutor(cb, limiter, retry, { requestTimeoutMs: 60000 });
}

export class GatewayService {
  private readonly executor: ResilientProviderExecutor;

  constructor(
    private readonly resolver: ModelResolver,
    executor?: ResilientProviderExecutor,
  ) {
    this.executor = executor ?? createDefaultExecutor();
  }

  public resolveRouteForChat(request: ChatCompletionRequest): ResolvedRoute {
    if (request.stream) {
      throw new UnsupportedFeatureError(
        'Streaming responses (stream=true) are not supported in Phase 6; set stream=false or omit it.',
      );
    }

    try {
      return this.resolver.resolveRoute(request.model);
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

  public resolveForChat(request: ChatCompletionRequest): ResolvedModel {
    const route = this.resolveRouteForChat(request);
    const primary = route.candidates[0];
    if (!primary) {
      throw new UnknownModelError(request.model);
    }
    return {
      alias: route.alias,
      targetModel: primary.targetModel,
      adapter: primary.adapter,
    };
  }

  public async executeResilientRoute(
    route: ResolvedRoute,
    request: ChatCompletionRequest,
    signal?: AbortSignal,
  ): Promise<GatewayChatExecutionResult> {
    const result = await this.executor.executeRoute({
      route,
      request: {
        messages: request.messages,
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
        ...(request.max_tokens !== undefined ? { maxTokens: request.max_tokens } : {}),
      },
      ...(signal ? { signal } : {}),
    });

    const response: ChatCompletionResponse = {
      id: `chatcmpl_${randomUUID().replace(/-/g, '')}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: route.alias,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: result.response.content,
          },
          finish_reason: result.response.finishReason,
        },
      ],
      usage: {
        prompt_tokens: result.response.usage.promptTokens,
        completion_tokens: result.response.usage.completionTokens,
        total_tokens: result.response.usage.totalTokens,
      },
    };

    return {
      response,
      providerId: result.metadata.providerId,
      targetModel: result.metadata.targetModel,
      usage: result.response.usage,
      metadata: result.metadata,
    };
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
        throw new ProviderExecutionError(error.message, error.statusCode, error.code, {
          retryable: error.retryable,
          ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
        });
      }
      throw new ProviderExecutionError('Upstream provider execution failed');
    }
  }

  public async createChatCompletion(
    request: ChatCompletionRequest,
  ): Promise<ChatCompletionResponse> {
    const route = this.resolveRouteForChat(request);
    const execution = await this.executeResilientRoute(route, request);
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
