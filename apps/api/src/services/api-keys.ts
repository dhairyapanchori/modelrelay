import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type {
  ApiKeyMetadata,
  CreateApiKeyRequest,
  CreateApiKeyResponse,
} from '@modelrelay/contracts';
import { InvalidApiKeyError, ResourceNotFoundError, TenantSuspendedError } from '@modelrelay/core';
import type { ApiKeyRecord, AuthRepository } from '../repositories/auth-repository.js';

const KEY_PREFIX_PATTERN = /^mr_live_[0-9a-f]{12}$/;
const KEY_SECRET_PATTERN = /^[0-9a-f]{64}$/;

export interface GeneratedApiKeyMaterial {
  fullKey: string;
  keyPrefix: string;
  keyHash: string;
}

export interface ParsedApiKeyToken {
  keyPrefix: string;
  secret: string;
}

export interface AuthenticatedKeyContext {
  tenantId: string;
  tenantSlug: string;
  tenantName: string;
  apiKeyId: string;
  effectiveApiKeyRpm: number;
  effectiveTenantRpm: number;
}

export function hashApiKeySecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

export function generateApiKeyMaterial(): GeneratedApiKeyMaterial {
  const keyPrefix = `mr_live_${randomBytes(6).toString('hex')}`;
  const secret = randomBytes(32).toString('hex');
  return {
    fullKey: `${keyPrefix}.${secret}`,
    keyPrefix,
    keyHash: hashApiKeySecret(secret),
  };
}

export function parseApiKeyToken(token: string): ParsedApiKeyToken | null {
  const dotIndex = token.indexOf('.');
  if (dotIndex <= 0 || dotIndex !== token.lastIndexOf('.')) {
    return null;
  }

  const keyPrefix = token.slice(0, dotIndex);
  const secret = token.slice(dotIndex + 1);
  if (!KEY_PREFIX_PATTERN.test(keyPrefix) || !KEY_SECRET_PATTERN.test(secret)) {
    return null;
  }

  return { keyPrefix, secret };
}

export function verifyApiKeySecret(secret: string, expectedHashHex: string): boolean {
  const actualHashHex = hashApiKeySecret(secret);
  const actualBuf = Buffer.from(actualHashHex, 'hex');
  const expectedBuf = Buffer.from(expectedHashHex, 'hex');
  if (actualBuf.length === 0 || actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

function toApiKeyMetadata(record: ApiKeyRecord): ApiKeyMetadata {
  return {
    id: record.id,
    tenantId: record.tenantId,
    name: record.name,
    keyPrefix: record.keyPrefix,
    status: record.status,
    requestsPerMinute: record.requestsPerMinute,
    expiresAt: record.expiresAt ? record.expiresAt.toISOString() : null,
    lastUsedAt: record.lastUsedAt ? record.lastUsedAt.toISOString() : null,
    createdAt: record.createdAt.toISOString(),
    revokedAt: record.revokedAt ? record.revokedAt.toISOString() : null,
  };
}

export class ApiKeyService {
  constructor(
    private readonly repository: AuthRepository,
    private readonly defaultApiKeyRpm: number,
  ) {}

  public async createApiKey(
    tenantId: string,
    input: CreateApiKeyRequest,
  ): Promise<CreateApiKeyResponse> {
    const tenant = await this.repository.findTenantById(tenantId);
    if (!tenant) {
      throw new ResourceNotFoundError(`Tenant "${tenantId}" not found`);
    }

    const material = generateApiKeyMaterial();
    const effectiveRpm = input.requestsPerMinute ?? this.defaultApiKeyRpm;
    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;

    const record = await this.repository.createApiKey({
      tenantId: tenant.id,
      name: input.name,
      keyPrefix: material.keyPrefix,
      keyHash: material.keyHash,
      requestsPerMinute: input.requestsPerMinute ?? null,
      expiresAt,
    });

    return {
      id: record.id,
      tenantId: record.tenantId,
      name: record.name,
      apiKey: material.fullKey,
      prefix: record.keyPrefix,
      status: record.status,
      requestsPerMinute: effectiveRpm,
      expiresAt: record.expiresAt ? record.expiresAt.toISOString() : null,
      createdAt: record.createdAt.toISOString(),
    };
  }

  public async listApiKeys(tenantId: string): Promise<ApiKeyMetadata[]> {
    const tenant = await this.repository.findTenantById(tenantId);
    if (!tenant) {
      throw new ResourceNotFoundError(`Tenant "${tenantId}" not found`);
    }

    const records = await this.repository.listApiKeysByTenant(tenantId);
    return records.map(toApiKeyMetadata);
  }

  public async revokeApiKey(apiKeyId: string): Promise<ApiKeyMetadata> {
    const record = await this.repository.revokeApiKey(apiKeyId, new Date());
    if (!record) {
      throw new ResourceNotFoundError(`API key "${apiKeyId}" not found`);
    }
    return toApiKeyMetadata(record);
  }

  public async authenticate(token: string, now = new Date()): Promise<AuthenticatedKeyContext> {
    const parsed = parseApiKeyToken(token);
    if (!parsed) {
      throw new InvalidApiKeyError();
    }

    const record = await this.repository.findApiKeyByPrefix(parsed.keyPrefix);
    if (!record) {
      throw new InvalidApiKeyError();
    }

    if (!verifyApiKeySecret(parsed.secret, record.keyHash)) {
      throw new InvalidApiKeyError();
    }

    if (record.status !== 'ACTIVE') {
      throw new InvalidApiKeyError();
    }

    if (record.expiresAt && record.expiresAt.getTime() <= now.getTime()) {
      throw new InvalidApiKeyError();
    }

    if (record.tenant.status !== 'ACTIVE') {
      throw new TenantSuspendedError();
    }

    void this.repository.touchApiKeyLastUsed(record.id, now).catch(() => undefined);

    return {
      tenantId: record.tenant.id,
      tenantSlug: record.tenant.slug,
      tenantName: record.tenant.name,
      apiKeyId: record.id,
      effectiveApiKeyRpm: record.requestsPerMinute ?? this.defaultApiKeyRpm,
      effectiveTenantRpm: record.tenant.requestsPerMinute,
    };
  }
}
