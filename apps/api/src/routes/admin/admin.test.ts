import { parseEnv } from '@modelrelay/config';
import {
  apiKeyMetadataSchema,
  apiKeysListResponseSchema,
  createApiKeyResponseSchema,
  tenantResponseSchema,
  tenantsListResponseSchema,
} from '@modelrelay/contracts';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { FakeRateLimiter, InMemoryAuthRepository } from '../../test-helpers/in-memory-auth.js';

const ADMIN_SECRET = 'test-admin-secret-at-least-32-chars-long';

const mockDependencies = {
  checkPostgres: () => Promise.resolve({ status: 'up' as const, latencyMs: 1 }),
  checkRedis: () => Promise.resolve({ status: 'up' as const, latencyMs: 1 }),
};

describe('Admin tenant and API key endpoints', () => {
  it('fails closed with 503 ADMIN_NOT_CONFIGURED when ADMIN_SECRET is the dev placeholder', async () => {
    const env = parseEnv({ NODE_ENV: 'test' });
    const app = await buildApp({
      env,
      enableLogging: false,
      dependencies: mockDependencies,
      authRepository: new InMemoryAuthRepository(),
      rateLimiter: new FakeRateLimiter(),
    });

    const res = await app.inject({
      method: 'GET',
      url: '/v1/admin/tenants',
      headers: { 'x-admin-secret': env.ADMIN_SECRET },
    });

    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: { code: 'ADMIN_NOT_CONFIGURED' } });
    await app.close();
  });

  it('rejects missing or invalid x-admin-secret with 401 ADMIN_UNAUTHORIZED', async () => {
    const env = parseEnv({ NODE_ENV: 'test', ADMIN_SECRET });
    const app = await buildApp({
      env,
      enableLogging: false,
      dependencies: mockDependencies,
      authRepository: new InMemoryAuthRepository(),
      rateLimiter: new FakeRateLimiter(),
    });

    const missingRes = await app.inject({ method: 'GET', url: '/v1/admin/tenants' });
    expect(missingRes.statusCode).toBe(401);
    expect(missingRes.json()).toMatchObject({ error: { code: 'ADMIN_UNAUTHORIZED' } });

    const wrongRes = await app.inject({
      method: 'GET',
      url: '/v1/admin/tenants',
      headers: { 'x-admin-secret': 'wrong-secret' },
    });
    expect(wrongRes.statusCode).toBe(401);
    expect(wrongRes.json()).toMatchObject({ error: { code: 'ADMIN_UNAUTHORIZED' } });

    await app.close();
  });

  it('creates, lists, updates, suspends, and reactivates tenants, and manages API key lifecycle', async () => {
    const env = parseEnv({ NODE_ENV: 'test', ADMIN_SECRET });
    const repo = new InMemoryAuthRepository();
    const app = await buildApp({
      env,
      enableLogging: false,
      dependencies: mockDependencies,
      authRepository: repo,
      rateLimiter: new FakeRateLimiter(),
    });

    // Reject invalid slug
    const invalidSlugRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/tenants',
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: { name: 'Bad', slug: 'Invalid_Slug!' },
    });
    expect(invalidSlugRes.statusCode).toBe(400);

    // Create tenant
    const createRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/tenants',
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: { name: 'Acme Corp', slug: 'acme-corp', requestsPerMinute: 300 },
    });
    expect(createRes.statusCode).toBe(201);
    const tenant = tenantResponseSchema.parse(createRes.json());
    expect(tenant.slug).toBe('acme-corp');
    expect(tenant.status).toBe('ACTIVE');

    // Duplicate slug -> 409 CONFLICT
    const dupRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/tenants',
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: { name: 'Acme Duplicate', slug: 'acme-corp' },
    });
    expect(dupRes.statusCode).toBe(409);

    // List tenants
    const listTenantsRes = await app.inject({
      method: 'GET',
      url: '/v1/admin/tenants',
      headers: { 'x-admin-secret': ADMIN_SECRET },
    });
    expect(listTenantsRes.statusCode).toBe(200);
    expect(tenantsListResponseSchema.parse(listTenantsRes.json())).toHaveLength(1);

    // Suspend and reactivate
    const suspendRes = await app.inject({
      method: 'PATCH',
      url: `/v1/admin/tenants/${tenant.id}`,
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: { status: 'SUSPENDED' },
    });
    expect(suspendRes.statusCode).toBe(200);
    expect(tenantResponseSchema.parse(suspendRes.json()).status).toBe('SUSPENDED');

    const reactivateRes = await app.inject({
      method: 'PATCH',
      url: `/v1/admin/tenants/${tenant.id}`,
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: { status: 'ACTIVE', name: 'Acme Technologies' },
    });
    expect(reactivateRes.statusCode).toBe(200);
    expect(tenantResponseSchema.parse(reactivateRes.json()).name).toBe('Acme Technologies');

    // Create API key
    const keyRes = await app.inject({
      method: 'POST',
      url: `/v1/admin/tenants/${tenant.id}/api-keys`,
      headers: { 'x-admin-secret': ADMIN_SECRET },
      payload: { name: 'Prod Key', requestsPerMinute: 50 },
    });
    expect(keyRes.statusCode).toBe(201);
    const createdKey = createApiKeyResponseSchema.parse(keyRes.json());
    expect(createdKey.apiKey).toMatch(/^mr_live_/);

    // List API keys (never exposes keyHash or full apiKey)
    const listKeysRes = await app.inject({
      method: 'GET',
      url: `/v1/admin/tenants/${tenant.id}/api-keys`,
      headers: { 'x-admin-secret': ADMIN_SECRET },
    });
    expect(listKeysRes.statusCode).toBe(200);
    const listedKeys = apiKeysListResponseSchema.parse(listKeysRes.json());
    expect(listedKeys).toHaveLength(1);
    expect(JSON.stringify(listKeysRes.json())).not.toContain(createdKey.apiKey);
    expect(JSON.stringify(listKeysRes.json())).not.toContain('keyHash');

    // Revoke API key
    const revokeRes = await app.inject({
      method: 'DELETE',
      url: `/v1/admin/api-keys/${createdKey.id}`,
      headers: { 'x-admin-secret': ADMIN_SECRET },
    });
    expect(revokeRes.statusCode).toBe(200);
    expect(apiKeyMetadataSchema.parse(revokeRes.json()).status).toBe('REVOKED');

    await app.close();
  });
});
