# ModelRelay

**Multi-Provider LLM Gateway & Reliability Platform**

> **Current Status:** Phase 6 — Reliability Engineering and Fault Tolerance (provider-scoped Redis circuit breakers, bounded exponential-backoff retries with `Retry-After`, ordered fallback routes, per-process provider concurrency limits, global request deadline, and graceful shutdown; observability dashboards and streaming arrive in Phases 7–8).

## Repository Structure

```text
apps/
  api/          Fastify + TypeScript API (health checks, Prisma + Redis readiness)
  web/          React + TypeScript + Vite operator dashboard shell
packages/
  config/       Typed environment parsing & validation (Zod)
  contracts/    Shared API contracts & Zod schemas
  core/         Shared domain errors, constants, and log redaction paths
  providers/    Vendor-neutral LLM provider adapter interfaces (Phase 1 boundary)
infra/
  docker/       Dockerfiles for API and Web services
docs/           Project brief, architecture, ADRs, and threat model
```

## Prerequisites

- **Node.js** >= 22 (tested on v24)
- **pnpm** >= 10
- **Docker & Docker Compose** (for PostgreSQL, Redis, and full-stack container runs)

## Getting Started

### 1. Configure Environment

```bash
cp .env.example .env
# Generate a secure ADMIN_SECRET for local admin API access:
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Apply database migrations when PostgreSQL is running:

```bash
pnpm --filter @modelrelay/api db:migrate:deploy
```

### 2. Developer Workflow (Local Apps + Containerized Postgres/Redis)

Start PostgreSQL and Redis in Docker:

```bash
docker compose up -d postgres redis
```

Install dependencies and run all apps in dev mode:

```bash
pnpm install
pnpm dev
```

- API: `http://localhost:3001` (`/health/live`, `/health/ready`)
- Web Dashboard: `http://localhost:5173`

### 3. Full Containerized Workflow

Build and start the entire stack (`postgres`, `redis`, `api`, `web`):

```bash
docker compose up --build
```

## Root Workspace Scripts

| Command             | Description                                        |
| ------------------- | -------------------------------------------------- |
| `pnpm dev`          | Run API and Web in watch mode                      |
| `pnpm build`        | Build all packages and apps                        |
| `pnpm lint`         | Run ESLint across the monorepo                     |
| `pnpm format`       | Format files with Prettier                         |
| `pnpm format:check` | Verify Prettier formatting                         |
| `pnpm typecheck`    | Run TypeScript type checking across all workspaces |
| `pnpm test`         | Run Vitest unit and integration tests              |

## Documentation

- [Project Brief](docs/PROJECT_BRIEF.md)
- [Architecture](docs/ARCHITECTURE.md)
- [API Reference](docs/API_REFERENCE.md)
- [Technical Decisions](docs/DECISIONS.md)
- [Threat Model](docs/THREAT_MODEL.md)
- [Observability, Evaluation & Admin Dashboard](docs/OBSERVABILITY.md)

## Observability, Evaluation & Admin Dashboard (Phase 7)

- **OpenTelemetry & Prometheus:** `apps/api` initializes OpenTelemetry tracing and Prometheus metrics (`127.0.0.1:9464/metrics` by default) before Fastify/Prisma/Redis startup.
- **Admin Dashboard (`apps/web`):** Authenticated with in-memory `ADMIN_SECRET` via `/v1/admin/observability/*` and existing admin APIs (Overview, Providers & Circuit Breakers, Request Ledger, Usage & Budgets, Teams, API Keys).
- **Evaluation & Benchmark:**
  - `pnpm eval` runs 40 deterministic scenarios and writes reports to `artifacts/evaluation/`.
  - `pnpm benchmark:mock` runs a synthetic in-process `MockProvider` load benchmark.
- **Optional Observability Profile:** `docker compose --profile observability up -d --build` starts Prometheus and Jaeger alongside the core stack.
