import { parseEnv } from '@modelrelay/config';
import { afterEach, describe, expect, it } from 'vitest';
import { initTelemetry, type TelemetryRuntime } from './bootstrap.js';
import { TelemetryService } from './telemetry.js';

describe('OpenTelemetry bootstrap and TelemetryService', () => {
  let runtime: TelemetryRuntime | null = null;

  afterEach(async () => {
    if (runtime) {
      await runtime.shutdown();
      runtime = null;
    }
  });

  it('supports disabled mode without starting exporters', async () => {
    const env = parseEnv({
      NODE_ENV: 'test',
      OTEL_TRACES_ENABLED: 'false',
      OTEL_METRICS_ENABLED: 'false',
    });

    runtime = await initTelemetry(env);
    expect(runtime.enabled).toBe(false);
    expect(runtime.metricsEndpoint).toBeNull();
  });

  it('starts once, prevents duplicate registration, and shuts down cleanly', async () => {
    const env = parseEnv({
      NODE_ENV: 'test',
      OTEL_TRACES_ENABLED: 'true',
      OTEL_METRICS_ENABLED: 'false',
    });

    const first = await initTelemetry(env);
    const second = await initTelemetry(env);
    runtime = first;

    expect(first).toBe(second);
    expect(first.enabled).toBe(true);
    expect(first.traceExportEnabled).toBe(false);
  });

  it('records spans and metrics safely without throwing', async () => {
    const telemetry = new TelemetryService('modelrelay-test');

    const output = await telemetry.withSpan(
      'gateway.request',
      { 'modelrelay.request_id': 'req-123' },
      async (span) => {
        span.setAttribute('modelrelay.provider', 'mock');
        return Promise.resolve('ok');
      },
    );

    expect(output).toBe('ok');
    telemetry.recordHttpRequest('POST', '/v1/chat/completions', 200, 0.05);
    telemetry.recordProviderAttempt('mock', 'mock-1', 'success', 0.01);
    telemetry.recordRetry('openai', 'PROVIDER_TIMEOUT');
    telemetry.recordFallback('openai', 'anthropic');
    telemetry.setCircuitState('openai', 'OPEN');
    telemetry.setCircuitState('openai', 'CLOSED');
    telemetry.adjustConcurrencyActive('openai', 1);
    telemetry.adjustConcurrencyActive('openai', -1);
    telemetry.adjustQueueDepth('openai', 1);
    telemetry.adjustQueueDepth('openai', -1);
    telemetry.recordQueueRejection('openai');
    telemetry.recordRateLimitDenial('key');
    telemetry.recordBudgetDenial('budget_exceeded');
    telemetry.recordTokens('openai', 'gpt-6.2-sol', 'input', 'reported', 100);
    telemetry.recordKnownCost('openai', 'gpt-6.2-sol', 0.002);
  });
});
