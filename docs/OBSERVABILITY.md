# ModelRelay Observability, Evaluation, and Admin Dashboard

## 1. OpenTelemetry Integration

ModelRelay initializes OpenTelemetry (`apps/api/src/observability/bootstrap.ts`) in `apps/api/src/main.ts` before Fastify, Prisma, Redis, or provider modules are initialized.

- **Traces:** Nested spans cover `gateway.request`, `budget.reserve`, `provider.attempt`, and `usage.settle` with W3C trace context propagation.
- **OTLP Export:** Configured via `OTEL_TRACES_ENABLED` (`true` by default) and `OTEL_EXPORTER_OTLP_ENDPOINT`. If no OTLP endpoint is configured, external trace export is disabled and no phantom requests are sent.
- **Sampling & Resource Attributes:** Controlled via `OTEL_SERVICE_NAME`, `OTEL_TRACE_SAMPLING_RATIO`, and `OTEL_RESOURCE_ATTRIBUTES`.
- **Log Correlation:** Pino request logs include `requestId`, `traceId`, and `spanId` when an active span exists, while preserving strict redaction of `Authorization`, `x-api-key`, `x-admin-secret`, prompts, and completions.

## 2. Prometheus Metrics

When `OTEL_METRICS_ENABLED=true`, ModelRelay exposes Prometheus metrics on `OTEL_METRICS_HOST:OTEL_METRICS_PORT` (default `127.0.0.1:9464/metrics`, bound to localhost by default so metrics are not exposed publicly).

### Exported Metrics & Low-Cardinality Labels

| Metric                                         | Type          | Labels                                           | Notes                                                                      |
| ---------------------------------------------- | ------------- | ------------------------------------------------ | -------------------------------------------------------------------------- |
| `modelrelay_http_requests_total`               | Counter       | `method`, `route`, `status_code`                 | Logical HTTP requests                                                      |
| `modelrelay_http_request_duration_seconds`     | Histogram     | `method`, `route`, `status_code`                 | HTTP latency                                                               |
| `modelrelay_provider_attempts_total`           | Counter       | `provider`, `model`, `outcome`                   | Upstream provider attempts (distinguished from logical requests)           |
| `modelrelay_provider_request_duration_seconds` | Histogram     | `provider`, `model`, `outcome`                   | Upstream attempt latency                                                   |
| `modelrelay_provider_retries_total`            | Counter       | `provider`, `reason`                             | Retry count                                                                |
| `modelrelay_provider_fallbacks_total`          | Counter       | `primary_provider`, `selected_provider`          | Fallback activations                                                       |
| `modelrelay_circuit_breaker_state`             | Gauge         | `provider`                                       | `0=CLOSED`, `1=OPEN`, `2=HALF_OPEN`                                        |
| `modelrelay_provider_concurrency_active`       | UpDownCounter | `provider`                                       | Active provider calls                                                      |
| `modelrelay_provider_queue_depth`              | UpDownCounter | `provider`                                       | Queued provider calls                                                      |
| `modelrelay_provider_queue_rejections_total`   | Counter       | `provider`                                       | Saturated queue rejections                                                 |
| `modelrelay_rate_limit_denials_total`          | Counter       | `dimension`                                      | `api_key` or `tenant`                                                      |
| `modelrelay_budget_denials_total`              | Counter       | `reason`                                         | Budget preflight denials                                                   |
| `modelrelay_tokens_total`                      | Counter       | `provider`, `model`, `direction`, `usage_source` | Keeps `reported` and `estimated` separate                                  |
| `modelrelay_known_cost_usd_total`              | Counter       | `provider`, `model`                              | Telemetry only; PostgreSQL `Decimal` ledger is the billing source of truth |

High-cardinality identifiers (`tenantId`, `apiKeyId`, `requestId`) are intentionally excluded from Prometheus metric labels.

### Example PromQL Queries

```promql
# Request rate by route
sum(rate(modelrelay_http_requests_total[5m])) by (route, status_code)

# P95 HTTP latency
histogram_quantile(0.95, sum(rate(modelrelay_http_request_duration_seconds_bucket[5m])) by (le))

# Provider fallback rate
sum(rate(modelrelay_provider_fallbacks_total[5m])) by (primary_provider, selected_provider)
```

## 3. Optional Local Observability Stack

Start Prometheus and Jaeger alongside ModelRelay using the optional `observability` Docker Compose profile:

```bash
docker compose --profile observability up -d --build
```

- Prometheus UI: `http://127.0.0.1:9090` (scrapes `api:9464/metrics`)
- Jaeger UI: `http://127.0.0.1:16686` (set `OTEL_EXPORTER_OTLP_ENDPOINT=http://jaeger:4318/v1/traces` in `.env` when using Jaeger)

## 4. Admin Dashboard Security

- The React dashboard (`apps/web`) communicates only with authenticated Fastify admin APIs (`/v1/admin/observability/*`, `/v1/admin/tenants`, `/v1/admin/pricing`). It never connects directly to PostgreSQL or Redis.
- `ADMIN_SECRET` is stored strictly in in-memory React state for the active tab session and is never written to `localStorage`, `sessionStorage`, URLs, or `VITE_*` build variables.

## 5. Evaluation Suite & Synthetic Mock Benchmark

- **Deterministic Evaluation (`pnpm eval`):** Runs 40 deterministic scenarios covering contracts, provider normalization, auth/tenancy/rate limits, Decimal cost accounting & budgets, resilience/circuit-breakers/fallback, and observability reconciliation. Writes JSON and Markdown reports to `artifacts/evaluation/`.
- **Synthetic Benchmark (`pnpm benchmark:mock`):** Measures in-process Fastify + `MockProvider` gateway throughput and p50/p95/p99 latency without making external LLM network calls. Results depend on host hardware and are explicitly labeled synthetic.
