# ModelRelay — API Reference (Phase 5)

> **Important Disclosures:**
>
> - **Implemented in Phase 5:** Usage metering (`UsageRecord`), configurable versioned `ModelPricing` catalog, exact `Prisma.Decimal` cost calculation, UTC daily/monthly team budgets, atomic pre-call budget reservation, idempotent settlement/release, and admin usage/budget/pricing endpoints.
> - **Provider Pricing:** Administrators must configure pricing in `ModelPricing` via `POST /v1/admin/pricing`; ModelRelay never fabricates live provider prices.
> - **Budget Variance Note:** Pre-call reservations use a conservative UTF-8 byte-length estimate (`TOKEN_ESTIMATOR_CHARS_PER_TOKEN=4`, `TOKEN_ESTIMATOR_MESSAGE_OVERHEAD=4`) plus `BUDGET_RESERVATION_BUFFER_BPS` (default `1500` bps = 15%). Because actual provider usage can differ from estimates, budgets do not guarantee zero overage; actual reported cost is always recorded faithfully on settlement.
> - **Not Yet Implemented:** Streaming (`stream=true`) and live observability dashboards (Phases 7–8). In future streaming support, failover will never occur once any stream chunk has been emitted to a client.

## Admin Pricing, Budget, and Usage Endpoints

All `/v1/admin/*` endpoints require `x-admin-secret: <ADMIN_SECRET>` (failing closed with `503 ADMIN_NOT_CONFIGURED` if unset or placeholder).

### 1. Model Pricing Catalog

- `GET /v1/admin/pricing` — Lists all pricing versions (active and historical).
- `POST /v1/admin/pricing` — Creates a new active pricing version (deactivating any previous active version for the same `(providerId, modelId)` in a transaction while preserving history).

```bash
curl -X POST http://localhost:3001/v1/admin/pricing \
  -H "Content-Type: application/json" \
  -H "x-admin-secret: $ADMIN_SECRET" \
  -d '{
    "providerId": "openai",
    "modelId": "gpt-6.2-sol",
    "inputPricePerMillion": "2.00",
    "outputPricePerMillion": "8.00",
    "currency": "USD",
    "version": "2026-12-v1"
  }'
```

### 2. Tenant Budgets (Daily & Monthly UTC)

- `GET /v1/admin/tenants/:tenantId/budgets` — Returns configured daily/monthly limits, spent, reserved, remaining, and usage percentage (all currency amounts formatted as 8-decimal strings).
- `PATCH /v1/admin/tenants/:tenantId/budgets` — Sets or disables (`null`) `dailyBudgetUsd` and/or `monthlyBudgetUsd`.

```bash
curl -X PATCH http://localhost:3001/v1/admin/tenants/<tenantId>/budgets \
  -H "Content-Type: application/json" \
  -H "x-admin-secret: $ADMIN_SECRET" \
  -d '{ "dailyBudgetUsd": "10.00", "monthlyBudgetUsd": "100.00" }'
```

### 3. Tenant Usage Queries & Summaries

- `GET /v1/admin/tenants/:tenantId/usage?from=&to=&provider=&model=&status=&page=1&pageSize=20` — Paginated usage ledger (never returns prompts, completions, API keys, or hashes).
- `GET /v1/admin/tenants/:tenantId/usage/summary?period=daily|monthly` — Aggregated request counts, reported vs. estimated tokens, known cost, unknown-cost request count, and provider/model breakdowns.

---

## Cost Calculation & Usage Sources

- **Formula:** `totalCost = ROUND_HALF_UP((inputTokens / 1,000,000 * inputPricePerMillion) + (outputTokens / 1,000,000 * outputPricePerMillion), 8)` using `Prisma.Decimal`.
- **`REPORTED`:** Upstream provider reported actual token counts; cost is calculated and the reservation is `SETTLED`.
- **`ESTIMATED`:** `MockProvider` simulated token counts; recorded as `ESTIMATED` without fabricating billable cost. Budgeted requests move to `RECONCILIATION_REQUIRED`.
- **`UNKNOWN`:** Provider omitted usable token counts; token/cost fields remain `null`.
- **Reservation Expiry:** Due reservations (`expiresAt <= now`, default TTL `1200`s) can be expired via `BudgetReservationService.expireDueReservations()`. Expiring releases held amounts, though it does not prove upstream provider cost was zero.

---

## Gateway Endpoints (`POST /v1/chat/completions`, `GET /v1/models`)

- Client request/response formats remain backward-compatible; internal cost/reservation fields are not exposed in normal chat responses.
- Protected by `Authorization: Bearer` or `x-api-key` + Redis rate limiting (`RateLimit-*` headers).

---

## Error Codes

| HTTP Status | Code                                                      | Cause                                                                       |
| ----------- | --------------------------------------------------------- | --------------------------------------------------------------------------- |
| `400`       | `INVALID_REQUEST`                                         | Validation failure                                                          |
| `400`       | `UNSUPPORTED_FEATURE`                                     | `stream: true` requested                                                    |
| `401`       | `UNAUTHORIZED` / `INVALID_API_KEY`                        | Missing, invalid, revoked, or expired API key                               |
| `401`       | `ADMIN_UNAUTHORIZED`                                      | Missing or invalid `x-admin-secret`                                         |
| `402`       | `BUDGET_EXCEEDED`                                         | Daily or monthly tenant budget limit would be exceeded                      |
| `403`       | `TENANT_SUSPENDED`                                        | Tenant account is suspended                                                 |
| `404`       | `NOT_FOUND` / `MODEL_NOT_FOUND`                           | Unknown route, resource, or model alias                                     |
| `409`       | `CONFLICT`                                                | Duplicate tenant slug or pricing version                                    |
| `429`       | `RATE_LIMIT_EXCEEDED` / `PROVIDER_RATE_LIMITED`           | Rate limit exceeded                                                         |
| `502`       | `PROVIDER_AUTH_ERROR` / `PROVIDER_ERROR`                  | Upstream provider error (never retried or failed over)                      |
| `503`       | `PROVIDER_CIRCUIT_OPEN` / `ALL_PROVIDERS_UNAVAILABLE`     | Provider circuit breaker open or all route candidates unavailable           |
| `503`       | `PROVIDER_OVERLOADED`                                     | Per-process provider concurrency queue saturated or timed out               |
| `503`       | `RESILIENCE_STATE_UNAVAILABLE`                            | Redis circuit-breaker state store unavailable (fail-closed)                 |
| `503`       | `MODEL_PRICING_NOT_CONFIGURED`                            | Budgeted request has no active `ModelPricing` row for an eligible candidate |
| `503`       | `BUDGET_RESERVATION_FAILED`                               | Atomic DB reservation failed (fail-closed)                                  |
| `503`       | `ADMIN_NOT_CONFIGURED` / `RATE_LIMIT_SERVICE_UNAVAILABLE` | Admin secret or Redis unavailable                                           |
| `504`       | `PROVIDER_TIMEOUT` / `GATEWAY_REQUEST_TIMEOUT`            | Upstream provider timeout or overall gateway request deadline exceeded      |

---

## Logical Fallback Routes (`MODEL_ROUTE_POLICIES_JSON`)

Configure ordered fallback policies via `MODEL_ROUTE_POLICIES_JSON` (max 3 candidates per route, no custom URLs or secrets):

```json
[
  {
    "alias": "modelrelay/standard",
    "candidates": [
      { "providerId": "openai", "modelId": "gpt-6.2-sol" },
      { "providerId": "anthropic", "modelId": "claude-sonnet-5-5" }
    ]
  }
]
```

- Retries (`RETRY_MAX_ATTEMPTS_PER_PROVIDER=2`, `RETRY_BASE_DELAY_MS=250`, `RETRY_MAX_DELAY_MS=3000`) and fallback apply only to retryable upstream failures (`429` with `Retry-After` support, `5xx`, network, timeout).
- Under active team budgets, the maximum estimated cost across all eligible route candidates is reserved once before execution, and settlement uses the **actual** selected provider's pricing.
- If a timeout occurs after a provider accepted a request, upstream charges may still occur; unknown usage is never fabricated as `$0`.

## Admin Observability Endpoints (Phase 7)

All observability endpoints require `x-admin-secret`.

- `GET /v1/admin/observability/overview?range=24h|7d|30d` — Returns gateway totals (requests, success/error/fallback rates, p50/p95/avg latency, reported vs estimated tokens, known USD spend, unknown-cost count, provider breakdown, team breakdown).
- `GET /v1/admin/observability/timeseries?range=24h|7d|30d` — Returns UTC hourly (`24h`) or daily (`7d`/`30d`) timeseries buckets.
- `GET /v1/admin/observability/providers?range=24h|7d|30d` — Returns live circuit breaker state (`CLOSED`, `OPEN`, `HALF_OPEN`, or `UNKNOWN` if Redis is unreachable), active/queued concurrency, and aggregated request/error/retry/fallback metrics.
- `GET /v1/admin/observability/requests?range=&tenantId=&provider=&model=&status=&fallbackUsed=&page=1&pageSize=20` — Returns paginated metadata-only request ledger records (never prompts or API keys).
