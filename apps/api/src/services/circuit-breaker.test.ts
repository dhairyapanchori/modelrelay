import { ResilienceStateUnavailableError } from '@modelrelay/core';
import { ProviderAdapterError } from '@modelrelay/providers';
import { describe, expect, it } from 'vitest';
import {
  CircuitBreakerManager,
  InMemoryCircuitBreakerStore,
  RedisCircuitBreakerStore,
} from './circuit-breaker.js';

describe('CircuitBreakerManager', () => {
  it('transitions CLOSED -> OPEN -> HALF_OPEN -> CLOSED and reopens on failed probe', async () => {
    let nowMs = 10_000;
    const store = new InMemoryCircuitBreakerStore();
    const cb = new CircuitBreakerManager(
      store,
      {
        failureThreshold: 2,
        failureWindowMs: 5000,
        openMs: 10000,
        halfOpenMaxCalls: 1,
      },
      () => nowMs,
    );

    const outageError = new ProviderAdapterError({
      providerId: 'openai',
      code: 'PROVIDER_UNAVAILABLE',
      message: '503',
      statusCode: 503,
      retryable: true,
    });

    // Initially CLOSED
    expect((await cb.acquire('openai')).state).toBe('CLOSED');

    // Failure 1 -> still CLOSED
    expect(await cb.recordFailure('openai', outageError, false)).toBe('CLOSED');
    // Failure 2 -> opens circuit
    expect(await cb.recordFailure('openai', outageError, false)).toBe('OPEN');

    // OPEN rejects new calls
    const blocked = await cb.acquire('openai');
    expect(blocked.allowed).toBe(false);
    expect(blocked.state).toBe('OPEN');

    // Advance past openMs -> HALF_OPEN allows 1 probe, blocks 2nd concurrent probe
    nowMs += 10_001;
    const probe1 = await cb.acquire('openai');
    const probe2 = await cb.acquire('openai');
    expect(probe1.allowed).toBe(true);
    expect(probe1.state).toBe('HALF_OPEN');
    expect(probe1.isHalfOpenProbe).toBe(true);
    expect(probe2.allowed).toBe(false);

    // Failed probe reopens circuit
    expect(await cb.recordFailure('openai', outageError, true)).toBe('OPEN');

    // Advance again and succeed -> CLOSED
    nowMs += 10_001;
    const probe3 = await cb.acquire('openai');
    expect(probe3.allowed).toBe(true);
    await cb.recordSuccess('openai', true);
    expect((await cb.acquire('openai')).state).toBe('CLOSED');
  });

  it('does not trip on non-retryable errors or 429 rate-limits, and shares state across instances', async () => {
    const sharedStore = new InMemoryCircuitBreakerStore();
    const config = {
      failureThreshold: 2,
      failureWindowMs: 5000,
      openMs: 10000,
      halfOpenMaxCalls: 1,
    };
    const instanceA = new CircuitBreakerManager(sharedStore, config, () => 1000);
    const instanceB = new CircuitBreakerManager(sharedStore, config, () => 1000);

    const authErr = new ProviderAdapterError({
      providerId: 'openai',
      code: 'PROVIDER_AUTH_ERROR',
      message: '401',
      statusCode: 502,
      retryable: false,
    });
    const rateErr = new ProviderAdapterError({
      providerId: 'openai',
      code: 'PROVIDER_RATE_LIMITED',
      message: '429',
      statusCode: 429,
      retryable: true,
    });

    expect(await instanceA.recordFailure('openai', authErr, false)).toBeNull();
    expect(await instanceA.recordFailure('openai', rateErr, false)).toBeNull();

    const outageErr = new ProviderAdapterError({
      providerId: 'openai',
      code: 'PROVIDER_TIMEOUT',
      message: '504',
      statusCode: 504,
      retryable: true,
    });
    await instanceA.recordFailure('openai', outageErr, false);
    await instanceB.recordFailure('openai', outageErr, false);

    // Instance A sees circuit OPEN because state is shared
    expect((await instanceA.acquire('openai')).allowed).toBe(false);
  });

  it('fails safely with RESILIENCE_STATE_UNAVAILABLE when Redis errors', async () => {
    const redisStore = new RedisCircuitBreakerStore({
      eval: () => Promise.reject(new Error('ECONNREFUSED')),
    });
    const cb = new CircuitBreakerManager(redisStore, {
      failureThreshold: 5,
      failureWindowMs: 30000,
      openMs: 30000,
      halfOpenMaxCalls: 1,
    });

    await expect(cb.acquire('openai')).rejects.toBeInstanceOf(ResilienceStateUnavailableError);
  });
});
