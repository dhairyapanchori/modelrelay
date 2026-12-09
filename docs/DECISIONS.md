# ModelRelay — Architecture & Technology Decisions

## 1. Monorepo with `pnpm` Workspaces

- **Decision:** Use `pnpm` workspaces (`apps/*`, `packages/*`) without a heavy task-runner framework in Phase 1.
- **Rationale:** Fast, deterministic installs with strict dependency isolation (`workspace:*`) and a reproducible `pnpm-lock.yaml`.
- **Rejected Alternative:** `npm` workspaces (slower, looser phantom-dependency hoisting) or Turborepo/Nx in Phase 1 (unnecessary complexity for 6 workspace packages).

## 2. Fastify over Express

- **Decision:** Use Fastify 5 with TypeScript strict mode.
- **Rationale:** Built-in Pino structured logging with redaction support, schema-friendly plugin encapsulation, low overhead, and first-class `app.inject()` for fast in-process HTTP testing.
- **Rejected Alternative:** Express (requires extra middleware for structured logging, async error handling, and testing ergonomics).

## 3. Zod + `@modelrelay/config` for Environment Parsing

- **Decision:** Centralize environment validation in `@modelrelay/config` using Zod, with explicit production guards.
- **Rationale:** Fails fast on misconfiguration, provides single-source TypeScript types, and prevents accidental deployment with placeholder `ADMIN_SECRET` values.
- **Rejected Alternative:** Ad-hoc `process.env` reads across files.

## 4. Prisma (v6) + PostgreSQL and `ioredis` + Redis

- **Decision:** Use Prisma ORM for PostgreSQL and `ioredis` for Redis.
- **Rationale:** Type-safe schema and migrations in Prisma paired with low-level, predictable Redis commands for future rate limiting and circuit breakers.
- **Rejected Alternative:** Using PostgreSQL alone for rate limiting (too slow under high-concurrency gateway traffic).

## 5. React + Vite + Plain CSS Variables for Dashboard Shell

- **Decision:** Minimal React 19 + TypeScript + Vite app with clean CSS custom properties.
- **Rationale:** Zero runtime CSS-in-JS overhead, fast builds, and easy evolution in later phases when charts/tables are added.
- **Rejected Alternative:** Heavy UI component suites or SSR frameworks (e.g., Next.js) that add unnecessary operational surface for an internal control plane.

## 6. Vitest Across All Packages

- **Decision:** Standardize on Vitest for unit and API integration tests.
- **Rationale:** Native ESM and TypeScript support, fast execution, and unified test runner across backend, shared packages, and frontend.
- **Rejected Alternative:** Jest (requires extra ESM/TS transform configuration).

## 7. Acyclic Package Dependency Graph (`providers` & `contracts` -> `core` -> `api`)

- **Decision:** Keep `@modelrelay/providers` free of dependencies on `@modelrelay/core`, defining provider-domain errors (`ModelNotFoundError`, `ProviderNotRegisteredError`, `ProviderAdapterError`) in `packages/providers` and mapping them in `apps/api`'s `GatewayService`.
- **Rationale:** Prevents circular workspace dependencies since `@modelrelay/core` already references `@modelrelay/providers`, while keeping API error codes (`AppError` subclasses) consistent at the HTTP boundary.
- **Rejected Alternative:** Merging `core` and `providers` into one package (blurs the vendor-neutral adapter boundary).

## 8. Explicit Rejection of `stream=true` in Phase 2–3

- **Decision:** Validate `stream` in `chatCompletionRequestSchema` and return `400 UNSUPPORTED_FEATURE` when `stream: true`.
- **Rationale:** Streaming SSE responses and token-chunk normalization require dedicated framing and error-recovery semantics; silently ignoring `stream=true` would violate client expectations.
- **Rejected Alternative:** Silently returning a non-streaming JSON response when `stream=true`.

## 9. Official SDKs with `maxRetries: 0` and Explicit Timeout

- **Decision:** Use the official `openai` (Responses API) and `@anthropic-ai/sdk` (Messages API) packages inside `@modelrelay/providers` with `maxRetries: 0` and explicit `PROVIDER_TIMEOUT_MS` (default `30000`ms).
- **Rationale:** Prevents hidden SDK retry loops from masking upstream latency or conflicting with ModelRelay's centralized retry, circuit-breaker, and failover policies planned for Phase 6.
- **Rejected Alternative:** Custom `fetch` HTTP clients or leaving SDK default retries enabled.

## 10. Conditional Provider Registration and `max_tokens >= 16`

- **Decision:** Register `OpenAIProvider` and `AnthropicProvider` only when their respective API keys are non-empty, and enforce `max_tokens >= 16` in `chatCompletionRequestSchema`.
- **Rationale:** Allows local development and CI to run cleanly without external API keys while enforcing OpenAI Responses API's `max_output_tokens >= 16` floor at the gateway validation boundary.
- **Rejected Alternative:** Failing startup when provider keys are missing, or silently clamping `max_tokens < 16`.
