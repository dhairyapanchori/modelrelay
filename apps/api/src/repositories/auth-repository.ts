import { Prisma, type PrismaClient } from '@prisma/client';
import type { ApiKeyStatus, TenantStatus } from '@modelrelay/contracts';
import { ConflictError } from '@modelrelay/core';

export interface TenantRecord {
  id: string;
  name: string;
  slug: string;
  status: TenantStatus;
  requestsPerMinute: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ApiKeyRecord {
  id: string;
  tenantId: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  status: ApiKeyStatus;
  requestsPerMinute: number | null;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
  revokedAt: Date | null;
}

export interface ApiKeyWithTenantRecord extends ApiKeyRecord {
  tenant: TenantRecord;
}

export interface CreateTenantData {
  name: string;
  slug: string;
  requestsPerMinute: number;
}

export interface UpdateTenantData {
  name?: string;
  requestsPerMinute?: number;
  status?: TenantStatus;
}

export interface CreateApiKeyData {
  tenantId: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  requestsPerMinute: number | null;
  expiresAt: Date | null;
}

export interface AuthRepository {
  createTenant(data: CreateTenantData): Promise<TenantRecord>;
  listTenants(): Promise<TenantRecord[]>;
  findTenantById(id: string): Promise<TenantRecord | null>;
  updateTenant(id: string, data: UpdateTenantData): Promise<TenantRecord | null>;

  createApiKey(data: CreateApiKeyData): Promise<ApiKeyRecord>;
  listApiKeysByTenant(tenantId: string): Promise<ApiKeyRecord[]>;
  findApiKeyByPrefix(keyPrefix: string): Promise<ApiKeyWithTenantRecord | null>;
  revokeApiKey(id: string, revokedAt: Date): Promise<ApiKeyRecord | null>;
  touchApiKeyLastUsed(id: string, usedAt: Date): Promise<void>;
}

export class PrismaAuthRepository implements AuthRepository {
  constructor(private readonly prisma: PrismaClient) {}

  public async createTenant(data: CreateTenantData): Promise<TenantRecord> {
    try {
      return await this.prisma.tenant.create({ data });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictError(`Tenant with slug "${data.slug}" already exists`);
      }
      throw error;
    }
  }

  public async listTenants(): Promise<TenantRecord[]> {
    return this.prisma.tenant.findMany({
      orderBy: { createdAt: 'desc' },
    });
  }

  public async findTenantById(id: string): Promise<TenantRecord | null> {
    return this.prisma.tenant.findUnique({ where: { id } });
  }

  public async updateTenant(id: string, data: UpdateTenantData): Promise<TenantRecord | null> {
    try {
      return await this.prisma.tenant.update({
        where: { id },
        data,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        return null;
      }
      throw error;
    }
  }

  public async createApiKey(data: CreateApiKeyData): Promise<ApiKeyRecord> {
    return this.prisma.apiKey.create({ data });
  }

  public async listApiKeysByTenant(tenantId: string): Promise<ApiKeyRecord[]> {
    return this.prisma.apiKey.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });
  }

  public async findApiKeyByPrefix(keyPrefix: string): Promise<ApiKeyWithTenantRecord | null> {
    return this.prisma.apiKey.findUnique({
      where: { keyPrefix },
      include: { tenant: true },
    });
  }

  public async revokeApiKey(id: string, revokedAt: Date): Promise<ApiKeyRecord | null> {
    try {
      return await this.prisma.apiKey.update({
        where: { id },
        data: {
          status: 'REVOKED',
          revokedAt,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        return null;
      }
      throw error;
    }
  }

  public async touchApiKeyLastUsed(id: string, usedAt: Date): Promise<void> {
    await this.prisma.apiKey.update({
      where: { id },
      data: { lastUsedAt: usedAt },
    });
  }
}
