import os from 'node:os';
import { parseEnv } from '@modelrelay/config';
import { buildApp } from '../app.js';
import { createNoopTelemetry } from '../observability/telemetry.js';
import { InMemoryCircuitBreakerStore } from '../services/circuit-breaker.js';
import { InMemoryAccountingRepository } from '../test-helpers/in-memory-accounting.js';
import { FakeRateLimiter, InMemoryAuthRepository } from '../test-helpers/in-memory-auth.js';

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number((sorted[idx] ?? 0).toFixed(2));
}

async function main() {
  const totalRequests = Number(process.env.BENCH_REQUESTS ?? '200');
  const concurrency = Number(process.env.BENCH_CONCURRENCY ?? '10');
  const warmupRequests = Number(process.env.BENCH_WARMUP ?? '20');

  const authRepo = new InMemoryAuthRepository();
  const accountingRepo = new InMemoryAccountingRepository(authRepo);
  const env = parseEnv({
    NODE_ENV: 'test',
    ADMIN_SECRET: 'benchmark-admin-secret-at-least-32-chars!!',
    DATABASE_URL: 'postgresql://modelrelay:modelrelay@127.0.0.1:5432/modelrelay',
    REDIS_URL: 'redis://127.0.0.1:6379',
    OTEL_TRACES_ENABLED: 'false',
    OTEL_METRICS_ENABLED: 'false',
    DEFAULT_API_KEY_RPM: '100000',
    DEFAULT_TENANT_RPM: '100000',
  });

  const app = await buildApp({
    env,
    dependencies: {
      checkPostgres: () => Promise.resolve({ status: 'up', latencyMs: 1 }),
      checkRedis: () => Promise.resolve({ status: 'up', latencyMs: 1 }),
    },
    authRepository: authRepo,
    pricingRepository: accountingRepo,
    accountingRepository: accountingRepo,
    rateLimiter: new FakeRateLimiter(),
    circuitBreakerStore: new InMemoryCircuitBreakerStore(),
    telemetry: createNoopTelemetry(),
    enableLogging: false,
  });

  const tenantRes = await app.inject({
    method: 'POST',
    url: '/v1/admin/tenants',
    headers: { 'x-admin-secret': env.ADMIN_SECRET },
    payload: { name: 'Bench Team', slug: 'bench-team', requestsPerMinute: 100_000 },
  });
  const tenantId = tenantRes.json<{ id: string }>().id;
  const keyRes = await app.inject({
    method: 'POST',
    url: `/v1/admin/tenants/${tenantId}/api-keys`,
    headers: { 'x-admin-secret': env.ADMIN_SECRET },
    payload: { name: 'Bench Key', requestsPerMinute: 100_000 },
  });
  const apiKey = keyRes.json<{ apiKey: string }>().apiKey;

  const sendOne = async () => {
    const start = performance.now();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { 'x-api-key': apiKey },
      payload: {
        model: 'modelrelay/mock',
        messages: [{ role: 'user', content: 'Synthetic benchmark ping' }],
      },
    });
    return { ok: res.statusCode === 200, latencyMs: performance.now() - start };
  };

  for (let i = 0; i < warmupRequests; i += 1) {
    await sendOne();
  }

  const latencies: number[] = [];
  let succeeded = 0;
  let failed = 0;
  let nextIndex = 0;
  const benchStart = performance.now();

  const workers = Array.from({ length: concurrency }, async () => {
    while (nextIndex < totalRequests) {
      nextIndex += 1;
      const outcome = await sendOne();
      latencies.push(outcome.latencyMs);
      if (outcome.ok) {
        succeeded += 1;
      } else {
        failed += 1;
      }
    }
  });

  await Promise.all(workers);
  const totalTimeSec = (performance.now() - benchStart) / 1000;
  latencies.sort((a, b) => a - b);

  const report = {
    mode: 'synthetic-mock-in-memory',
    nodeVersion: process.version,
    platform: `${os.platform()} ${os.arch()}`,
    cpuCount: os.cpus().length,
    totalRequests,
    concurrency,
    warmupRequests,
    succeeded,
    failed,
    durationSec: Number(totalTimeSec.toFixed(3)),
    throughputRps: Number((totalRequests / totalTimeSec).toFixed(2)),
    p50LatencyMs: percentile(latencies, 50),
    p95LatencyMs: percentile(latencies, 95),
    p99LatencyMs: percentile(latencies, 99),
  };

  console.log(JSON.stringify(report, null, 2));
  await app.close();
}

void main();
