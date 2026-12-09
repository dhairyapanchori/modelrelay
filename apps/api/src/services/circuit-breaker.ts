import { ResilienceStateUnavailableError } from '@modelrelay/core';
import { ProviderAdapterError } from '@modelrelay/providers';
import type { Redis } from 'ioredis';
import type { RedisEvalClient } from './rate-limiter.js';

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerConfig {
  readonly failureThreshold: number;
  readonly failureWindowMs: number;
  readonly openMs: number;
  readonly halfOpenMaxCalls: number;
}

export interface CircuitPermission {
  readonly allowed: boolean;
  readonly state: CircuitState;
  readonly isHalfOpenProbe: boolean;
}

export interface CircuitBreakerStore {
  acquirePermission(
    providerId: string,
    config: CircuitBreakerConfig,
    nowMs: number,
  ): Promise<CircuitPermission>;
  recordSuccess(
    providerId: string,
    config: CircuitBreakerConfig,
    nowMs: number,
    wasHalfOpenProbe: boolean,
  ): Promise<void>;
  recordFailure(
    providerId: string,
    config: CircuitBreakerConfig,
    nowMs: number,
    wasHalfOpenProbe: boolean,
  ): Promise<CircuitState>;
  peekState(
    providerId: string,
    config: CircuitBreakerConfig,
    nowMs: number,
  ): Promise<CircuitState | 'UNKNOWN'>;
}

const SAFE_PROVIDER_ID_PATTERN = /^[a-z0-9-]+$/;

function buildCircuitKey(providerId: string): string {
  if (!SAFE_PROVIDER_ID_PATTERN.test(providerId)) {
    throw new ResilienceStateUnavailableError('Invalid provider identifier for circuit state');
  }
  return `modelrelay:circuit:v1:${providerId}`;
}

const ACQUIRE_LUA = `
local key = KEYS[1]
local nowMs = tonumber(ARGV[1])
local openMs = tonumber(ARGV[2])
local halfOpenMax = tonumber(ARGV[3])
local ttlSeconds = tonumber(ARGV[4])

local state = redis.call('HGET', key, 'state') or 'CLOSED'
local openedAt = tonumber(redis.call('HGET', key, 'openedAtMs') or '0')
local inFlight = tonumber(redis.call('HGET', key, 'halfOpenInFlight') or '0')

if state == 'OPEN' then
  if (nowMs - openedAt) >= openMs then
    state = 'HALF_OPEN'
    inFlight = 0
    redis.call('HSET', key, 'state', 'HALF_OPEN', 'halfOpenInFlight', 0)
  else
    return { 0, 'OPEN', 0 }
  end
end

if state == 'HALF_OPEN' then
  if inFlight >= halfOpenMax then
    return { 0, 'HALF_OPEN', 0 }
  end
  redis.call('HSET', key, 'halfOpenInFlight', inFlight + 1)
  redis.call('EXPIRE', key, ttlSeconds)
  return { 1, 'HALF_OPEN', 1 }
end

return { 1, 'CLOSED', 0 }
`;

const SUCCESS_LUA = `
local key = KEYS[1]
local ttlSeconds = tonumber(ARGV[1])
redis.call('HSET', key, 'state', 'CLOSED', 'failures', 0, 'windowStartMs', 0, 'openedAtMs', 0, 'halfOpenInFlight', 0)
redis.call('EXPIRE', key, ttlSeconds)
return 1
`;

const FAILURE_LUA = `
local key = KEYS[1]
local nowMs = tonumber(ARGV[1])
local threshold = tonumber(ARGV[2])
local windowMs = tonumber(ARGV[3])
local wasProbe = tonumber(ARGV[4])
local ttlSeconds = tonumber(ARGV[5])

local state = redis.call('HGET', key, 'state') or 'CLOSED'
if state == 'HALF_OPEN' or wasProbe == 1 then
  redis.call('HSET', key, 'state', 'OPEN', 'openedAtMs', nowMs, 'halfOpenInFlight', 0, 'failures', threshold)
  redis.call('EXPIRE', key, ttlSeconds)
  return 'OPEN'
end

local windowStart = tonumber(redis.call('HGET', key, 'windowStartMs') or '0')
local failures = tonumber(redis.call('HGET', key, 'failures') or '0')

if windowStart == 0 or (nowMs - windowStart) > windowMs then
  windowStart = nowMs
  failures = 1
else
  failures = failures + 1
end

if failures >= threshold then
  redis.call('HSET', key, 'state', 'OPEN', 'failures', failures, 'windowStartMs', windowStart, 'openedAtMs', nowMs, 'halfOpenInFlight', 0)
  redis.call('EXPIRE', key, ttlSeconds)
  return 'OPEN'
end

redis.call('HSET', key, 'state', 'CLOSED', 'failures', failures, 'windowStartMs', windowStart)
redis.call('EXPIRE', key, ttlSeconds)
return 'CLOSED'
`;

export class RedisCircuitBreakerStore implements CircuitBreakerStore {
  constructor(private readonly redis: RedisEvalClient | Redis) {}

  private ttlSeconds(config: CircuitBreakerConfig): number {
    return Math.max(60, Math.ceil((config.failureWindowMs + config.openMs) / 1000) + 60);
  }

  public async acquirePermission(
    providerId: string,
    config: CircuitBreakerConfig,
    nowMs: number,
  ): Promise<CircuitPermission> {
    const key = buildCircuitKey(providerId);
    try {
      const result = await this.redis.eval(
        ACQUIRE_LUA,
        1,
        key,
        nowMs,
        config.openMs,
        config.halfOpenMaxCalls,
        this.ttlSeconds(config),
      );
      if (!Array.isArray(result) || result.length < 3) {
        throw new ResilienceStateUnavailableError();
      }
      return {
        allowed: Number(result[0]) === 1,
        state: String(result[1]) as CircuitState,
        isHalfOpenProbe: Number(result[2]) === 1,
      };
    } catch (error) {
      if (error instanceof ResilienceStateUnavailableError) {
        throw error;
      }
      throw new ResilienceStateUnavailableError();
    }
  }

  public async recordSuccess(
    providerId: string,
    config: CircuitBreakerConfig,
    _nowMs: number,
    _wasHalfOpenProbe: boolean,
  ): Promise<void> {
    const key = buildCircuitKey(providerId);
    try {
      await this.redis.eval(SUCCESS_LUA, 1, key, this.ttlSeconds(config));
    } catch {
      throw new ResilienceStateUnavailableError();
    }
  }

  public async recordFailure(
    providerId: string,
    config: CircuitBreakerConfig,
    nowMs: number,
    wasHalfOpenProbe: boolean,
  ): Promise<CircuitState> {
    const key = buildCircuitKey(providerId);
    try {
      const state = await this.redis.eval(
        FAILURE_LUA,
        1,
        key,
        nowMs,
        config.failureThreshold,
        config.failureWindowMs,
        wasHalfOpenProbe ? 1 : 0,
        this.ttlSeconds(config),
      );
      return String(state) as CircuitState;
    } catch {
      throw new ResilienceStateUnavailableError();
    }
  }

  public async peekState(
    providerId: string,
    config: CircuitBreakerConfig,
    nowMs: number,
  ): Promise<CircuitState | 'UNKNOWN'> {
    try {
      const key = buildCircuitKey(providerId);
      const client = this.redis as unknown as {
        hget?: (k: string, f: string) => Promise<string | null>;
      };
      if (typeof client.hget !== 'function') {
        return 'UNKNOWN';
      }
      const state = await client.hget(key, 'state');
      if (!state) {
        return 'CLOSED';
      }
      if (state === 'OPEN') {
        const openedAtRaw = await client.hget(key, 'openedAtMs');
        const openedAt = Number(openedAtRaw ?? '0');
        if (nowMs - openedAt >= config.openMs) {
          return 'HALF_OPEN';
        }
      }
      if (state === 'CLOSED' || state === 'OPEN' || state === 'HALF_OPEN') {
        return state;
      }
      return 'UNKNOWN';
    } catch {
      return 'UNKNOWN';
    }
  }
}

interface InMemoryCircuitRecord {
  state: CircuitState;
  failures: number;
  windowStartMs: number;
  openedAtMs: number;
  halfOpenInFlight: number;
}

export class InMemoryCircuitBreakerStore implements CircuitBreakerStore {
  private readonly states = new Map<string, InMemoryCircuitRecord>();

  private getOrCreate(providerId: string): InMemoryCircuitRecord {
    const existing = this.states.get(providerId);
    if (existing) {
      return existing;
    }
    const created: InMemoryCircuitRecord = {
      state: 'CLOSED',
      failures: 0,
      windowStartMs: 0,
      openedAtMs: 0,
      halfOpenInFlight: 0,
    };
    this.states.set(providerId, created);
    return created;
  }

  public acquirePermission(
    providerId: string,
    config: CircuitBreakerConfig,
    nowMs: number,
  ): Promise<CircuitPermission> {
    const record = this.getOrCreate(providerId);

    if (record.state === 'OPEN') {
      if (nowMs - record.openedAtMs >= config.openMs) {
        record.state = 'HALF_OPEN';
        record.halfOpenInFlight = 0;
      } else {
        return Promise.resolve({ allowed: false, state: 'OPEN', isHalfOpenProbe: false });
      }
    }

    if (record.state === 'HALF_OPEN') {
      if (record.halfOpenInFlight >= config.halfOpenMaxCalls) {
        return Promise.resolve({ allowed: false, state: 'HALF_OPEN', isHalfOpenProbe: false });
      }
      record.halfOpenInFlight += 1;
      return Promise.resolve({ allowed: true, state: 'HALF_OPEN', isHalfOpenProbe: true });
    }

    return Promise.resolve({ allowed: true, state: 'CLOSED', isHalfOpenProbe: false });
  }

  public recordSuccess(
    providerId: string,
    _config: CircuitBreakerConfig,
    _nowMs: number,
    _wasHalfOpenProbe: boolean,
  ): Promise<void> {
    this.states.set(providerId, {
      state: 'CLOSED',
      failures: 0,
      windowStartMs: 0,
      openedAtMs: 0,
      halfOpenInFlight: 0,
    });
    return Promise.resolve();
  }

  public recordFailure(
    providerId: string,
    config: CircuitBreakerConfig,
    nowMs: number,
    wasHalfOpenProbe: boolean,
  ): Promise<CircuitState> {
    const record = this.getOrCreate(providerId);

    if (record.state === 'HALF_OPEN' || wasHalfOpenProbe) {
      record.state = 'OPEN';
      record.openedAtMs = nowMs;
      record.halfOpenInFlight = 0;
      record.failures = config.failureThreshold;
      return Promise.resolve('OPEN');
    }

    if (record.windowStartMs === 0 || nowMs - record.windowStartMs > config.failureWindowMs) {
      record.windowStartMs = nowMs;
      record.failures = 1;
    } else {
      record.failures += 1;
    }

    if (record.failures >= config.failureThreshold) {
      record.state = 'OPEN';
      record.openedAtMs = nowMs;
      record.halfOpenInFlight = 0;
      return Promise.resolve('OPEN');
    }

    return Promise.resolve('CLOSED');
  }

  public peekState(
    providerId: string,
    config: CircuitBreakerConfig,
    nowMs: number,
  ): Promise<CircuitState | 'UNKNOWN'> {
    const record = this.states.get(providerId);
    if (!record) {
      return Promise.resolve('CLOSED');
    }
    if (record.state === 'OPEN' && nowMs - record.openedAtMs >= config.openMs) {
      return Promise.resolve('HALF_OPEN');
    }
    return Promise.resolve(record.state);
  }
}

/**
 * Determines whether a provider failure should count toward opening the
 * provider's circuit breaker. Non-retryable client/auth errors never trip
 * the circuit, and 429 rate-limits do not trip CLOSED circuits as outages.
 */
export function shouldCountCircuitFailure(error: unknown, wasHalfOpenProbe: boolean): boolean {
  if (!(error instanceof ProviderAdapterError)) {
    return false;
  }
  if (!error.retryable) {
    return false;
  }
  if (wasHalfOpenProbe) {
    return true;
  }
  return error.code !== 'PROVIDER_RATE_LIMITED';
}

export class CircuitBreakerManager {
  private readonly now: () => number;

  constructor(
    private readonly store: CircuitBreakerStore,
    private readonly config: CircuitBreakerConfig,
    nowFn?: () => number,
  ) {
    this.now = nowFn ?? (() => Date.now());
  }

  public async acquire(providerId: string): Promise<CircuitPermission> {
    return this.store.acquirePermission(providerId, this.config, this.now());
  }

  public async recordSuccess(providerId: string, wasHalfOpenProbe: boolean): Promise<void> {
    await this.store.recordSuccess(providerId, this.config, this.now(), wasHalfOpenProbe);
  }

  public async recordFailure(
    providerId: string,
    error: unknown,
    wasHalfOpenProbe: boolean,
  ): Promise<CircuitState | null> {
    if (!shouldCountCircuitFailure(error, wasHalfOpenProbe)) {
      return null;
    }
    return this.store.recordFailure(providerId, this.config, this.now(), wasHalfOpenProbe);
  }

  public async getStateSnapshot(providerId: string): Promise<CircuitState | 'UNKNOWN'> {
    try {
      return await this.store.peekState(providerId, this.config, this.now());
    } catch {
      return 'UNKNOWN';
    }
  }
}
