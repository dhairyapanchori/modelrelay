import { RateLimitServiceUnavailableError } from '@modelrelay/core';
import { describe, expect, it } from 'vitest';
import { RedisRateLimiter, type RedisEvalClient } from './rate-limiter.js';

/**
 * Deterministic in-memory Lua evaluator mimicking the Redis fixed-window
 * atomic rate-limit script semantics.
 */
class MockRedisEvalClient implements RedisEvalClient {
  public readonly store = new Map<string, number>();
  public readonly expiries = new Map<string, number>();

  public eval(_script: string, numkeys: number, ...args: Array<string | number>): Promise<unknown> {
    if (numkeys !== 2) {
      throw new Error('Expected 2 keys');
    }
    const tenantKey = String(args[0]);
    const apiKey = String(args[1]);
    const tenantLimit = Number(args[2]);
    const keyLimit = Number(args[3]);
    const ttlSeconds = Number(args[4]);

    const tenantCount = this.store.get(tenantKey) ?? 0;
    const keyCount = this.store.get(apiKey) ?? 0;

    if (tenantCount >= tenantLimit) {
      return Promise.resolve([0, 'tenant', tenantCount, keyCount]);
    }
    if (keyCount >= keyLimit) {
      return Promise.resolve([0, 'key', tenantCount, keyCount]);
    }

    const newTenant = tenantCount + 1;
    const newKey = keyCount + 1;
    this.store.set(tenantKey, newTenant);
    this.store.set(apiKey, newKey);
    if (newTenant === 1) {
      this.expiries.set(tenantKey, ttlSeconds);
    }
    if (newKey === 1) {
      this.expiries.set(apiKey, ttlSeconds);
    }

    return Promise.resolve([1, 'ok', newTenant, newKey]);
  }
}

describe('RedisRateLimiter', () => {
  it('allows requests within limits and tracks remaining allowance', async () => {
    const redis = new MockRedisEvalClient();
    const limiter = new RedisRateLimiter(redis);
    const nowMs = 1_700_000_010_000;

    const first = await limiter.checkAndConsume({
      tenantId: 'ten_1',
      apiKeyId: 'key_1',
      tenantLimit: 10,
      apiKeyLimit: 3,
      nowMs,
    });

    expect(first.allowed).toBe(true);
    expect(first.remaining).toBe(2);
    expect(first.headers['RateLimit-Limit']).toBe('3');
    expect(first.headers['RateLimit-Remaining']).toBe('2');
  });

  it('rejects when API key limit is reached without incrementing tenant counter', async () => {
    const redis = new MockRedisEvalClient();
    const limiter = new RedisRateLimiter(redis);
    const nowMs = 1_700_000_010_000;

    await limiter.checkAndConsume({
      tenantId: 'ten_1',
      apiKeyId: 'key_1',
      tenantLimit: 10,
      apiKeyLimit: 2,
      nowMs,
    });
    await limiter.checkAndConsume({
      tenantId: 'ten_1',
      apiKeyId: 'key_1',
      tenantLimit: 10,
      apiKeyLimit: 2,
      nowMs,
    });

    const blocked = await limiter.checkAndConsume({
      tenantId: 'ten_1',
      apiKeyId: 'key_1',
      tenantLimit: 10,
      apiKeyLimit: 2,
      nowMs,
    });

    expect(blocked.allowed).toBe(false);
    expect(blocked.exceededDimension).toBe('key');
    expect(blocked.headers['Retry-After']).toBeTruthy();

    // Tenant counter must still be 2 (not incremented on rejected request)
    const windowId = Math.floor(Math.floor(nowMs / 1000) / 60);
    expect(redis.store.get(`modelrelay:ratelimit:v1:tenant:ten_1:${String(windowId)}`)).toBe(2);
  });

  it('enforces shared tenant aggregate limit across multiple API keys and resets on new window', async () => {
    const redis = new MockRedisEvalClient();
    const limiter = new RedisRateLimiter(redis);
    const window1Ms = 1_700_000_040_000;

    const r1 = await limiter.checkAndConsume({
      tenantId: 'ten_shared',
      apiKeyId: 'key_a',
      tenantLimit: 2,
      apiKeyLimit: 10,
      nowMs: window1Ms,
    });
    const r2 = await limiter.checkAndConsume({
      tenantId: 'ten_shared',
      apiKeyId: 'key_b',
      tenantLimit: 2,
      apiKeyLimit: 10,
      nowMs: window1Ms,
    });
    const r3 = await limiter.checkAndConsume({
      tenantId: 'ten_shared',
      apiKeyId: 'key_c',
      tenantLimit: 2,
      apiKeyLimit: 10,
      nowMs: window1Ms,
    });

    expect(r1.allowed).toBe(true);
    expect(r2.allowed).toBe(true);
    expect(r3.allowed).toBe(false);
    expect(r3.exceededDimension).toBe('tenant');

    // Next 60s window resets allowance
    const nextWindow = await limiter.checkAndConsume({
      tenantId: 'ten_shared',
      apiKeyId: 'key_c',
      tenantLimit: 2,
      apiKeyLimit: 10,
      nowMs: window1Ms + 60_000,
    });
    expect(nextWindow.allowed).toBe(true);
  });

  it('handles parallel requests atomically and fails closed when Redis errors', async () => {
    const redis = new MockRedisEvalClient();
    const limiter = new RedisRateLimiter(redis);
    const nowMs = 1_700_000_010_000;

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        limiter.checkAndConsume({
          tenantId: 'ten_p',
          apiKeyId: 'key_p',
          tenantLimit: 10,
          apiKeyLimit: 3,
          nowMs,
        }),
      ),
    );

    expect(results.filter((r) => r.allowed)).toHaveLength(3);
    expect(results.filter((r) => !r.allowed)).toHaveLength(2);

    const failingLimiter = new RedisRateLimiter({
      eval: () => Promise.reject(new Error('ECONNREFUSED')),
    });

    await expect(
      failingLimiter.checkAndConsume({
        tenantId: 'ten_p',
        apiKeyId: 'key_p',
        tenantLimit: 10,
        apiKeyLimit: 3,
      }),
    ).rejects.toBeInstanceOf(RateLimitServiceUnavailableError);
  });
});
