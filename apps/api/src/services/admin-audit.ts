import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import type {
  AdminAuditLogItem,
  AdminAuditLogsQuery,
  AdminAuditLogsResponse,
} from '@modelrelay/contracts';

export interface RecordAdminAuditInput {
  action: string;
  actor: string;
  resourceType?: string | null;
  resourceId?: string | null;
  requestId?: string | null;
  traceId?: string | null;
  outcome: 'SUCCEEDED' | 'FAILED';
  metadata?: Record<string, unknown> | null;
}

export interface AdminAuditRepository {
  record(input: RecordAdminAuditInput): Promise<void>;
  list(query: AdminAuditLogsQuery): Promise<AdminAuditLogsResponse>;
}

export class PrismaAdminAuditRepository implements AdminAuditRepository {
  constructor(private readonly prisma: PrismaClient) {}

  public async record(input: RecordAdminAuditInput): Promise<void> {
    await this.prisma.adminAuditLog.create({
      data: {
        action: input.action,
        actor: input.actor,
        resourceType: input.resourceType ?? null,
        resourceId: input.resourceId ?? null,
        requestId: input.requestId ?? null,
        traceId: input.traceId ?? null,
        outcome: input.outcome,
        ...(input.metadata ? { metadata: input.metadata as Prisma.InputJsonValue } : {}),
      },
    });
  }

  public async list(query: AdminAuditLogsQuery): Promise<AdminAuditLogsResponse> {
    const where: Prisma.AdminAuditLogWhereInput = {};
    if (query.action) {
      where.action = query.action;
    }
    if (query.outcome) {
      where.outcome = query.outcome;
    }

    const skip = (query.page - 1) * query.pageSize;
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.adminAuditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.pageSize,
      }),
      this.prisma.adminAuditLog.count({ where }),
    ]);

    return {
      data: rows.map((row) => ({
        id: row.id,
        action: row.action,
        actor: row.actor,
        resourceType: row.resourceType,
        resourceId: row.resourceId,
        requestId: row.requestId,
        traceId: row.traceId,
        outcome: row.outcome === 'FAILED' ? 'FAILED' : 'SUCCEEDED',
        metadata:
          row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
            ? (row.metadata as Record<string, unknown>)
            : null,
        createdAt: row.createdAt.toISOString(),
      })),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
      },
    };
  }
}

export class InMemoryAdminAuditRepository implements AdminAuditRepository {
  public readonly entries: AdminAuditLogItem[] = [];

  public record(input: RecordAdminAuditInput): Promise<void> {
    this.entries.push({
      id: randomUUID(),
      action: input.action,
      actor: input.actor,
      resourceType: input.resourceType ?? null,
      resourceId: input.resourceId ?? null,
      requestId: input.requestId ?? null,
      traceId: input.traceId ?? null,
      outcome: input.outcome,
      metadata: input.metadata ?? null,
      createdAt: new Date().toISOString(),
    });
    return Promise.resolve();
  }

  public list(query: AdminAuditLogsQuery): Promise<AdminAuditLogsResponse> {
    let filtered = [...this.entries];
    if (query.action) {
      filtered = filtered.filter((e) => e.action === query.action);
    }
    if (query.outcome) {
      filtered = filtered.filter((e) => e.outcome === query.outcome);
    }
    filtered.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const total = filtered.length;
    const start = (query.page - 1) * query.pageSize;
    return Promise.resolve({
      data: filtered.slice(start, start + query.pageSize),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
      },
    });
  }
}

export class AdminAuditService {
  constructor(private readonly repo: AdminAuditRepository) {}

  public async log(input: RecordAdminAuditInput): Promise<void> {
    try {
      await this.repo.record(input);
    } catch {
      // Audit logging must not crash callers on transient DB failure
    }
  }

  public async list(query: AdminAuditLogsQuery): Promise<AdminAuditLogsResponse> {
    return this.repo.list(query);
  }
}
