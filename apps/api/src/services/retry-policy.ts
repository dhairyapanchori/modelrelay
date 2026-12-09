import { GatewayRequestTimeoutError } from '@modelrelay/core';
import { ProviderAdapterError } from '@modelrelay/providers';

export interface RetryPolicyConfig {
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
}

export interface RetryRuntimeDeps {
  readonly now?: () => number;
  readonly random?: () => number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface RetryExecutionResult<T> {
  readonly value: T;
  readonly attempts: number;
}

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  if (signal?.aborted) {
    return Promise.reject(new GatewayRequestTimeoutError('Request aborted during retry backoff'));
  }

  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new GatewayRequestTimeoutError('Request aborted during retry backoff'));
    };

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function computeExponentialJitterDelayMs(
  attempt: number,
  baseDelayMs: number,
  maxDelayMs: number,
  randomFn: () => number,
): number {
  const exponent = Math.max(0, attempt - 1);
  const capped = Math.min(maxDelayMs, baseDelayMs * 2 ** exponent);
  const ratio = Math.min(1, Math.max(0, randomFn()));
  return Math.floor(capped * ratio);
}

export function computeRetryDelayMs(params: {
  attempt: number;
  error: ProviderAdapterError;
  config: RetryPolicyConfig;
  remainingDeadlineMs: number;
  randomFn: () => number;
}): number | null {
  const { attempt, error, config, remainingDeadlineMs, randomFn } = params;

  if (!error.retryable || remainingDeadlineMs <= 0) {
    return null;
  }

  if (error.retryAfterMs !== undefined) {
    if (error.retryAfterMs > config.maxDelayMs || error.retryAfterMs >= remainingDeadlineMs) {
      return null;
    }
    return error.retryAfterMs;
  }

  const backoffMs = computeExponentialJitterDelayMs(
    attempt,
    config.baseDelayMs,
    config.maxDelayMs,
    randomFn,
  );
  if (backoffMs >= remainingDeadlineMs) {
    return null;
  }
  return backoffMs;
}

export class RetryPolicy {
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(
    private readonly config: RetryPolicyConfig,
    deps: RetryRuntimeDeps = {},
  ) {
    this.now = deps.now ?? (() => Date.now());
    this.random = deps.random ?? (() => Math.random());
    this.sleep = deps.sleep ?? defaultSleep;
  }

  public async execute<T>(
    fn: (attemptSignal: AbortSignal, attemptNumber: number) => Promise<T>,
    options: {
      deadlineMs: number;
      signal?: AbortSignal;
    },
  ): Promise<RetryExecutionResult<T>> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= this.config.maxAttempts; attempt += 1) {
      if (options.signal?.aborted) {
        throw new GatewayRequestTimeoutError('Gateway request was cancelled');
      }

      const remainingMs = options.deadlineMs - this.now();
      if (remainingMs <= 0) {
        throw new GatewayRequestTimeoutError('Gateway request deadline exceeded');
      }

      const attemptController = new AbortController();
      const onOuterAbort = (): void => {
        attemptController.abort();
      };
      options.signal?.addEventListener('abort', onOuterAbort, { once: true });

      const deadlineTimer = setTimeout(() => {
        attemptController.abort();
      }, remainingMs);

      try {
        const value = await fn(attemptController.signal, attempt);
        return { value, attempts: attempt };
      } catch (error) {
        lastError = error;

        if (options.signal?.aborted || this.now() >= options.deadlineMs) {
          throw new GatewayRequestTimeoutError('Gateway request deadline exceeded');
        }

        if (!(error instanceof ProviderAdapterError) || !error.retryable) {
          throw error;
        }

        if (attempt >= this.config.maxAttempts) {
          throw error;
        }

        const delayMs = computeRetryDelayMs({
          attempt,
          error,
          config: this.config,
          remainingDeadlineMs: options.deadlineMs - this.now(),
          randomFn: this.random,
        });

        if (delayMs === null) {
          throw error;
        }

        await this.sleep(delayMs, options.signal);
      } finally {
        clearTimeout(deadlineTimer);
        options.signal?.removeEventListener('abort', onOuterAbort);
      }
    }

    throw lastError;
  }
}
