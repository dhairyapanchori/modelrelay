# ModelRelay Deployment Guide

## Prerequisites

- Docker Engine + Docker Compose v2
- Domain name pointing to the host for automatic Caddy TLS (ports `80` and `443` reachable)
- Node.js `>=22.0.0` / pnpm `>=10.0.0` (only needed if building/migrating outside containers)

## 1. Generate Production Secrets

Generate strong random credentials (never reuse development placeholders):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Prepare a `.env.production` file (excluded from Git) with:

- `MODELRELAY_DOMAIN=modelrelay.example.com`
- `CORS_ORIGIN=https://modelrelay.example.com`
- `POSTGRES_USER=modelrelay`
- `POSTGRES_PASSWORD=<strong-random-password>`
- `REDIS_PASSWORD=<strong-random-password>`
- `ADMIN_SECRET=<strong-random-secret-min-32-chars>`
- `ADMIN_SECRET_HEADER_ENABLED=false`
- Optional: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OTEL_EXPORTER_OTLP_ENDPOINT`

## 2. Validate and Start Production Stack

```bash
docker compose --env-file .env.production -f compose.production.yml config --quiet
docker compose --env-file .env.production -f compose.production.yml up -d --build
```

## 3. Apply Database Migrations

```bash
docker compose --env-file .env.production -f compose.production.yml exec api \
  npx prisma migrate deploy --schema=/app/prisma/schema.prisma
```

## 4. Network & Routing Architecture

- **Public ports:** Only `proxy` (Caddy) binds `80` and `443`.
- **Internal only:** `postgres` and `redis` live on an `internal: true` `backend` network; `api` and `web` have no host-published ports.
- **Metrics:** Prometheus exporter binds to `127.0.0.1:9464` inside the API container and is not routed by Caddy.
