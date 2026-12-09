import { GatewayRequestTimeoutError } from '@modelrelay/core';
import { parseRetryAfterMs, ProviderAdapterError } from '@modelrelay/providers';
import { describe, expect, it, vi } from 'vitest';
import { computeExponentialJitterDelayMs, RetryPolicy } from './retry-policy.js';

describe('RetryPolicy & Retry-After', () => {
  it('succeeds on first attempt without sleeping', async () => {
    const sleep = vi.fn(() => Promise.resolve());
    const policy = new RetryPolicy(
      { maxAttempts: 3, baseDelayMs: 250, maxDelayMs: 3000 },
      { sleep, now: () => 1000 },
    );

    const res = await policy.execute(() => Promise.resolve('ok'), { deadlineMs: 10000 });
    expect(res).toEqual({ value: 'ok', attempts: 1 });
    expect(sleep).not.toHaveBeenCalled();
  });

  it('retries retryable errors up to maxAttempts with bounded exponential backoff and jitter', async () => {
    const sleepDelays: number[] = [];
    const policy = new RetryPolicy(
      { maxAttempts: 3, baseDelayMs: 200, maxDelayMs: 500 },
      {
        now: () => 1000,
        random: () => 0.5,
        sleep: (ms) => {
          sleepDelays.push(ms);
          return Promise.resolve();
        },
      },
    );

    let count = 0;
    const res = await policy.execute(
      () => {
        count += 1;
        if (count < 3) {
          return Promise.reject(
            new ProviderAdapterError({
              providerId: 'openai',
              code: 'PROVIDER_UNAVAILABLE',
              message: '503',
              statusCode: 503,
              retryable: true,
            }),
          );
        }
        return Promise.resolve('recovered');
      },
      { deadlineMs: 60000 },
    );

    expect(res).toEqual({ value: 'recovered', attempts: 3 });
    expect(sleepDelays).toEqual([100, 200]);
    expect(computeExponentialJitterDelayMs(10, 200, 500, () => 1)).toBe(500);
  });

  it('does not retry non-retryable errors', async () => {
    const sleep = vi.fn(() => Promise.resolve());
    const policy = new RetryPolicy(
      { maxAttempts: 3, baseDelayMs: 200, maxDelayMs: 1000 },
      { sleep, now: () => 1000 },
    );

    let attempts = 0;
    await expect(
      policy.execute(
        () => {
          attempts += 1;
          return Promise.reject(
            new ProviderAdapterError({
              providerId: 'openai',
              code: 'PROVIDER_AUTH_ERROR',
              message: 'auth failed',
              statusCode: 502,
              retryable: false,
            }),
          );
        },
        { deadlineMs: 10000 },
      ),
    ).rejects.toMatchObject({ code: 'PROVIDER_AUTH_ERROR' });

    expect(attempts).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('respects Retry-After when within deadline and skips retry when Retry-After exceeds deadline', async () => {
    const sleepDelays: number[] = [];
    const policy = new RetryPolicy(
      { maxAttempts: 2, baseDelayMs: 100, maxDelayMs: 2000 },
      {
        now: () => 1000,
        sleep: (ms) => {
          sleepDelays.push(ms);
          return Promise.resolve();
        },
      },
    );

    let attempt = 0;
    const res = await policy.execute(
      () => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.reject(
            new ProviderAdapterError({
              providerId: 'openai',
              code: 'PROVIDER_RATE_LIMITED',
              message: '429',
              statusCode: 429,
              retryable: true,
              retryAfterMs: 750,
            }),
          );
        }
        return Promise.resolve('ok');
      },
      { deadlineMs: 5000 },
    );
    expect(res.value).toBe('ok');
    expect(sleepDelays).toEqual([750]);

    // Exceeds remaining deadline -> stops immediately
    await expect(
      policy.execute(
        () =>
          Promise.reject(
            new ProviderAdapterError({
              providerId: 'openai',
              code: 'PROVIDER_RATE_LIMITED',
              message: '429',
              statusCode: 429,
              retryable: true,
              retryAfterMs: 1500,
            }),
          ),
        { deadlineMs: 1500 },
      ),
    ).rejects.toMatchObject({ code: 'PROVIDER_RATE_LIMITED' });
  });

  it('parses Retry-After seconds and HTTP dates safely and ignores malformed values', () => {
    expect(parseRetryAfterMs({ 'retry-after': '3' }, 1000)).toBe(3000);
    expect(
      parseRetryAfterMs(
        { 'Retry-After': 'Wed, 21 Oct 2015 07:28:05 GMT' },
        Date.parse('Wed, 21 Oct 2015 07:28:00 GMT'),
      ),
    ).toBe(5000);
    expect(parseRetryAfterMs({ 'retry-after': 'not-a-number' }, 1000)).toBeUndefined();
    expect(parseRetryAfterMs({ 'retry-after': '-5' }, 1000)).toBeUndefined();
  });

  it('aborts cleanly during backoff when cancelled', async () => {
    const controller = new AbortController();
    const policy = new RetryPolicy(
      { maxAttempts: 2, baseDelayMs: 5000, maxDelayMs: 5000 },
      { random: () => 1 },
    );

    setTimeout(() => {
      controller.abort();
    }, 15);

    await expect(
      policy.execute(
        () =>
          Promise.reject(
            new ProviderAdapterError({
              providerId: 'openai',
              code: 'PROVIDER_UNAVAILABLE',
              message: '503',
              statusCode: 503,
              retryable: true,
            }),
          ),
        { deadlineMs: Date.now() + 30000, signal: controller.signal },
      ),
    ).rejects.toBeInstanceOf(GatewayRequestTimeoutError);
  });
});
