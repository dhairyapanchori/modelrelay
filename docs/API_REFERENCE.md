# ModelRelay — API Reference (Phase 4)

> **Important Disclosures:**
>
> - **Implemented in Phase 4:** Tenant management, `mr_live_` API key authentication (`Authorization: Bearer` and `x-api-key`), `x-admin-secret` admin protection, and Redis atomic fixed-window request rate limiting.
> - **Not Yet Implemented:** Token usage accounting/billing, cost budgets, token-based rate limits, streaming (`stream=true`), retries, circuit breakers, and provider failover (scheduled for Phases 5–8).

## Authentication & Security Model

### Client Gateway Endpoints (`/v1/chat/completions`, `/v1/models`)

Both endpoints require a valid, active API key belonging to an `ACTIVE` tenant, supplied via either:

- `Authorization: Bearer mr_live_<prefix>.<secret>`
- `x-api-key: mr_live_<prefix>.<secret>`

If both headers are supplied with conflicting values, the request is rejected with `401 INVALID_API_KEY`.

### Admin Endpoints (`/v1/admin/*`)

Admin endpoints require:

- `x-admin-secret: <ADMIN_SECRET>`

If `ADMIN_SECRET` is unset or still equal to the development placeholder (`replace-with-a-secure-random-secret-min-32-chars`), admin endpoints **fail closed** with `503 ADMIN_NOT_CONFIGURED`.

Generate a local `ADMIN_SECRET` safely:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### Public Health Endpoints

- `GET /health/live` and `GET /health/ready` remain unauthenticated.

---

## Admin Endpoints

### 1. Create Tenant

`POST /v1/admin/tenants`

```bash
curl -X POST http://localhost:3001/v1/admin/tenants \
  -H "Content-Type: application/json" \
  -H "x-admin-secret: $ADMIN_SECRET" \
  -d '{ "name": "Acme Technologies", "slug": "acme-technologies", "requestsPerMinute": 600 }'
```

### 2. List Tenants

`GET /v1/admin/tenants`

### 3. Update / Suspend / Reactivate Tenant

`PATCH /v1/admin/tenants/:tenantId`

```bash
curl -X PATCH http://localhost:3001/v1/admin/tenants/<tenantId> \
  -H "Content-Type: application/json" \
  -H "x-admin-secret: $ADMIN_SECRET" \
  -d '{ "status": "SUSPENDED" }'
```

### 4. Generate API Key (One-Time Display)

`POST /v1/admin/tenants/:tenantId/api-keys`

The raw `apiKey` (`mr_live_<12-hex>.<64-hex>`) is returned **only once** at creation time. Only `keyPrefix` and a SHA-256 `keyHash` are persisted in PostgreSQL.

```bash
curl -X POST http://localhost:3001/v1/admin/tenants/<tenantId>/api-keys \
  -H "Content-Type: application/json" \
  -H "x-admin-secret: $ADMIN_SECRET" \
  -d '{ "name": "Production Backend", "requestsPerMinute": 60 }'
```

### 5. List API Keys (Metadata Only)

`GET /v1/admin/tenants/:tenantId/api-keys` — Never returns `keyHash` or the raw `apiKey`.

### 6. Revoke API Key

`DELETE /v1/admin/api-keys/:apiKeyId` — Soft-revokes the key (`status = REVOKED`); authentication fails immediately.

---

## Gateway Endpoints

### `POST /v1/chat/completions` & `GET /v1/models`

```bash
curl -X POST http://localhost:3001/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer mr_live_<prefix>.<secret>" \
  -d '{
    "model": "modelrelay/mock",
    "messages": [{ "role": "user", "content": "Explain how an API gateway works." }],
    "temperature": 0.2,
    "max_tokens": 256
  }'
```

---

## Distributed Rate Limiting (Redis)

Every authenticated gateway request atomically checks and increments two fixed 60-second request counters via a Redis Lua script:

- **Per-API-key limit:** `apiKey.requestsPerMinute ?? DEFAULT_API_KEY_RPM` (default `60` RPM)
- **Per-tenant aggregate limit:** `tenant.requestsPerMinute` (default `DEFAULT_TENANT_RPM=600` RPM)

> **Note:** Counters track **request counts**, not token usage. If Redis is unavailable, protected gateway requests fail closed (`503 RATE_LIMIT_SERVICE_UNAVAILABLE`).

Response headers:

- `RateLimit-Limit`
- `RateLimit-Remaining`
- `RateLimit-Reset`
- `Retry-After` (included on `429 RATE_LIMIT_EXCEEDED`)

---

## Error Codes

| HTTP Status | Code                             | Cause                                               |
| ----------- | -------------------------------- | --------------------------------------------------- |
| `400`       | `INVALID_REQUEST`                | Request validation failure                          |
| `400`       | `UNSUPPORTED_FEATURE`            | `stream: true` requested                            |
| `401`       | `UNAUTHORIZED`                   | Missing or malformed `Authorization` / `x-api-key`  |
| `401`       | `INVALID_API_KEY`                | Unknown, mismatched, revoked, or expired API key    |
| `401`       | `ADMIN_UNAUTHORIZED`             | Missing or invalid `x-admin-secret`                 |
| `403`       | `TENANT_SUSPENDED`               | Authenticated key belongs to a `SUSPENDED` tenant   |
| `404`       | `NOT_FOUND`                      | Unknown route or resource                           |
| `404`       | `MODEL_NOT_FOUND`                | Unregistered model alias                            |
| `409`       | `CONFLICT`                       | Duplicate tenant slug                               |
| `429`       | `RATE_LIMIT_EXCEEDED`            | Per-key or per-tenant RPM limit exceeded            |
| `429`       | `PROVIDER_RATE_LIMITED`          | Upstream provider rate limit exceeded               |
| `502`       | `PROVIDER_AUTH_ERROR`            | Upstream provider key rejected                      |
| `502`       | `PROVIDER_ERROR`                 | Normalized provider failure                         |
| `503`       | `ADMIN_NOT_CONFIGURED`           | `ADMIN_SECRET` missing or still the dev placeholder |
| `503`       | `RATE_LIMIT_SERVICE_UNAVAILABLE` | Redis unavailable (fail-closed)                     |
| `504`       | `PROVIDER_TIMEOUT`               | Upstream provider timeout                           |
