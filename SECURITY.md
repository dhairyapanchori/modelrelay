# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in ModelRelay, please do **not** open a public GitHub issue with exploit details or credentials. Report it privately to the repository maintainers via GitHub Security Advisories or direct maintainer contact.

## Security Boundaries & Current Limitations

- **Admin Authentication:** ModelRelay uses a single-operator bootstrap credential (`ADMIN_SECRET`) exchanged for an `HttpOnly`, `SameSite=Strict` Redis-backed session cookie (`mr_admin_session`) and an in-memory CSRF token (`x-csrf-token`). It does **not** include enterprise SSO, OIDC, multi-user RBAC, or MFA.
- **API Keys:** Client keys (`mr_live_<prefix>.<secret>`) are generated with 256 bits of random entropy, hashed with SHA-256 at rest, and verified with `crypto.timingSafeEqual`.
- **Network & TLS:** Production deployments must terminate TLS at the reverse proxy (`compose.production.yml` with Caddy) and keep PostgreSQL, Redis, and Prometheus `/metrics` (`127.0.0.1:9464`) on private internal networks.
- **Compliance:** No formal third-party compliance audit (SOC 2, ISO 27001, GDPR, PCI DSS) has been performed.
