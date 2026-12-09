import {
  context,
  metrics,
  SpanStatusCode,
  trace,
  type Attributes,
  type Counter,
  type Histogram,
  type Span,
  type Tracer,
  type UpDownCounter,
} from '@opentelemetry/api';

const HTTP_DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60];
const PROVIDER_DURATION_BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30, 60];

export interface ActiveTraceContext {
  readonly traceId: string;
  readonly spanId: string;
}

export class TelemetryService {
  private readonly tracer: Tracer;
  private readonly httpRequestsTotal: Counter;
  private readonly httpRequestDurationSeconds: Histogram;
  private readonly providerAttemptsTotal: Counter;
  private readonly providerRequestDurationSeconds: Histogram;
  private readonly providerRetriesTotal: Counter;
  private readonly providerFallbacksTotal: Counter;
  private readonly circuitBreakerState: UpDownCounter;
  private readonly providerConcurrencyActive: UpDownCounter;
  private readonly providerQueueDepth: UpDownCounter;
  private readonly providerQueueRejectionsTotal: Counter;
  private readonly rateLimitDenialsTotal: Counter;
  private readonly budgetDenialsTotal: Counter;
  private readonly tokensTotal: Counter;
  private readonly knownCostUsdTotal: Counter;

  private readonly lastCircuitNumeric = new Map<string, number>();

  constructor(private readonly serviceName = 'modelrelay-api') {
    this.tracer = trace.getTracer(serviceName);
    const meter = metrics.getMeter(serviceName);

    this.httpRequestsTotal = meter.createCounter('modelrelay_http_requests_total', {
      description: 'Total inbound HTTP requests handled by ModelRelay',
    });
    this.httpRequestDurationSeconds = meter.createHistogram(
      'modelrelay_http_request_duration_seconds',
      {
        description: 'Inbound HTTP request latency in seconds',
        unit: 's',
        advice: { explicitBucketBoundaries: HTTP_DURATION_BUCKETS },
      },
    );
    this.providerAttemptsTotal = meter.createCounter('modelrelay_provider_attempts_total', {
      description: 'Total upstream provider execution attempts',
    });
    this.providerRequestDurationSeconds = meter.createHistogram(
      'modelrelay_provider_request_duration_seconds',
      {
        description: 'Upstream provider attempt latency in seconds',
        unit: 's',
        advice: { explicitBucketBoundaries: PROVIDER_DURATION_BUCKETS },
      },
    );
    this.providerRetriesTotal = meter.createCounter('modelrelay_provider_retries_total', {
      description: 'Total provider retry attempts scheduled',
    });
    this.providerFallbacksTotal = meter.createCounter('modelrelay_provider_fallbacks_total', {
      description: 'Total provider fallback transitions',
    });
    this.circuitBreakerState = meter.createUpDownCounter('modelrelay_circuit_breaker_state', {
      description: 'Provider circuit breaker state (0=CLOSED, 1=OPEN, 2=HALF_OPEN)',
    });
    this.providerConcurrencyActive = meter.createUpDownCounter(
      'modelrelay_provider_concurrency_active',
      {
        description: 'Active concurrent upstream calls per provider',
      },
    );
    this.providerQueueDepth = meter.createUpDownCounter('modelrelay_provider_queue_depth', {
      description: 'Current queued requests per provider',
    });
    this.providerQueueRejectionsTotal = meter.createCounter(
      'modelrelay_provider_queue_rejections_total',
      {
        description: 'Total provider concurrency queue rejections',
      },
    );
    this.rateLimitDenialsTotal = meter.createCounter('modelrelay_rate_limit_denials_total', {
      description: 'Total gateway rate-limit denials',
    });
    this.budgetDenialsTotal = meter.createCounter('modelrelay_budget_denials_total', {
      description: 'Total gateway budget reservation denials',
    });
    this.tokensTotal = meter.createCounter('modelrelay_tokens_total', {
      description: 'Total LLM tokens processed by provider, model, direction, and source',
    });
    this.knownCostUsdTotal = meter.createCounter('modelrelay_known_cost_usd_total', {
      description: 'Operational telemetry of known USD cost (ledger remains financial source)',
      unit: 'USD',
    });
  }

  public getActiveTraceContext(): ActiveTraceContext | null {
    const activeSpan = trace.getSpan(context.active());
    if (!activeSpan) {
      return null;
    }
    const spanContext = activeSpan.spanContext();
    if (!spanContext.traceId || /^0+$/.test(spanContext.traceId)) {
      return null;
    }
    return {
      traceId: spanContext.traceId,
      spanId: spanContext.spanId,
    };
  }

  public async withSpan<T>(
    name: string,
    attributes: Attributes,
    fn: (span: Span) => Promise<T>,
  ): Promise<T> {
    return this.tracer.startActiveSpan(name, { attributes }, async (span) => {
      try {
        const result = await fn(span);
        span.setStatus({ code: SpanStatusCode.OK });
        return result;
      } catch (error) {
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: error instanceof Error ? error.name : 'Error',
        });
        throw error;
      } finally {
        span.end();
      }
    });
  }

  public withSpanSync<T>(name: string, attributes: Attributes, fn: (span: Span) => T): T {
    return this.tracer.startActiveSpan(name, { attributes }, (span) => {
      try {
        const result = fn(span);
        span.setStatus({ code: SpanStatusCode.OK });
        return result;
      } catch (error) {
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: error instanceof Error ? error.name : 'Error',
        });
        throw error;
      } finally {
        span.end();
      }
    });
  }

  public recordHttpRequest(
    method: string,
    route: string,
    statusCode: number,
    durationSec: number,
  ): void {
    try {
      const attrs = {
        method,
        route,
        status_code: String(statusCode),
        status_class: `${String(Math.floor(statusCode / 100))}xx`,
      };
      this.httpRequestsTotal.add(1, attrs);
      this.httpRequestDurationSeconds.record(durationSec, attrs);
    } catch {
      // Telemetry failures must never impact request execution
    }
  }

  public recordProviderAttempt(
    provider: string,
    model: string,
    outcome: 'success' | 'error' | 'timeout',
    durationSec: number,
  ): void {
    try {
      const attrs = { provider, model, outcome };
      this.providerAttemptsTotal.add(1, attrs);
      this.providerRequestDurationSeconds.record(durationSec, attrs);
    } catch {
      // ignore telemetry error
    }
  }

  public recordRetry(provider: string, reason: string): void {
    try {
      this.providerRetriesTotal.add(1, { provider, reason });
    } catch {
      // ignore
    }
  }

  public recordFallback(primaryProvider: string, selectedProvider: string): void {
    try {
      this.providerFallbacksTotal.add(1, {
        primary_provider: primaryProvider,
        selected_provider: selectedProvider,
      });
    } catch {
      // ignore
    }
  }

  public setCircuitState(provider: string, state: 'CLOSED' | 'OPEN' | 'HALF_OPEN'): void {
    try {
      const numeric = state === 'CLOSED' ? 0 : state === 'OPEN' ? 1 : 2;
      const previous = this.lastCircuitNumeric.get(provider) ?? 0;
      const delta = numeric - previous;
      if (delta !== 0) {
        this.circuitBreakerState.add(delta, { provider });
        this.lastCircuitNumeric.set(provider, numeric);
      }
    } catch {
      // ignore
    }
  }

  public adjustConcurrencyActive(provider: string, delta: number): void {
    try {
      this.providerConcurrencyActive.add(delta, { provider });
    } catch {
      // ignore
    }
  }

  public adjustQueueDepth(provider: string, delta: number): void {
    try {
      this.providerQueueDepth.add(delta, { provider });
    } catch {
      // ignore
    }
  }

  public recordQueueRejection(provider: string): void {
    try {
      this.providerQueueRejectionsTotal.add(1, { provider });
    } catch {
      // ignore
    }
  }

  public recordRateLimitDenial(dimension: 'tenant' | 'key'): void {
    try {
      this.rateLimitDenialsTotal.add(1, { dimension });
    } catch {
      // ignore
    }
  }

  public recordBudgetDenial(reason: 'budget_exceeded' | 'pricing_missing'): void {
    try {
      this.budgetDenialsTotal.add(1, { reason });
    } catch {
      // ignore
    }
  }

  public recordTokens(
    provider: string,
    model: string,
    direction: 'input' | 'output',
    usageSource: 'reported' | 'estimated' | 'unknown',
    count: number,
  ): void {
    try {
      if (count > 0) {
        this.tokensTotal.add(count, {
          provider,
          model,
          direction,
          usage_source: usageSource,
        });
      }
    } catch {
      // ignore
    }
  }

  public recordKnownCost(provider: string, model: string, amountUsd: number): void {
    try {
      if (amountUsd > 0 && Number.isFinite(amountUsd)) {
        this.knownCostUsdTotal.add(amountUsd, { provider, model });
      }
    } catch {
      // ignore
    }
  }

  public getServiceName(): string {
    return this.serviceName;
  }
}

export function createNoopTelemetry(serviceName = 'modelrelay-api'): TelemetryService {
  return new TelemetryService(serviceName);
}
