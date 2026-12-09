import { PrismaClient } from '@prisma/client';
import type { DependencyCheck } from '@modelrelay/contracts';
import { Redis } from 'ioredis';

export interface ReadinessDependencies {
  prisma: PrismaClient;
  redis: Redis;
  checkPostgres: () => Promise<DependencyCheck>;
  checkRedis: () => Promise<DependencyCheck>;
  close: () => Promise<void>;
}

async function measureCheck(fn: () => Promise<void>): Promise<DependencyCheck> {
  const start = performance.now();
  try {
    await fn();
    return {
      status: 'up',
      latencyMs: Number((performance.now() - start).toFixed(2)),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return {
      status: 'down',
      latencyMs: Number((performance.now() - start).toFixed(2)),
      error: message,
    };
  }
}

export function createReadinessDependencies(
  databaseUrl: string,
  redisUrl: string,
): ReadinessDependencies {
  const prisma = new PrismaClient({
    datasources: { db: { url: databaseUrl } },
  });

  const redis = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 2000,
    enableOfflineQueue: false,
  });

  return {
    prisma,
    redis,
    checkPostgres: () =>
      measureCheck(async () => {
        await prisma.$queryRaw`SELECT 1`;
      }),
    checkRedis: () =>
      measureCheck(async () => {
        if (redis.status === 'wait') {
          await redis.connect();
        }
        await redis.ping();
      }),
    close: async () => {
      await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
    },
  };
}
