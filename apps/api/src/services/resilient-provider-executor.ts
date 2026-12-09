import {
  AllProvidersUnavailableError,
  GatewayRequestTimeoutError,
  ProviderCircuitOpenError,
  ProviderExecutionError,
  ProviderOverloadedError,
  ResilienceStateUnavailableError,
} from '@modelrelay/core';
import {
  ProviderAdapterError,
  type ProviderChatRequest,
  type ProviderChatResponse,
  type ProviderId,
  type ResolvedRoute,
} from '@modelrelay/providers';
import type { TelemetryService } from '../observability/telemetry.js';
import type { CircuitBreakerManager } from './circuit-breaker.js';
import type { ProviderConcurrencyLimiter } from './provider-concurrency.js';
import type { RetryPolicy } from './retry-policy.js';

export interface ResilientExecutionMetadata {
  readonly providerId: ProviderId;
  readonly targetModel: string;
  readonly attempts: number;
  readonly fallbackUsed: boolean;
  readonly failedProviders: readonly ProviderId[];
}

export interface ResilientExecutionResult {
  readonly response: ProviderChatResponse;
  readonly metadata: ResilientExecutionMetadata;
}

export interface ResilientExecutorConfig {
  readonly requestTimeoutMs: number;
}

export class ResilientProviderExecutor {
  private readonly now: () => number;

  constructor(
    private readonly circuitBreaker: CircuitBreakerManager,
    private readonly concurrencyLimiter: ProviderConcurrencyLimiter,
    private readonly retryPolicy: RetryPolicy,
    private readonly config: ResilientExecutorConfig,
    nowFn?: () => number,
    private readonly telemetry?: TelemetryService,
  ) {
    this.now = nowFn ?? (() => Date.now());
  }

  public async executeRoute(params: {
    route: ResolvedRoute;
    request: Omit<ProviderChatRequest, 'model'>;
    signal?: AbortSignal;
  }): Promise<ResilientExecutionResult> {
    const deadlineMs = this.now() + this.config.requestTimeoutMs;
    const routeController = new AbortController();
    const unregisterController = this.concurrencyLimiter.registerActiveController(routeController);

    const onOuterAbort = (): void => {
      routeController.abort();
    };
    params.signal?.addEventListener('abort', onOuterAbort, { once: true });

    let totalAttempts = 0;
    let skippedOpenCircuits = 0;
    let lastError: unknown;
    const failedProviders: ProviderId[] = [];

    try {
      for (let idx = 0; idx < params.route.candidates.length; idx += 1) {
        const candidate = params.route.candidates[idx];
        if (!candidate) {
          continue;
        }

        if (routeController.signal.aborted || this.now() >= deadlineMs) {
          throw new GatewayRequestTimeoutError('Gateway request deadline exceeded');
        }

        const permission = await this.circuitBreaker.acquire(candidate.providerId);
        this.telemetry?.setCircuitState(candidate.providerId, permission.state);
        if (!permission.allowed) {
          skippedOpenCircuits += 1;
          failedProviders.push(candidate.providerId);
          continue;
        }

        try {
          const retryResult = await this.retryPolicy.execute(
            async (attemptSignal, attemptNumber) => {
              totalAttempts += 1;
              if (attemptNumber > 1) {
                this.telemetry?.recordRetry(candidate.providerId, 'retryable_error');
              }
              const attemptStart = performance.now();
              const release = await this.concurrencyLimiter.acquire(
                candidate.providerId,
                attemptSignal,
              );
              try {
                const runAttempt = () =>
                  candidate.adapter.completeChat(
                    {
                      ...params.request,
                      model: candidate.targetModel,
                    },
                    { signal: attemptSignal },
                  );
                const result = this.telemetry
                  ? await this.telemetry.withSpan(
                      'provider.attempt',
                      {
                        'modelrelay.provider': candidate.providerId,
                        'modelrelay.model': candidate.targetModel,
                        'modelrelay.attempt': attemptNumber,
                      },
                      runAttempt,
                    )
                  : await runAttempt();

                this.telemetry?.recordProviderAttempt(
                  candidate.providerId,
                  candidate.targetModel,
                  'success',
                  (performance.now() - attemptStart) / 1000,
                );
                return result;
              } catch (attemptErr) {
                const isTimeout =
                  attemptErr instanceof GatewayRequestTimeoutError ||
                  (attemptErr instanceof ProviderAdapterError &&
                    attemptErr.code === 'PROVIDER_TIMEOUT');
                this.telemetry?.recordProviderAttempt(
                  candidate.providerId,
                  candidate.targetModel,
                  isTimeout ? 'timeout' : 'error',
                  (performance.now() - attemptStart) / 1000,
                );
                throw attemptErr;
              } finally {
                release();
              }
            },
            {
              deadlineMs,
              signal: routeController.signal,
            },
          );

          await this.circuitBreaker.recordSuccess(candidate.providerId, permission.isHalfOpenProbe);
          this.telemetry?.setCircuitState(candidate.providerId, 'CLOSED');

          return {
            response: retryResult.value,
            metadata: {
              providerId: candidate.providerId,
              targetModel: candidate.targetModel,
              attempts: totalAttempts,
              fallbackUsed: idx > 0,
              failedProviders,
            },
          };
        } catch (error) {
          if (
            error instanceof GatewayRequestTimeoutError ||
            error instanceof ResilienceStateUnavailableError
          ) {
            throw error;
          }

          if (error instanceof ProviderOverloadedError) {
            lastError = error;
            failedProviders.push(candidate.providerId);
            continue;
          }

          if (error instanceof ProviderAdapterError) {
            if (!error.retryable) {
              throw new ProviderExecutionError(error.message, error.statusCode, error.code, {
                retryable: false,
                ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
              });
            }

            const nextState = await this.circuitBreaker.recordFailure(
              candidate.providerId,
              error,
              permission.isHalfOpenProbe,
            );
            if (nextState) {
              this.telemetry?.setCircuitState(candidate.providerId, nextState);
            }
            lastError = error;
            failedProviders.push(candidate.providerId);
            continue;
          }

          throw error;
        }
      }

      if (skippedOpenCircuits > 0 && skippedOpenCircuits === params.route.candidates.length) {
        if (params.route.candidates.length === 1 && params.route.candidates[0]) {
          throw new ProviderCircuitOpenError(params.route.candidates[0].providerId);
        }
        throw new AllProvidersUnavailableError(
          'All configured provider circuits are currently open',
        );
      }

      if (lastError instanceof ProviderAdapterError) {
        throw new ProviderExecutionError(lastError.message, lastError.statusCode, lastError.code, {
          retryable: lastError.retryable,
          ...(lastError.retryAfterMs !== undefined ? { retryAfterMs: lastError.retryAfterMs } : {}),
        });
      }

      if (lastError instanceof ProviderOverloadedError) {
        throw lastError;
      }

      throw new AllProvidersUnavailableError();
    } finally {
      unregisterController();
      params.signal?.removeEventListener('abort', onOuterAbort);
    }
  }
}
