# ModelRelay

**Multi-Provider LLM Gateway & Reliability Platform**

> **Current Status:** Phase 3 — Real LLM Provider Integrations (OpenAI Responses API, Anthropic Messages API, and deterministic MockProvider; authentication, rate limiting, streaming, and failover arrive in later phases — local development only).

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
