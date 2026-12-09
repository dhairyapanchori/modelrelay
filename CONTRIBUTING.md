# Contributing to ModelRelay

## Prerequisites

- Node.js `>=22.0.0` (tested on `v24.x`)
- pnpm `>=10.0.0` (workspace configured with `pnpm@12.28.0`)
- Docker Desktop / Docker Engine for PostgreSQL, Redis, and E2E verification

## Local Development Workflow

```bash
pnpm install --frozen-lockfile
docker compose up -d postgres redis
cp .env.example .env
pnpm --filter @modelrelay/api db:migrate:deploy
pnpm dev
```

## Verification Before Opening a Pull Request

```bash
pnpm format:check
pnpm build
pnpm lint
pnpm typecheck
pnpm test
pnpm eval
```

Never commit `.env`, API keys, database dumps, or `artifacts/`.
