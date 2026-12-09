import { InvalidApiKeyError, TenantSuspendedError } from '@modelrelay/core';
import { describe, expect, it } from 'vitest';
import { InMemoryAuthRepository } from '../test-helpers/in-memory-auth.js';
import {
  ApiKeyService,
  generateApiKeyMaterial,
  hashApiKeySecret,
  parseApiKeyToken,
  verifyApiKeySecret,
} from './api-keys.js';

describe('ApiKeyService', () => {
  it('generates mr_live_ keys with 256-bit random secret entropy and SHA-256 hash', () => {
    const material = generateApiKeyMaterial();
    expect(material.keyPrefix).toMatch(/^mr_live_[0-9a-f]{12}$/);
    expect(material.fullKey).toMatch(/^mr_live_[0-9a-f]{12}\.[0-9a-f]{64}$/);
    expect(material.keyHash).toHaveLength(64);
    expect(material.fullKey).not.toBe(material.keyHash);

    const parsed = parseApiKeyToken(material.fullKey);
    expect(parsed).not.toBeNull();
    expect(parsed?.keyPrefix).toBe(material.keyPrefix);
    expect(parsed?.secret).toHaveLength(64);
    expect(hashApiKeySecret(parsed?.secret ?? '')).toBe(material.keyHash);
    expect(verifyApiKeySecret(parsed?.secret ?? '', material.keyHash)).toBe(true);
    expect(verifyApiKeySecret('0'.repeat(64), material.keyHash)).toBe(false);
  });

  it('persists only keyHash and returns the raw apiKey only at creation time', async () => {
    const repo = new InMemoryAuthRepository();
    const tenant = await repo.createTenant({
      name: 'Acme',
      slug: 'acme',
      requestsPerMinute: 600,
    });
    const service = new ApiKeyService(repo, 60);

    const created = await service.createApiKey(tenant.id, { name: 'Primary Key' });
    expect(created.apiKey).toMatch(/^mr_live_/);
    expect(created.prefix).toBe(created.apiKey.split('.')[0]);

    const stored = Array.from(repo.apiKeys.values())[0];
    expect(stored).toBeDefined();
    expect(stored?.keyHash).not.toBe(created.apiKey);
    expect(stored?.keyHash).not.toContain(created.apiKey.split('.')[1] ?? '');

    const listed = await service.listApiKeys(tenant.id);
    expect(listed).toHaveLength(1);
    expect(JSON.stringify(listed[0])).not.toContain(created.apiKey);
    expect(JSON.stringify(listed[0])).not.toContain(stored?.keyHash ?? '');
  });

  it('authenticates valid keys and rejects malformed, invalid, revoked, expired, or suspended-tenant keys', async () => {
    const repo = new InMemoryAuthRepository();
    const tenant = await repo.createTenant({
      name: 'Acme',
      slug: 'acme',
      requestsPerMinute: 500,
    });
    const service = new ApiKeyService(repo, 60);

    const created = await service.createApiKey(tenant.id, {
      name: 'Backend',
      requestsPerMinute: 120,
    });

    const context = await service.authenticate(created.apiKey);
    expect(context).toEqual({
      tenantId: tenant.id,
      tenantSlug: 'acme',
      tenantName: 'Acme',
      apiKeyId: created.id,
      effectiveApiKeyRpm: 120,
      effectiveTenantRpm: 500,
    });

    await expect(service.authenticate('not-a-valid-key')).rejects.toBeInstanceOf(
      InvalidApiKeyError,
    );
    await expect(
      service.authenticate(`${created.prefix}.${'a'.repeat(64)}`),
    ).rejects.toBeInstanceOf(InvalidApiKeyError);

    // Suspended tenant
    await repo.updateTenant(tenant.id, { status: 'SUSPENDED' });
    await expect(service.authenticate(created.apiKey)).rejects.toBeInstanceOf(TenantSuspendedError);

    // Reactivate tenant, then revoke key
    await repo.updateTenant(tenant.id, { status: 'ACTIVE' });
    await service.revokeApiKey(created.id);
    await expect(service.authenticate(created.apiKey)).rejects.toBeInstanceOf(InvalidApiKeyError);

    // Expired key
    const expiredKey = await service.createApiKey(tenant.id, {
      name: 'Expired',
      expiresAt: new Date(Date.now() - 10_000).toISOString(),
    });
    await expect(service.authenticate(expiredKey.apiKey)).rejects.toBeInstanceOf(
      InvalidApiKeyError,
    );
  });
});
