# ModelRelay Release Candidate Checklist (0.1.0)

- [x] Phase 1–8 features implemented on `phase-08-security-deployment-release`
- [x] `pnpm clean && pnpm install --frozen-lockfile`
- [x] `pnpm format:check`
- [x] `pnpm build`
- [x] `pnpm lint` (strictTypeChecked, 0 warnings/errors)
- [x] `pnpm typecheck`
- [x] `pnpm test` (unit + integration tests)
- [x] `pnpm eval` (40/40 deterministic scenarios)
- [x] `pnpm benchmark:mock` (synthetic performance regression check)
- [x] Isolated Docker Compose E2E verification (`compose.e2e.yml`)
- [x] PostgreSQL backup and restore verification (`modelrelay_restore_verify`)
- [x] Dockerfiles hardened (non-root execution, multi-stage builds)
- [x] `compose.production.yml` validated with `docker compose config --quiet`
- [ ] Software license selected (`LICENSE` file pending maintainer decision)
- [ ] Real TLS certificate issuance verified on a live public domain (deferred until deployment host is provisioned)
- [ ] Live OpenAI/Anthropic smoke tests (optional; requires explicit paid API authorization)
