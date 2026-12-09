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

### 1. Control Plane (Planned + Phase 1 Shell)

- **Web (`apps/web`):** React + TypeScript + Vite operator dashboard. In Phase 1–2, it renders the navigation shell, polls `/health/live` and `/health/ready`, and displays clearly marked placeholders for providers and usage metrics.
- **API Control Routes (Phase 4+):** Will manage tenants, API keys, provider configurations, and routing policies.

### 2. Data Plane (Phase 3 Provider Integrations)

- `POST /v1/chat/completions` and `GET /v1/models` implement the standardized OpenAI-compatible gateway contract:
  `Fastify route -> Zod validation -> GatewayService -> ModelResolver -> ProviderRegistry -> ProviderAdapter -> Response normalization`.
- `OpenAIProvider` uses the official `openai` SDK (`client.responses.create`) and `AnthropicProvider` uses `@anthropic-ai/sdk` (`client.messages.create`), both configured with `maxRetries: 0` and `PROVIDER_TIMEOUT_MS` (default `30000`ms).
- `MockProvider` remains registered at `modelrelay/mock` for zero-cost local testing.
- Every request receives a unique `x-request-id` header, and `LOG_REDACT_PATHS` redacts sensitive headers and `req.body.messages`.
- Streaming (`stream=true`), authentication, rate limiting, retries, failover, and circuit breakers are deferred to Phase 4+.
- Kept isolated from `/health/*` routes so liveness and readiness probes remain fast and unauthenticated.

### 3. State Plane

- **PostgreSQL (via Prisma):** Durable system of record for tenants, API keys (hashed), routing policies, and usage/audit records. In Phase 1, Prisma is initialized and verified via `SELECT 1` in `/health/ready`.
- **Redis (`ioredis`):** Low-latency shared state for rate-limit counters, circuit breaker state, and short-lived caches. In Phase 1, verified via `PING` in `/health/ready`.

### 4. Provider Abstraction Boundary (`packages/providers`)

- Defines vendor-neutral TypeScript interfaces (`ProviderAdapter`, `ProviderDescriptor`, `ProviderCapability`).
- Prevents vendor-specific request/response formats or SDK types from leaking into `apps/api` or `apps/web`.
- Concrete provider implementations are deferred to Phase 2+.

### 5. Frontend / Backend Communication

- `apps/web` communicates with `apps/api` over HTTP/JSON using shared schemas and types from `@modelrelay/contracts`.
- CORS is configured on Fastify via `CORS_ORIGIN` in `@modelrelay/config`.

### 6. Infrastructure

- **Docker Compose (`docker-compose.yml`):** Orchestrates `postgres`, `redis`, `api`, and `web` on a dedicated bridge network (`modelrelay-net`) with health checks and named volumes (`postgres_data`, `redis_data`).
- **CI (`.github/workflows/ci.yml`):** Runs `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, and `pnpm test` on every push and pull request.
