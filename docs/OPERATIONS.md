# ModelRelay Operations Runbook

## 1. Health Checks & Graceful Shutdown

- **Liveness:** `GET /health/live` returns `200` while Fastify is responsive.
- **Readiness:** `GET /health/ready` verifies PostgreSQL (`SELECT 1`) and Redis (`PING`), returning `503` if either dependency is unreachable.
- **Shutdown:** `SIGTERM`/`SIGINT` closes Fastify, drains active provider calls up to `PROVIDER_SHUTDOWN_GRACE_MS`, closes Prisma/Redis, and flushes OpenTelemetry SDK.

## 2. PostgreSQL Backup & Restore

- **Create backup (Linux/macOS):** `./scripts/backup-postgres.sh`
- **Create backup (Windows PowerShell):** `.\scripts\backup-postgres.ps1`
- Backups use `pg_dump -Fc` (custom format) written to `./backups/` (excluded from Git). Encrypt backups at rest (e.g., `age` or KMS) before uploading to off-host object storage. Retain daily backups for 30 days and weekly backups for 90 days.
- **Verify restore safely into a separate database:**
  - `./scripts/restore-postgres.sh ./backups/<file>.dump modelrelay_restore_verify`
  - `.\scripts\restore-postgres.ps1 -BackupFile .\backups\<file>.dump -TargetDb modelrelay_restore_verify`

> Note: Automated scheduled backups are **not** bundled; configure cron/systemd/managed Postgres snapshots in your hosting environment.

## 3. Redis Data Behavior

- Redis stores rate-limit windows (ephemeral, 1-minute TTL), circuit breaker state (ephemeral, self-healing), and active admin sessions (`ADMIN_SESSION_TTL_SECONDS`, default 30m).
- Production Redis enables AOF (`--appendonly yes`) with `noeviction` so active rate-limit/session keys are not silently evicted under memory pressure.

## 4. Admin Audit Log Retention

- `AdminAuditLog` records administrative actions (`ADMIN_LOGIN`, `ADMIN_LOGOUT`, tenant/key/pricing/budget mutations) without storing secrets or prompts.
- Query via `GET /v1/admin/audit-logs?page=1&pageSize=20`. Archive or prune records older than your operational retention window (e.g., 90–365 days) via scheduled SQL maintenance.
