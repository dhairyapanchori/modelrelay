import type {
  CreateTenantRequest,
  TenantResponse,
  UpdateTenantRequest,
} from '@modelrelay/contracts';
import { ResourceNotFoundError } from '@modelrelay/core';
import type { AuthRepository, TenantRecord } from '../repositories/auth-repository.js';

function toTenantResponse(record: TenantRecord): TenantResponse {
  return {
    id: record.id,
    name: record.name,
    slug: record.slug,
    status: record.status,
    requestsPerMinute: record.requestsPerMinute,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export class TenantService {
  constructor(
    private readonly repository: AuthRepository,
    private readonly defaultTenantRpm: number,
  ) {}

  public async createTenant(input: CreateTenantRequest): Promise<TenantResponse> {
    const record = await this.repository.createTenant({
      name: input.name,
      slug: input.slug,
      requestsPerMinute: input.requestsPerMinute ?? this.defaultTenantRpm,
    });
    return toTenantResponse(record);
  }

  public async listTenants(): Promise<TenantResponse[]> {
    const records = await this.repository.listTenants();
    return records.map(toTenantResponse);
  }

  public async updateTenant(tenantId: string, input: UpdateTenantRequest): Promise<TenantResponse> {
    const record = await this.repository.updateTenant(tenantId, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.requestsPerMinute !== undefined
        ? { requestsPerMinute: input.requestsPerMinute }
        : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
    });

    if (!record) {
      throw new ResourceNotFoundError(`Tenant "${tenantId}" not found`);
    }
    return toTenantResponse(record);
  }
}
