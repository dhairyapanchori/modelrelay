# Changelog

## 0.1.0 (Release Candidate — Phases 1–8)

- **Phase 1:** pnpm monorepo (`apps/api`, `apps/web`, `packages/{config,contracts,core,providers}`), Fastify health probes, Docker Compose, GitHub Actions CI.
- **Phase 2:** Core OpenAI-compatible gateway (`POST /v1/chat/completions`, `GET /v1/models`), `ProviderRegistry`, `ModelResolver`, deterministic `MockProvider`, request IDs, and Pino redaction.
- **Phase 3:** Real `OpenAIProvider` (Responses API) and `AnthropicProvider` (Messages API) adapters with normalized error classification and disabled SDK retries.
- **Phase 4:** PostgreSQL/Prisma `Tenant` & `ApiKey` lifecycle, SHA-256 + `timingSafeEqual` key verification, and Redis distributed per-key + per-tenant rate limiting.
- **Phase 5:** Decimal-exact `PricingService`, `BudgetReservationService` (atomic pre-call reservation + settlement/release), and `UsageAccountingService`.
- **Phase 6:** `ResilientProviderExecutor` with Redis-backed circuit breakers, bounded exponential backoff + jitter, `Retry-After` support, concurrency caps, and ordered route fallback.
- **Phase 7:** OpenTelemetry tracing/metrics, Prometheus exporter, persisted execution metadata, admin observability APIs, React admin dashboard, 40-scenario evaluation suite (`pnpm eval`), and synthetic mock benchmark (`pnpm benchmark:mock`).
- **Phase 8:** Server-managed Redis admin sessions (`mr_admin_session` HttpOnly cookie + CSRF + Origin validation), `@fastify/helmet` security headers, `AdminAuditLog` trail, `*_FILE` secret loading, non-root Dockerfiles, Caddy TLS `compose.production.yml`, backup/restore scripts, and CI supply-chain security.
