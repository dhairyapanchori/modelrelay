# ModelRelay — Architecture

## Overall Architecture

ModelRelay is structured as a `pnpm` monorepo separating deployable applications (`apps/api`, `apps/web`) from shared domain and infrastructure packages (`packages/config`, `packages/contracts`, `packages/core`, `packages/providers`).

```mermaid
flowchart LR
  Client[Client Applications] -->|POST /v1/chat/completions, GET /v1/models| API[Fastify API Gateway]
  Operator[Platform Operator] -->|HTTP / JSON| Web[React + Vite Control Plane]
  Web -->|Health Probes| API

  subgraph API_Internals[apps/api]
    Health[Health Routes: /health/live, /health/ready]
    Gateway[v1 Gateway Routes -> Zod Validation -> GatewayService]
    Control[Control Plane - Planned]
  end

  API --> API_Internals
  Gateway -->|ModelResolver + ProviderRegistry| Providers[packages/providers]
  Providers --> Mock[MockProvider - Always Registered]
  Providers --> OpenAI[OpenAIProvider - Responses API]
  Providers --> Anthropic[AnthropicProvider - Messages API]

  subgraph State_Plane[State Plane]
    PG[(PostgreSQL / Prisma)]
    Redis[(Redis)]
  end

  Health --> PG
  Health --> Redis
```

## Planes of Responsibility

### 1. Control Plane (Admin API + Phase 1 Web Shell)

- **Web (`apps/web`):** React + TypeScript + Vite operator dashboard. Polls `/health/live` and `/health/ready`, and displays placeholders for future telemetry/billing views.
- **Admin API (`/v1/admin/*`):** Protected by constant-time `x-admin-secret` authentication (failing closed if `ADMIN_SECRET` is unset or still the dev placeholder). Manages `Tenant` creation/suspension/limits and `ApiKey` issuance/revocation in PostgreSQL via Prisma.

### 2. Data Plane (Phase 6 Resilient, Metered & Budgeted Gateway)

- `POST /v1/chat/completions` enforces:
  `API Key Auth -> Tenant ACTIVE Check -> Redis Rate Limiter -> Zod Validation -> Route Resolution -> Multi-Candidate Pricing Check -> Single Atomic DB Budget Reservation (Max Candidate Cost) -> ResilientProviderExecutor (Redis Circuit Breaker + Per-Process Concurrency Limiter + Bounded Retry/Backoff + Ordered Fallback under Global Deadline) -> Exact Decimal Cost Calculation (Selected Provider Pricing) -> Idempotent Settlement/Release + UsageRecord -> Response`.
- Pre-call reservations fail closed (`503 MODEL_PRICING_NOT_CONFIGURED` or `402 BUDGET_EXCEEDED`) before invoking any upstream provider.
- Graceful shutdown (`PROVIDER_SHUTDOWN_GRACE_MS`) stops accepting new provider work, rejects queued waiters, lets active calls finish within grace, and aborts remaining `AbortSignal`s before closing Fastify, Prisma, and Redis.
- Streaming (`stream=true`) and observability dashboards are deferred to Phases 7–8.

### 3. State Plane

- **PostgreSQL (via Prisma):** Durable system of record for `Tenant` (including `dailyBudgetUsd` / `monthlyBudgetUsd`), `ApiKey`, `ModelPricing` (versioned, partial unique index for one active row per `(providerId, modelId)`), `BudgetPeriod`, `BudgetReservation`, and `UsageRecord`.
- **Redis (`ioredis`):** Atomic Lua-script fixed-window rate-limit counters (`modelrelay:ratelimit:v1:*`) and provider-scoped circuit breaker state (`modelrelay:circuit:v1:<providerId>`). Both fail closed (`503`) when Redis is unavailable. Concurrency limits (`PROVIDER_MAX_CONCURRENCY`) are per-API-process, not global multi-region limits.

### 4. Provider Abstraction Boundary (`packages/providers`)

- Defines vendor-neutral TypeScript interfaces (`ProviderAdapter`, `ProviderDescriptor`, `ProviderCapability`).
- Prevents vendor-specific request/response formats or SDK types from leaking into `apps/api` or `apps/web`.
- Concrete provider implementations are deferred to Phase 2+.

### 5. Frontend / Backend Communication

- `apps/web` communicates with `apps/api` over HTTP/JSON using shared schemas and types from `@modelrelay/contracts`.
- CORS is configured on Fastify via `CORS_ORIGIN` in `@modelrelay/config`.

### 6. Infrastructure

- **Docker Compose (`docker-compose.yml`):** Orchestrates `postgres`, `redis`, `api`, and `web` on a dedicated bridge network (`modelrelay-net`) with health checks and named volumes (`postgres_data`, `redis_data`).
- **CI (`.github/workflows/ci.yml`):** Runs `pnpm format:check`, `pnpm build`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm eval` on every push and pull request.
- **Observability Plane (Phase 7):** OpenTelemetry NodeSDK initializes before Fastify/Prisma/Redis, exporting traces (OTLP HTTP when `OTEL_EXPORTER_OTLP_ENDPOINT` is configured) and Prometheus metrics on `127.0.0.1:9464/metrics`. The React Admin Dashboard (`apps/web`) queries authenticated `/v1/admin/observability/*` SQL aggregations and never connects directly to PostgreSQL or Redis.
