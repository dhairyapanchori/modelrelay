import { GatewayRequestTimeoutError, ProviderOverloadedError } from '@modelrelay/core';
import { describe, expect, it } from 'vitest';
import { ProviderConcurrencyLimiter } from './provider-concurrency.js';

describe('ProviderConcurrencyLimiter', () => {
  it('executes up to maxConcurrency, queues FIFO, and releases permits cleanly', async () => {
    const limiter = new ProviderConcurrencyLimiter({
      maxConcurrency: 1,
      maxQueue: 2,
      queueTimeoutMs: 500,
    });

    const release1 = await limiter.acquire('openai');
    expect(limiter.getActiveCount('openai')).toBe(1);

    const order: number[] = [];
    const p2 = limiter.acquire('openai').then((rel) => {
      order.push(2);
      return rel;
    });
    const p3 = limiter.acquire('openai').then((rel) => {
      order.push(3);
      return rel;
    });

    // 4th exceeds maxQueue=2
    await expect(limiter.acquire('openai')).rejects.toBeInstanceOf(ProviderOverloadedError);

    release1();
    const release2 = await p2;
    release2();
    const release3 = await p3;
    release3();

    expect(order).toEqual([2, 3]);
    expect(limiter.getActiveCount('openai')).toBe(0);
    expect(limiter.getQueuedCount('openai')).toBe(0);
  });

  it('rejects on queue timeout and abort signal without leaking permits', async () => {
    const limiter = new ProviderConcurrencyLimiter({
      maxConcurrency: 1,
      maxQueue: 2,
      queueTimeoutMs: 30,
    });

    const release1 = await limiter.acquire('anthropic');
    await expect(limiter.acquire('anthropic')).rejects.toBeInstanceOf(ProviderOverloadedError);

    const controller = new AbortController();
    const abortedPromise = limiter.acquire('anthropic', controller.signal);
    controller.abort();
    await expect(abortedPromise).rejects.toBeInstanceOf(GatewayRequestTimeoutError);

    release1();
    expect(limiter.getActiveCount('anthropic')).toBe(0);
  });

  it('rejects new calls on shutdown and aborts active calls after grace expiration', async () => {
    const limiter = new ProviderConcurrencyLimiter({
      maxConcurrency: 2,
      maxQueue: 2,
      queueTimeoutMs: 500,
    });

    const release1 = await limiter.acquire('openai');
    const activeController = new AbortController();
    limiter.registerActiveController(activeController);

    const shutdownPromise = limiter.shutdown(30);
    await expect(limiter.acquire('openai')).rejects.toBeInstanceOf(ProviderOverloadedError);

    await shutdownPromise;
    expect(activeController.signal.aborted).toBe(true);
    release1();
  });
});
