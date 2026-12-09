import { randomUUID } from 'node:crypto';
import { ConflictError } from '@modelrelay/core';
import type {
  ApiKeyRecord,
  ApiKeyWithTenantRecord,
  AuthRepository,
  CreateApiKeyData,
  CreateTenantData,
  TenantRecord,
  UpdateTenantData,
} from '../repositories/auth-repository.js';
import type {
  RateLimitCheckInput,
  RateLimitDecision,
  RateLimiter,
} from '../services/rate-limiter.js';

export class InMemoryAuthRepository implements AuthRepository {
  public readonly tenants = new Map<string, TenantRecord>();
  public readonly apiKeys = new Map<string, ApiKeyRecord>();

  public createTenant(data: CreateTenantData): Promise<TenantRecord> {
    for (const existing of this.tenants.values()) {
      if (existing.slug === data.slug) {
        return Promise.reject(new ConflictError(`Tenant with slug "${data.slug}" already exists`));
      }
    }

    const now = new Date();
    const record: TenantRecord = {
      id: `ten_${randomUUID().slice(0, 8)}`,
      name: data.name,
      slug: data.slug,
      status: 'ACTIVE',
      requestsPerMinute: data.requestsPerMinute,
      createdAt: now,
      updatedAt: now,
    };
    this.tenants.set(record.id, record);
    return Promise.resolve(record);
  }

  public listTenants(): Promise<TenantRecord[]> {
    return Promise.resolve(Array.from(this.tenants.values()));
  }

  public findTenantById(id: string): Promise<TenantRecord | null> {
    return Promise.resolve(this.tenants.get(id) ?? null);
  }

  public updateTenant(id: string, data: UpdateTenantData): Promise<TenantRecord | null> {
    const existing = this.tenants.get(id);
    if (!existing) {
      return Promise.resolve(null);
    }
    const updated: TenantRecord = {
      ...existing,
      ...(data.name !== undefined ? { name: data.name } : {}),
      ...(data.requestsPerMinute !== undefined
        ? { requestsPerMinute: data.requestsPerMinute }
        : {}),
      ...(data.status !== undefined ? { status: data.status } : {}),
      updatedAt: new Date(),
    };
    this.tenants.set(id, updated);
    return Promise.resolve(updated);
  }

  public createApiKey(data: CreateApiKeyData): Promise<ApiKeyRecord> {
    const record: ApiKeyRecord = {
      id: `key_${randomUUID().slice(0, 8)}`,
      tenantId: data.tenantId,
      name: data.name,
      keyPrefix: data.keyPrefix,
      keyHash: data.keyHash,
      status: 'ACTIVE',
      requestsPerMinute: data.requestsPerMinute,
      expiresAt: data.expiresAt,
      lastUsedAt: null,
      createdAt: new Date(),
      revokedAt: null,
    };
    this.apiKeys.set(record.id, record);
    return Promise.resolve(record);
  }

  public listApiKeysByTenant(tenantId: string): Promise<ApiKeyRecord[]> {
    return Promise.resolve(
      Array.from(this.apiKeys.values()).filter((k) => k.tenantId === tenantId),
    );
  }

  public findApiKeyByPrefix(keyPrefix: string): Promise<ApiKeyWithTenantRecord | null> {
    for (const key of this.apiKeys.values()) {
      if (key.keyPrefix === keyPrefix) {
        const tenant = this.tenants.get(key.tenantId);
        if (!tenant) {
          return Promise.resolve(null);
        }
        return Promise.resolve({ ...key, tenant });
      }
    }
    return Promise.resolve(null);
  }

  public revokeApiKey(id: string, revokedAt: Date): Promise<ApiKeyRecord | null> {
    const existing = this.apiKeys.get(id);
    if (!existing) {
      return Promise.resolve(null);
    }
    const updated: ApiKeyRecord = {
      ...existing,
      status: 'REVOKED',
      revokedAt,
    };
    this.apiKeys.set(id, updated);
    return Promise.resolve(updated);
  }

  public touchApiKeyLastUsed(id: string, usedAt: Date): Promise<void> {
    const existing = this.apiKeys.get(id);
    if (existing) {
      this.apiKeys.set(id, { ...existing, lastUsedAt: usedAt });
    }
    return Promise.resolve();
  }
}

export class FakeRateLimiter implements RateLimiter {
  private readonly tenantCounts = new Map<string, number>();
  private readonly keyCounts = new Map<string, number>();

  public checkAndConsume(input: RateLimitCheckInput): Promise<RateLimitDecision> {
    const tCount = this.tenantCounts.get(input.tenantId) ?? 0;
    const kCount = this.keyCounts.get(input.apiKeyId) ?? 0;

    if (tCount >= input.tenantLimit) {
      return Promise.resolve({
        allowed: false,
        exceededDimension: 'tenant',
        limit: input.tenantLimit,
        remaining: 0,
        resetSeconds: 60,
        retryAfterSeconds: 60,
        headers: {
          'RateLimit-Limit': String(input.tenantLimit),
          'RateLimit-Remaining': '0',
          'RateLimit-Reset': '60',
          'Retry-After': '60',
        },
      });
    }

    if (kCount >= input.apiKeyLimit) {
      return Promise.resolve({
        allowed: false,
        exceededDimension: 'key',
        limit: input.apiKeyLimit,
        remaining: 0,
        resetSeconds: 60,
        retryAfterSeconds: 60,
        headers: {
          'RateLimit-Limit': String(input.apiKeyLimit),
          'RateLimit-Remaining': '0',
          'RateLimit-Reset': '60',
          'Retry-After': '60',
        },
      });
    }

    const newT = tCount + 1;
    const newK = kCount + 1;
    this.tenantCounts.set(input.tenantId, newT);
    this.keyCounts.set(input.apiKeyId, newK);

    const remaining = Math.min(input.tenantLimit - newT, input.apiKeyLimit - newK);
    const limit = Math.min(input.tenantLimit, input.apiKeyLimit);

    return Promise.resolve({
      allowed: true,
      limit,
      remaining,
      resetSeconds: 60,
      retryAfterSeconds: 0,
      headers: {
        'RateLimit-Limit': String(limit),
        'RateLimit-Remaining': String(remaining),
        'RateLimit-Reset': '60',
      },
    });
  }
}
