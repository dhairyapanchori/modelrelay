import type { FastifyPluginAsync } from 'fastify';
import type { LivenessResponse, ReadinessResponse } from '@modelrelay/contracts';
import { SERVICE_NAME } from '@modelrelay/core';
import type { ReadinessDependencies } from '../infra/dependencies.js';

export interface HealthRouteOptions {
  dependencies: Pick<ReadinessDependencies, 'checkPostgres' | 'checkRedis'>;
}

export const healthRoutes: FastifyPluginAsync<HealthRouteOptions> = (fastify, opts) => {
  fastify.get('/health/live', async (_request, reply) => {
    const payload: LivenessResponse = {
      status: 'ok',
      service: SERVICE_NAME,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Number(process.uptime().toFixed(3)),
    };
    return reply.code(200).send(payload);
  });

  fastify.get('/health/ready', async (_request, reply) => {
    const [postgres, redis] = await Promise.all([
      opts.dependencies.checkPostgres(),
      opts.dependencies.checkRedis(),
    ]);

    const isReady = postgres.status === 'up' && redis.status === 'up';
    const payload: ReadinessResponse = {
      status: isReady ? 'ready' : 'degraded',
      service: SERVICE_NAME,
      timestamp: new Date().toISOString(),
      checks: {
        postgres,
        redis,
      },
    };

    return reply.code(isReady ? 200 : 503).send(payload);
  });

  return Promise.resolve();
};
