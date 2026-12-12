# ModelRelay — Architecture

## Overall Architecture

ModelRelay is structured as a `pnpm` monorepo separating deployable applications (`apps/api`, `apps/web`) from shared domain and infrastructure packages (`packages/config`, `packages/contracts`, `packages/core`, `packages/providers`).

```mermaid
flowchart LR
  Client[Client Applications] -->|Future Data Plane| API[Fastify API Gateway]
  Operator[Platform Operator] -->|HTTP / JSON| Web[React + Vite Control Plane]
  Web -->|REST / Health Probes| API

  subgraph API_Internals[apps/api]
    Health[Health Routes: /health/live, /health/ready]
    Control[Control Plane - Planned]
    Data[Data Plane - Planned]
  end

  API --> API_Internals
  Data -->|Interface Boundary| Providers[packages/providers]
  Providers -.->|Phase 2+| OpenAI[OpenAI]
  Providers -.->|Phase 2+| Anthropic[Anthropic]
  Providers -.->|Phase 2+| Gemini[Google Gemini]

  subgraph State_Plane[State Plane]
    PG[(PostgreSQL / Prisma)]
    Redis[(Redis)]
  end

  API --> PG
  API --> Redis
```

## Planes of Responsibility

### 1. Control Plane (Planned + Phase 1 Shell)

- **Web (`apps/web`):** React + TypeScript + Vite operator dashboard. In Phase 1, it renders the navigation shell, polls `/health/live` and `/health/ready`, and displays clearly marked placeholders for providers and usage metrics.
- **API Control Routes (Phase 2+):** Will manage tenants, API keys, provider configurations, and routing policies.

### 2. Data Plane (Planned — Phase 2+)

- Will handle inbound inference requests, tenant authentication, Redis-backed rate limiting, policy evaluation, bounded retries, circuit breaking, and streaming/non-streaming responses.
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
