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

## 11. `mr_live_<prefix>.<secret>` API Keys with SHA-256 + `timingSafeEqual`

- **Decision:** Generate 256-bit random secrets prefixed with a unique 12-hex-char `keyPrefix` (`mr_live_<prefix>.<secret>`), store only the SHA-256 hash of the secret in PostgreSQL, and compare hashes with `crypto.timingSafeEqual`.
- **Rationale:** High-entropy machine-generated secrets do not need slow password-stretching KDFs on every gateway request; indexed `keyPrefix` lookup + constant-time SHA-256 comparison keeps auth latency sub-millisecond while preventing plaintext key storage or timing attacks.
- **Rejected Alternative:** Storing plaintext keys or running bcrypt/Argon2 on every inference request.

## 12. Fail-Closed Atomic Redis Lua Rate Limiting

- **Decision:** Use a single Redis `EVAL` Lua script to check both tenant and API key fixed-window counters before incrementing either, and fail closed (`503 RATE_LIMIT_SERVICE_UNAVAILABLE`) if Redis is unreachable.
- **Rationale:** Prevents race conditions under concurrent requests, avoids burning tenant quota on key-limited rejections, works across multiple API instances, and prevents silent rate-limit bypasses during Redis outages.
- **Rejected Alternative:** Separate `GET`/`INCR` round-trips or falling back to local in-memory counters.

## 13. `Prisma.Decimal` + Conditional SQL Budget Reservations

- **Decision:** Store all currency amounts as PostgreSQL `DECIMAL(20, 8)`, compute costs with `Prisma.Decimal` (`ROUND_HALF_UP`), and enforce `spentAmount + reservedAmount + newReservation <= limitAmount` inside a single PostgreSQL transaction using conditional `UPDATE ... RETURNING` statements.
- **Rationale:** Eliminates IEEE-754 floating-point drift and prevents concurrent requests from double-spending remaining budget. If monthly reservation fails after daily reservation succeeds, the transaction rolls back both atomically.
- **Rejected Alternative:** JavaScript `number` arithmetic or non-atomic read-then-write updates in application memory.

## 14. Immutable Versioned Pricing & `RECONCILIATION_REQUIRED` for Non-Reported Usage

- **Decision:** Enforce at most one active `ModelPricing` row per `(providerId, modelId)` via a PostgreSQL partial unique index while preserving historical versions, and move budgeted requests with `ESTIMATED` or `UNKNOWN` usage to `RECONCILIATION_REQUIRED` rather than silently treating them as `$0`.
- **Rationale:** Preserves auditability of historical `UsageRecord` costs and prevents simulated `MockProvider` or missing upstream usage from corrupting real billing ledgers.
- **Rejected Alternative:** Overwriting pricing rows in place or zeroing out unknown usage costs.

## 15. Provider-Scoped Redis Circuit Breakers & Max-Candidate Budget Reservation

- **Decision:** Scope circuit breakers by `providerId` in Redis (`modelrelay:circuit:v1:<providerId>`) using atomic Lua transitions (excluding 429 rate limits from tripping CLOSED circuits as outages), reserve the maximum estimated cost across all eligible route candidates once before execution, and settle using the actual selected provider's pricing.
- **Rationale:** Sharing circuit state across aliases and API instances prevents hammering an unhealthy upstream provider, while reserving the max candidate cost prevents fallback from silently bypassing team budgets.
- **Rejected Alternative:** Per-request or per-retry reservations, or falling back to in-memory circuit state on Redis failure.

## 16. Bounded Per-Process Concurrency & AbortSignal-Driven Deadlines

- **Decision:** Enforce per-provider concurrency caps and bounded FIFO queues per API process, and propagate a single absolute request deadline via `AbortSignal` into SDK calls and retry sleeps.
- **Rationale:** Prevents unbounded memory/queue growth under traffic spikes and avoids `Promise.race` leaks that leave upstream SDK HTTP requests running after timeout or shutdown.
- **Rejected Alternative:** Unbounded queuing or `Promise.race` timeouts without `AbortSignal`.

## 8. Low-Cardinality Prometheus Metrics & In-Memory Admin Secret (Phase 7)

- **Decision:** Exclude `tenantId`, `apiKeyId`, and `requestId` from Prometheus metric labels; keep PostgreSQL `Decimal` ledger as the billing source of truth; bind `/metrics` to `127.0.0.1` by default; hold `ADMIN_SECRET` strictly in in-memory React state in `apps/web`.
- **Rationale:** Prevents Prometheus cardinality explosion and avoids exposing administrative secrets in `localStorage`, `sessionStorage`, URLs, or `VITE_*` client bundles.
- **Rejected Alternative:** High-cardinality per-tenant Prometheus labels or persisting `ADMIN_SECRET` in browser storage.
