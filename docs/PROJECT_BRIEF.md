# ModelRelay — Project Brief

## Problem

Engineering teams integrating Large Language Models (LLMs) into production systems face recurring operational and architectural challenges:

1. **Provider Lock-In & Fragmented APIs:** Each LLM vendor (OpenAI, Anthropic, Google, Azure) exposes different request/response schemas, error formats, and streaming semantics.
2. **Reliability Gaps:** Upstream providers experience transient 429 rate limits, 5xx outages, and latency spikes. Naive direct integrations fail abruptly without retries, circuit breaking, or cross-provider fallbacks.
3. **Uncontrolled Spend & Rate Abuse:** Without centralized tenant quotas, token accounting, and rate limiting, runaway clients or compromised keys can exhaust budgets.
4. **Poor Observability:** Scattered SDK calls make it difficult to audit latency, error rates, and cost per team, environment, or model.

## Solution

**ModelRelay** is a multi-provider LLM gateway and reliability platform designed as a clean separation between a low-overhead **Data Plane** (request routing, fallback, rate limiting, and provider normalization) and a **Control Plane** (tenant/key management, routing policies, and observability).

## Target Users

- **Platform & Infrastructure Engineers** operating shared AI gateway infrastructure for internal product teams.
- **Application Developers** seeking a single, consistent API contract with automatic reliability guarantees.
- **Engineering Leads / FinOps** needing visibility into model usage, latency, and spend boundaries.

## Main Features (Full Platform Roadmap)

- Unified request/response contract across multiple LLM providers.
- Configurable routing policies (primary/fallback chains, weighted routing, model aliases).
- Reliability primitives (timeouts, bounded retries, circuit breakers).
- Multi-tenant API key authentication, rate limiting, and usage quotas.
- Cost and latency telemetry with a developer-focused web control plane.

## Project Boundaries

### In Scope (Phase 1 — Current)

- Monorepo foundation (`pnpm` workspaces, strict TypeScript, ESLint, Prettier, Vitest).
- Fastify API skeleton with isolated `/health/live` and `/health/ready` endpoints, structured logging with header redaction, CORS, body size limits, and graceful shutdown.
- PostgreSQL (via Prisma) and Redis connectivity for readiness checks.
- Minimal React + Vite dashboard shell with clear separation between live health probes and placeholder metrics.
- Docker Compose local & containerized workflows and GitHub Actions CI.

### Explicitly Out of Scope (Deferred to Later Phases)

- Live LLM provider integrations (OpenAI, Anthropic, Gemini SDKs/HTTP calls).
- Gateway proxy/completion endpoints (`/v1/chat/completions`, etc.).
- Authentication, RBAC, tenant isolation enforcement, and API key issuance.
- Rate limiting, circuit breakers, billing/cost calculation, and persistent telemetry ingestion.
