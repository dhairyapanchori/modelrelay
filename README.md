# ModelRelay

**Multi-Provider LLM Gateway & Reliability Platform** (Release Candidate `0.1.0` — Phases 1–8)

ModelRelay gives engineering teams a single OpenAI-compatible HTTP gateway (`POST /v1/chat/completions`, `GET /v1/models`) in front of multiple LLM providers (`openai`, `anthropic`, `mock`). Instead of scattering provider SDKs, retry loops, API keys, and cost tracking across services, ModelRelay centralizes tenant isolation, Redis rate limiting, Decimal-exact budget enforcement, circuit breakers, ordered fallback, OpenTelemetry observability, and an admin operations console.

---

## Architecture

```mermaid
flowchart LR
  Client[Client App] -->|HTTPS| Proxy[Caddy Reverse Proxy]
  Dashboard[React Admin Console] -->|HTTPS Cookie + CSRF| Proxy
  Proxy -->|/v1/* & /health/*| API[Fastify Gateway API]
  Proxy -->|/*| Web[Nginx Static Web]
  API --> Auth[API Key / Admin Session Auth]
  Auth --> RL[Redis Rate Limiter]
  RL --> Budget[PostgreSQL Atomic Budget Reservation]
  Budget --> Exec[ResilientProviderExecutor]
  Exec --> CB[Redis Circuit Breakers & Concurrency Caps]
  CB -->|Primary / Fallback| Providers[OpenAI / Anthropic / Mock Adapters]
  API --> Ledger[(PostgreSQL Usage & Audit Ledger)]
  API --> OTel[OpenTelemetry Traces & Prometheus /metrics]
```

### Request Lifecycle

```mermaid
sequenceDiagram
  participant C as Client
  participant A as Fastify API
  participant R as Redis
  participant P as PostgreSQL
  participant L as LLM Provider

  C->>A: POST /v1/chat/completions (x-api-key)
  A->>P: Verify SHA-256 API key & tenant status
  A->>R: Check per-key & per-tenant RPM limits
  A->>P: Reserve estimated cost (Decimal atomic tx)
  A->>R: Check primary circuit breaker
  A->>L: Execute provider call (bounded retries + AbortSignal)
  L-->>A: Completion + reported token usage
  A->>P: Settle reservation & record UsageRecord
  A-->>C: Normalized OpenAI-compatible JSON + x-request-id
```

### Production Deployment Topology

```mermaid
flowchart TB
  Internet((Internet 80/443)) --> Caddy[Caddy TLS Proxy]
  subgraph Frontend Network
    Caddy --> Web[Nginx Unprivileged :8080]
    Caddy --> API[Fastify API :3001 non-root]
  end
  subgraph Internal Backend Network
    API --> PG[(PostgreSQL 16)]
    API --> Redis[(Redis 7 AOF)]
  end
```

---

## Phase 1–8 Implementation Roadmap

| Phase | Capability                                                                                                                                       | Status   |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| 1     | pnpm monorepo, Fastify health probes, React shell, Docker & CI                                                                                   | Complete |
| 2     | Core gateway (`/v1/chat/completions`, `/v1/models`), `ProviderRegistry`, `ModelResolver`, `MockProvider`                                         | Complete |
| 3     | Official `OpenAIProvider` (Responses API) & `AnthropicProvider` (Messages API)                                                                   | Complete |
| 4     | PostgreSQL `Tenant` & `ApiKey` lifecycle, `timingSafeEqual` auth, Redis rate limiting                                                            | Complete |
| 5     | Configurable `ModelPricing`, Decimal cost calculator, atomic pre-call budget reservations                                                        | Complete |
| 6     | Redis circuit breakers, bounded backoff + `Retry-After`, concurrency caps, ordered fallback                                                      | Complete |
| 7     | OpenTelemetry tracing, Prometheus metrics, admin observability APIs, React dashboard, `pnpm eval`                                                | Complete |
| 8     | Server-managed Redis admin sessions + CSRF, Helmet headers, `AdminAuditLog`, hardened Docker/Caddy prod stack, backup scripts, CI security scans | Complete |

---

## Core Capabilities

- **Provider Abstraction & Failover:** `ModelResolver` maps public aliases (`modelrelay/mock`, `openai/<model>`, `anthropic/<model>`, or logical chains via `MODEL_ROUTE_POLICIES_JSON`) to ordered candidates. `ResilientProviderExecutor` enforces single-request deadlines, `AbortSignal` cancellation, bounded exponential backoff with jitter, `Retry-After` handling, Redis-backed circuit breakers, and ordered fallback without double-settling budgets.
- **Tenancy, Auth & Rate Limiting:** Client keys (`mr_live_<prefix>.<secret>`) use 256-bit random secrets hashed with SHA-256 and verified via `crypto.timingSafeEqual`. Redis sliding/fixed windows enforce per-key and aggregate tenant RPM limits and fail closed if Redis is unavailable.
- **Usage Metering & Decimal Budgets:** Every completion reserves estimated cost in PostgreSQL before calling an upstream provider, settles actual `Decimal(20, 8)` cost on completion (keeping `REPORTED` vs `ESTIMATED` usage distinct and never treating unpriced models as `$0`), and releases reservations on failure.
- **Observability & Admin Console:** OpenTelemetry initializes before Fastify/Prisma/Redis (`apps/api/src/main.ts`), exposing Prometheus metrics on `127.0.0.1:9464/metrics` (never public) with low-cardinality labels and optional OTLP trace export. The React console (`apps/web`) authenticates via `POST /v1/admin/auth/login` (`HttpOnly`, `SameSite=Strict` cookie + in-memory `x-csrf-token`).

---

## Quick Start (Local Development)

```bash
pnpm install --frozen-lockfile
cp .env.example .env
docker compose up -d postgres redis
pnpm --filter @modelrelay/api db:migrate:deploy
pnpm dev
```

- **API:** `http://localhost:3001` (`/health/live`, `/health/ready`, `/v1/*`)
- **Admin Dashboard:** `http://localhost:5173` (sign in with `ADMIN_SECRET` from `.env`)
- **Full Docker Dev Stack:** `docker compose up --build` (add `--profile observability` for Prometheus `9090` and Jaeger `16686`).

---

## Testing, Evaluation & Benchmarking

```bash
pnpm format:check
pnpm build
pnpm lint
pnpm typecheck
pnpm test           # Unit & integration tests across all packages
pnpm eval           # 40-scenario deterministic evaluation suite -> artifacts/evaluation/
pnpm benchmark:mock # Synthetic in-process MockProvider throughput & latency benchmark
```

---

## Production Deployment & Operations

- Production deployment uses [`compose.production.yml`](compose.production.yml) with non-root containers (`api`, `web`), private `backend` network for PostgreSQL & Redis, and Caddy automatic TLS.
- See [Deployment Guide](docs/DEPLOYMENT.md), [Operations Runbook](docs/OPERATIONS.md), [Observability Guide](docs/OBSERVABILITY.md), [API Reference](docs/API_REFERENCE.md), [Threat Model](docs/THREAT_MODEL.md), and [Release Checklist](docs/RELEASE_CHECKLIST.md).

---

## Security Limitations & License Status

- **Admin Auth:** Single-operator `ADMIN_SECRET` bootstrap exchanged for short-lived Redis sessions (no enterprise SSO, OIDC, multi-user RBAC, or MFA).
- **Compliance:** No formal third-party compliance certification (SOC 2, ISO 27001, GDPR, PCI DSS) is claimed.
- **License:** No `LICENSE` file has been selected yet; license choice is pending maintainer decision.
