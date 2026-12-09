import { describe, expect, it } from 'vitest';
import { parseEnv } from '@modelrelay/config';
import type { AdminAuditLogsResponse, AdminSessionResponse } from '@modelrelay/contracts';
import { ResilienceStateUnavailableError } from '@modelrelay/core';
import { buildApp } from '../../app.js';
import {
  ADMIN_SESSION_COOKIE_NAME,
  type AdminSessionStore,
} from '../../services/admin-sessions.js';
import { FakeRateLimiter, InMemoryAuthRepository } from '../../test-helpers/in-memory-auth.js';

const PROD_SECRET = 'phase8-prod-admin-secret-at-least-32-chars!!';

function createSecurityEnv(overrides?: Record<string, string>) {
  return parseEnv({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://modelrelay:modelrelay@127.0.0.1:5432/modelrelay',
    REDIS_URL: 'redis://127.0.0.1:6379',
    ADMIN_SECRET: PROD_SECRET,
    CORS_ORIGIN: 'https://modelrelay.example.com',
    OTEL_TRACES_ENABLED: 'false',
    OTEL_METRICS_ENABLED: 'false',
    ...overrides,
  });
}

describe('Phase 8 Admin Session Auth, CSRF, Security Headers & Audit Trail', () => {
  async function setupApp(overrides?: Record<string, string>, sessionStore?: AdminSessionStore) {
    const app = await buildApp({
      env: createSecurityEnv(overrides),
      dependencies: {
        checkPostgres: () => Promise.resolve({ status: 'up', latencyMs: 1 }),
        checkRedis: () => Promise.resolve({ status: 'up', latencyMs: 1 }),
      },
      authRepository: new InMemoryAuthRepository(),
      rateLimiter: new FakeRateLimiter(),
      ...(sessionStore ? { adminSessionStore: sessionStore } : {}),
      enableLogging: false,
    });
    return app;
  }

  it('issues HttpOnly/Secure/SameSite=Strict session cookie, enforces CSRF on mutations, and revokes on logout', async () => {
    const app = await setupApp();

    // Header auth disabled in production by default
    const headerAttempt = await app.inject({
      method: 'GET',
      url: '/v1/admin/tenants',
      headers: { 'x-admin-secret': PROD_SECRET },
    });
    expect(headerAttempt.statusCode).toBe(401);

    // Login with valid secret
    const loginRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/auth/login',
      payload: { secret: PROD_SECRET },
    });
    expect(loginRes.statusCode).toBe(200);
    const loginBody = loginRes.json<AdminSessionResponse>();
    expect(loginBody.authenticated).toBe(true);
    expect(typeof loginBody.csrfToken).toBe('string');
    expect(loginRes.body).not.toContain(PROD_SECRET);

    const setCookie = loginRes.headers['set-cookie'];
    expect(typeof setCookie).toBe('string');
    expect(setCookie).toContain(`${ADMIN_SESSION_COOKIE_NAME}=`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain('Path=/v1/admin');

    const cookiePair = (setCookie as string).split(';')[0] ?? '';

    // Session check works with cookie
    const sessionRes = await app.inject({
      method: 'GET',
      url: '/v1/admin/auth/session',
      headers: { cookie: cookiePair },
    });
    expect(sessionRes.statusCode).toBe(200);
    expect(sessionRes.json<AdminSessionResponse>().csrfToken).toBeNull();

    // GET admin route works with cookie and no CSRF header
    const listRes = await app.inject({
      method: 'GET',
      url: '/v1/admin/tenants',
      headers: { cookie: cookiePair },
    });
    expect(listRes.statusCode).toBe(200);

    // Mutating request without CSRF token rejected with 403
    const noCsrfRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/tenants',
      headers: { cookie: cookiePair, origin: 'https://modelrelay.example.com' },
      payload: { name: 'Sec Team', slug: 'sec-team' },
    });
    expect(noCsrfRes.statusCode).toBe(403);

    // Mutating request from untrusted Origin rejected with 403
    const badOriginRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/tenants',
      headers: {
        cookie: cookiePair,
        'x-csrf-token': loginBody.csrfToken ?? '',
        origin: 'https://evil.example.com',
      },
      payload: { name: 'Sec Team', slug: 'sec-team' },
    });
    expect(badOriginRes.statusCode).toBe(403);

    // Mutating request with valid CSRF token + Origin succeeds
    const createRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/tenants',
      headers: {
        cookie: cookiePair,
        'x-csrf-token': loginBody.csrfToken ?? '',
        origin: 'https://modelrelay.example.com',
      },
      payload: { name: 'Sec Team', slug: 'sec-team' },
    });
    expect(createRes.statusCode).toBe(201);

    // Audit trail recorded login and tenant creation
    const auditRes = await app.inject({
      method: 'GET',
      url: '/v1/admin/audit-logs',
      headers: { cookie: cookiePair },
    });
    expect(auditRes.statusCode).toBe(200);
    const auditBody = auditRes.json<AdminAuditLogsResponse>();
    expect(
      auditBody.data.some((e) => e.action === 'ADMIN_LOGIN' && e.outcome === 'SUCCEEDED'),
    ).toBe(true);
    expect(
      auditBody.data.some(
        (e) => e.action === 'POST /v1/admin/tenants' && e.outcome === 'SUCCEEDED',
      ),
    ).toBe(true);
    expect(JSON.stringify(auditBody)).not.toContain(PROD_SECRET);

    // Logout revokes session
    const logoutRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/auth/logout',
      headers: {
        cookie: cookiePair,
        'x-csrf-token': loginBody.csrfToken ?? '',
        origin: 'https://modelrelay.example.com',
      },
    });
    expect(logoutRes.statusCode).toBe(200);

    // Reusing revoked cookie fails with 401
    const afterLogout = await app.inject({
      method: 'GET',
      url: '/v1/admin/tenants',
      headers: { cookie: cookiePair },
    });
    expect(afterLogout.statusCode).toBe(401);

    await app.close();
  });

  it('rate limits admin login brute-force attempts and sets security headers', async () => {
    const app = await setupApp({ ADMIN_LOGIN_RPM: '2' });

    const r1 = await app.inject({
      method: 'POST',
      url: '/v1/admin/auth/login',
      payload: { secret: 'wrong-1' },
    });
    expect(r1.statusCode).toBe(401);
    expect(r1.headers['x-content-type-options']).toBe('nosniff');
    expect(r1.headers['strict-transport-security']).toContain('max-age=31536000');

    const r2 = await app.inject({
      method: 'POST',
      url: '/v1/admin/auth/login',
      payload: { secret: 'wrong-2' },
    });
    expect(r2.statusCode).toBe(401);

    const r3 = await app.inject({
      method: 'POST',
      url: '/v1/admin/auth/login',
      payload: { secret: PROD_SECRET },
    });
    expect(r3.statusCode).toBe(429);

    await app.close();
  });

  it('fails closed with 503 when Redis session store is unavailable', async () => {
    const downStore: AdminSessionStore = {
      saveSession: () => Promise.reject(new ResilienceStateUnavailableError('Redis down')),
      getSession: () => Promise.reject(new ResilienceStateUnavailableError('Redis down')),
      deleteSession: () => Promise.reject(new ResilienceStateUnavailableError('Redis down')),
      consumeLoginAttempt: () => Promise.reject(new ResilienceStateUnavailableError('Redis down')),
    };

    const app = await setupApp(undefined, downStore);
    const res = await app.inject({
      method: 'GET',
      url: '/v1/admin/tenants',
      headers: { cookie: `${ADMIN_SESSION_COOKIE_NAME}=some-token` },
    });
    expect(res.statusCode).toBe(503);

    await app.close();
  });
});
