import type { EnvConfig } from '@modelrelay/config';
import { PrometheusExporter } from '@opentelemetry/exporter-prometheus';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import type { MetricReader } from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';

export interface TelemetryRuntime {
  readonly enabled: boolean;
  readonly tracesEnabled: boolean;
  readonly traceExportEnabled: boolean;
  readonly metricsEnabled: boolean;
  readonly metricsEndpoint: string | null;
  shutdown: () => Promise<void>;
}

let activeRuntime: TelemetryRuntime | null = null;

function parseResourceAttributes(raw: string | undefined): Record<string, string> {
  const attrs: Record<string, string> = {};
  if (!raw) {
    return attrs;
  }
  for (const pair of raw.split(',')) {
    const eqIndex = pair.indexOf('=');
    if (eqIndex > 0) {
      const k = pair.slice(0, eqIndex).trim();
      const v = pair.slice(eqIndex + 1).trim();
      if (k.length > 0 && v.length > 0) {
        attrs[k] = v;
      }
    }
  }
  return attrs;
}

export function initTelemetry(env: EnvConfig): Promise<TelemetryRuntime> {
  if (activeRuntime) {
    return Promise.resolve(activeRuntime);
  }

  if (!env.OTEL_TRACES_ENABLED && !env.OTEL_METRICS_ENABLED) {
    const noop: TelemetryRuntime = {
      enabled: false,
      tracesEnabled: false,
      traceExportEnabled: false,
      metricsEnabled: false,
      metricsEndpoint: null,
      shutdown: () => {
        activeRuntime = null;
        return Promise.resolve();
      },
    };
    activeRuntime = noop;
    return Promise.resolve(noop);
  }

  const extraAttrs = parseResourceAttributes(env.OTEL_RESOURCE_ATTRIBUTES);
  const resource = resourceFromAttributes({
    [ATTR_SERVICE_NAME]: env.OTEL_SERVICE_NAME,
    ...extraAttrs,
  });

  let prometheusExporter: PrometheusExporter | undefined;
  const metricReaders: MetricReader[] = [];
  if (env.OTEL_METRICS_ENABLED) {
    prometheusExporter = new PrometheusExporter({
      host: env.OTEL_METRICS_HOST,
      port: env.OTEL_METRICS_PORT,
      preventServerStart: false,
    });
    metricReaders.push(prometheusExporter as unknown as MetricReader);
  }

  const traceExporter =
    env.OTEL_TRACES_ENABLED && env.OTEL_EXPORTER_OTLP_ENDPOINT
      ? new OTLPTraceExporter({ url: env.OTEL_EXPORTER_OTLP_ENDPOINT })
      : undefined;

  if (env.OTEL_TRACES_ENABLED && !process.env.OTEL_TRACES_SAMPLER) {
    process.env.OTEL_TRACES_SAMPLER = 'parentbased_traceidratio';
    process.env.OTEL_TRACES_SAMPLER_ARG = String(env.OTEL_TRACE_SAMPLING_RATIO);
  }

  const sdk = new NodeSDK({
    resource,
    ...(traceExporter ? { traceExporter } : {}),
    ...(metricReaders.length > 0 ? { metricReaders } : {}),
  });

  sdk.start();

  const runtime: TelemetryRuntime = {
    enabled: true,
    tracesEnabled: env.OTEL_TRACES_ENABLED,
    traceExportEnabled: Boolean(traceExporter),
    metricsEnabled: env.OTEL_METRICS_ENABLED,
    metricsEndpoint: env.OTEL_METRICS_ENABLED
      ? `http://${env.OTEL_METRICS_HOST}:${String(env.OTEL_METRICS_PORT)}/metrics`
      : null,
    shutdown: async () => {
      await sdk.shutdown();
      activeRuntime = null;
    },
  };

  activeRuntime = runtime;
  return Promise.resolve(runtime);
}
