import { RateLimitServiceUnavailableError } from '@modelrelay/core';
import type { Redis } from 'ioredis';

const RATE_LIMIT_LUA = `
local tenantKey = KEYS[1]
local apiKey = KEYS[2]
local tenantLimit = tonumber(ARGV[1])
local keyLimit = tonumber(ARGV[2])
local ttlSeconds = tonumber(ARGV[3])

local tenantCount = tonumber(redis.call('GET', tenantKey) or '0')
local keyCount = tonumber(redis.call('GET', apiKey) or '0')

if tenantCount >= tenantLimit then
  return { 0, 'tenant', tenantCount, keyCount }
end

if keyCount >= keyLimit then
  return { 0, 'key', tenantCount, keyCount }
end

local newTenantCount = redis.call('INCR', tenantKey)
local newKeyCount = redis.call('INCR', apiKey)

if newTenantCount == 1 then
  redis.call('EXPIRE', tenantKey, ttlSeconds)
end

if newKeyCount == 1 then
  redis.call('EXPIRE', apiKey, ttlSeconds)
end

return { 1, 'ok', newTenantCount, newKeyCount }
`;

export interface RateLimitCheckInput {
  tenantId: string;
  apiKeyId: string;
  tenantLimit: number;
  apiKeyLimit: number;
  nowMs?: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  exceededDimension?: 'tenant' | 'key';
  limit: number;
  remaining: number;
  resetSeconds: number;
  retryAfterSeconds: number;
  headers: Record<string, string>;
}

export interface RateLimiter {
  checkAndConsume(input: RateLimitCheckInput): Promise<RateLimitDecision>;
}

export interface RedisEvalClient {
  eval(script: string, numkeys: number, ...args: Array<string | number>): Promise<unknown>;
}

export class RedisRateLimiter implements RateLimiter {
  constructor(private readonly redis: RedisEvalClient | Redis) {}

  public async checkAndConsume(input: RateLimitCheckInput): Promise<RateLimitDecision> {
    const nowSeconds = Math.floor((input.nowMs ?? Date.now()) / 1000);
    const windowId = Math.floor(nowSeconds / 60);
    const resetEpochSeconds = (windowId + 1) * 60;
    const resetSeconds = Math.max(1, resetEpochSeconds - nowSeconds);
    const ttlSeconds = resetSeconds + 5;

    const tenantKey = `modelrelay:ratelimit:v1:tenant:${input.tenantId}:${String(windowId)}`;
    const apiKeyKey = `modelrelay:ratelimit:v1:key:${input.apiKeyId}:${String(windowId)}`;

    let rawResult: unknown;
    try {
      rawResult = await this.redis.eval(
        RATE_LIMIT_LUA,
        2,
        tenantKey,
        apiKeyKey,
        input.tenantLimit,
        input.apiKeyLimit,
        ttlSeconds,
      );
    } catch {
      throw new RateLimitServiceUnavailableError();
    }

    if (!Array.isArray(rawResult) || rawResult.length < 4) {
      throw new RateLimitServiceUnavailableError();
    }

    const allowed = Number(rawResult[0]) === 1;
    const reason = String(rawResult[1]);
    const tenantCount = Number(rawResult[2]);
    const keyCount = Number(rawResult[3]);

    const tenantRemaining = Math.max(0, input.tenantLimit - tenantCount);
    const keyRemaining = Math.max(0, input.apiKeyLimit - keyCount);
    const smallestRemaining = Math.min(tenantRemaining, keyRemaining);

    const effectiveLimit =
      !allowed && reason === 'tenant'
        ? input.tenantLimit
        : !allowed && reason === 'key'
          ? input.apiKeyLimit
          : Math.min(input.tenantLimit, input.apiKeyLimit);

    const headers: Record<string, string> = {
      'RateLimit-Limit': String(effectiveLimit),
      'RateLimit-Remaining': String(smallestRemaining),
      'RateLimit-Reset': String(resetSeconds),
      ...(allowed ? {} : { 'Retry-After': String(resetSeconds) }),
    };

    return {
      allowed,
      ...(allowed ? {} : { exceededDimension: reason === 'tenant' ? 'tenant' : 'key' }),
      limit: effectiveLimit,
      remaining: smallestRemaining,
      resetSeconds,
      retryAfterSeconds: allowed ? 0 : resetSeconds,
      headers,
    };
  }
}
