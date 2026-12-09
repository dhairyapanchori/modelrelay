import { GatewayRequestTimeoutError, ProviderOverloadedError } from '@modelrelay/core';

export interface ProviderConcurrencyConfig {
  readonly maxConcurrency: number;
  readonly maxQueue: number;
  readonly queueTimeoutMs: number;
}

interface QueuedWaiter {
  readonly resolve: (release: () => void) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly cleanup: () => void;
}

interface ProviderPoolState {
  activeCount: number;
  readonly queue: QueuedWaiter[];
}

export class ProviderConcurrencyLimiter {
  private readonly pools = new Map<string, ProviderPoolState>();
  private readonly activeControllers = new Set<AbortController>();
  private readonly drainWaiters = new Set<() => void>();
  private shuttingDown = false;

  constructor(private readonly config: ProviderConcurrencyConfig) {}

  private getPool(providerId: string): ProviderPoolState {
    let pool = this.pools.get(providerId);
    if (!pool) {
      pool = { activeCount: 0, queue: [] };
      this.pools.set(providerId, pool);
    }
    return pool;
  }

  public getActiveCount(providerId?: string): number {
    if (providerId !== undefined) {
      return this.pools.get(providerId)?.activeCount ?? 0;
    }
    let total = 0;
    for (const pool of this.pools.values()) {
      total += pool.activeCount;
    }
    return total;
  }

  public getQueuedCount(providerId: string): number {
    return this.pools.get(providerId)?.queue.length ?? 0;
  }

  public getStatusSnapshot(providerId: string): {
    activeRequests: number;
    queuedRequests: number;
    configuredConcurrency: number;
  } {
    return {
      activeRequests: this.getActiveCount(providerId),
      queuedRequests: this.getQueuedCount(providerId),
      configuredConcurrency: this.config.maxConcurrency,
    };
  }

  public registerActiveController(controller: AbortController): () => void {
    this.activeControllers.add(controller);
    return () => {
      this.activeControllers.delete(controller);
    };
  }

  public async acquire(providerId: string, signal?: AbortSignal): Promise<() => void> {
    if (this.shuttingDown) {
      throw new ProviderOverloadedError(providerId);
    }

    if (signal?.aborted) {
      throw new GatewayRequestTimeoutError('Request cancelled before acquiring provider permit');
    }

    const pool = this.getPool(providerId);
    if (pool.activeCount < this.config.maxConcurrency) {
      pool.activeCount += 1;
      return this.createReleaseFn(providerId);
    }

    if (pool.queue.length >= this.config.maxQueue) {
      throw new ProviderOverloadedError(providerId);
    }

    return new Promise<() => void>((resolve, reject) => {
      const onAbort = (): void => {
        removeWaiter();
        reject(new GatewayRequestTimeoutError('Request cancelled while waiting for provider slot'));
      };

      const timer = setTimeout(() => {
        removeWaiter();
        reject(new ProviderOverloadedError(providerId));
      }, this.config.queueTimeoutMs);

      const cleanup = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };

      const waiter: QueuedWaiter = {
        resolve,
        reject,
        timer,
        cleanup,
      };

      const removeWaiter = (): void => {
        cleanup();
        const index = pool.queue.indexOf(waiter);
        if (index !== -1) {
          pool.queue.splice(index, 1);
        }
      };

      signal?.addEventListener('abort', onAbort, { once: true });
      pool.queue.push(waiter);
    });
  }

  private createReleaseFn(providerId: string): () => void {
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;

      const pool = this.getPool(providerId);
      const next = !this.shuttingDown ? pool.queue.shift() : undefined;
      if (next) {
        next.cleanup();
        next.resolve(this.createReleaseFn(providerId));
        return;
      }

      pool.activeCount = Math.max(0, pool.activeCount - 1);
      if (this.getActiveCount() === 0) {
        for (const notify of this.drainWaiters) {
          notify();
        }
        this.drainWaiters.clear();
      }
    };
  }

  public async shutdown(graceMs: number): Promise<void> {
    this.shuttingDown = true;

    for (const [providerId, pool] of this.pools.entries()) {
      while (pool.queue.length > 0) {
        const waiter = pool.queue.shift();
        if (waiter) {
          waiter.cleanup();
          waiter.reject(new ProviderOverloadedError(providerId));
        }
      }
    }

    if (this.getActiveCount() === 0) {
      return;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(graceTimer);
        resolve();
      };

      const graceTimer = setTimeout(() => {
        for (const controller of this.activeControllers) {
          controller.abort();
        }
        finish();
      }, graceMs);

      this.drainWaiters.add(finish);
    });
  }
}
