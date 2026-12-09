import { parseEnv } from '@modelrelay/config';
import { livenessResponseSchema, readinessResponseSchema } from '@modelrelay/contracts';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { FakeRateLimiter, InMemoryAuthRepository } from '../test-helpers/in-memory-auth.js';

describe('Health endpoints', () => {
  const env = parseEnv({ NODE_ENV: 'test' });

  it('GET /health/live remains public and returns 200 with valid liveness payload', async () => {
    const app = await buildApp({
      env,
      enableLogging: false,
      authRepository: new InMemoryAuthRepository(),
      rateLimiter: new FakeRateLimiter(),
      dependencies: {
        checkPostgres: () => Promise.resolve({ status: 'up', latencyMs: 1.2 }),
        checkRedis: () => Promise.resolve({ status: 'up', latencyMs: 0.8 }),
      },
    });

    const response = await app.inject({ method: 'GET', url: '/health/live' });
    expect(response.statusCode).toBe(200);

    const parsed = livenessResponseSchema.safeParse(response.json());
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.status).toBe('ok');
      expect(parsed.data.service).toBe('modelrelay-api');
    }

    await app.close();
  });

  it('GET /health/ready remains public and returns 200 when PostgreSQL and Redis are up', async () => {
    const app = await buildApp({
      env,
      enableLogging: false,
      authRepository: new InMemoryAuthRepository(),
      rateLimiter: new FakeRateLimiter(),
      dependencies: {
        checkPostgres: () => Promise.resolve({ status: 'up', latencyMs: 2.5 }),
        checkRedis: () => Promise.resolve({ status: 'up', latencyMs: 1.1 }),
      },
    });

    const response = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(response.statusCode).toBe(200);

    const parsed = readinessResponseSchema.safeParse(response.json());
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.status).toBe('ready');
      expect(parsed.data.checks.postgres.status).toBe('up');
      expect(parsed.data.checks.redis.status).toBe('up');
    }

    await app.close();
  });

  it('GET /health/ready returns 503 degraded when PostgreSQL or Redis is down', async () => {
    const app = await buildApp({
      env,
      enableLogging: false,
      authRepository: new InMemoryAuthRepository(),
      rateLimiter: new FakeRateLimiter(),
      dependencies: {
        checkPostgres: () => Promise.resolve({ status: 'up', latencyMs: 2.1 }),
        checkRedis: () =>
          Promise.resolve({
            status: 'down',
            latencyMs: 5.0,
            error: 'ECONNREFUSED',
          }),
      },
    });

    const response = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(response.statusCode).toBe(503);

    const parsed = readinessResponseSchema.safeParse(response.json());
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.status).toBe('degraded');
      expect(parsed.data.checks.postgres.status).toBe('up');
      expect(parsed.data.checks.redis.status).toBe('down');
      expect(parsed.data.checks.redis.error).toBe('ECONNREFUSED');
    }

    await app.close();
  });

  it('returns structured 404 error envelope for unknown routes', async () => {
    const app = await buildApp({
      env,
      enableLogging: false,
      authRepository: new InMemoryAuthRepository(),
      rateLimiter: new FakeRateLimiter(),
      dependencies: {
        checkPostgres: () => Promise.resolve({ status: 'up', latencyMs: 1 }),
        checkRedis: () => Promise.resolve({ status: 'up', latencyMs: 1 }),
      },
    });

    const response = await app.inject({ method: 'GET', url: '/nonexistent' });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({
      error: {
        code: 'NOT_FOUND',
      },
    });

    await app.close();
  });
});
