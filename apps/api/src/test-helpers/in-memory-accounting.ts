import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { BudgetPeriodType, UsageQuery } from '@modelrelay/contracts';
import { BudgetExceededError, ConflictError, ResourceNotFoundError } from '@modelrelay/core';
import type {
  AccountingRepository,
  BudgetPeriodRecord,
  BudgetReservationRecord,
  ReleaseAndRecordFailureInput,
  ReserveBudgetAtomicInput,
  SettleAndRecordUsageInput,
  TenantBudgetConfig,
  UsageRecordEntity,
} from '../repositories/accounting-repository.js';
import type { CreatePricingData, PricingRecord, PricingRepository } from '../services/pricing.js';
import type { InMemoryAuthRepository } from './in-memory-auth.js';

export class InMemoryAccountingRepository implements PricingRepository, AccountingRepository {
  public readonly pricing = new Map<string, PricingRecord>();
  public readonly tenantBudgets = new Map<string, TenantBudgetConfig>();
  public readonly periods = new Map<string, BudgetPeriodRecord>();
  public readonly reservations = new Map<string, BudgetReservationRecord>();
  public readonly usageRecords = new Map<string, UsageRecordEntity>();

  constructor(private readonly authRepo?: InMemoryAuthRepository) {}

  public linkTenant(tenantId: string): void {
    if (!this.tenantBudgets.has(tenantId)) {
      this.tenantBudgets.set(tenantId, {
        id: tenantId,
        dailyBudgetUsd: null,
        monthlyBudgetUsd: null,
      });
    }
  }

  public createNewActiveVersion(data: CreatePricingData): Promise<PricingRecord> {
    for (const existing of this.pricing.values()) {
      if (
        existing.providerId === data.providerId &&
        existing.modelId === data.modelId &&
        existing.version === data.version
      ) {
        return Promise.reject(
          new ConflictError(
            `Pricing version "${data.version}" already exists for ${data.providerId}/${data.modelId}`,
          ),
        );
      }
    }

    for (const [id, existing] of this.pricing.entries()) {
      if (
        existing.providerId === data.providerId &&
        existing.modelId === data.modelId &&
        existing.isActive
      ) {
        this.pricing.set(id, { ...existing, isActive: false });
      }
    }

    const record: PricingRecord = {
      id: `prc_${randomUUID().slice(0, 8)}`,
      providerId: data.providerId,
      modelId: data.modelId,
      inputPricePerMillion: data.inputPricePerMillion,
      outputPricePerMillion: data.outputPricePerMillion,
      currency: data.currency,
      version: data.version,
      effectiveAt: data.effectiveAt,
      isActive: true,
      createdAt: new Date(),
    };
    this.pricing.set(record.id, record);
    return Promise.resolve(record);
  }

  public listAll(): Promise<PricingRecord[]> {
    return Promise.resolve(Array.from(this.pricing.values()));
  }

  public findActive(providerId: string, modelId: string): Promise<PricingRecord | null> {
    for (const item of this.pricing.values()) {
      if (item.providerId === providerId && item.modelId === modelId && item.isActive) {
        return Promise.resolve(item);
      }
    }
    return Promise.resolve(null);
  }

  public findById(id: string): Promise<PricingRecord | null> {
    return Promise.resolve(this.pricing.get(id) ?? null);
  }

  public async getTenantBudgetConfig(tenantId: string): Promise<TenantBudgetConfig | null> {
    const existing = this.tenantBudgets.get(tenantId);
    if (existing) {
      return existing;
    }
    if (this.authRepo) {
      const tenant = await this.authRepo.findTenantById(tenantId);
      if (tenant) {
        const cfg: TenantBudgetConfig = {
          id: tenant.id,
          dailyBudgetUsd: null,
          monthlyBudgetUsd: null,
        };
        this.tenantBudgets.set(tenant.id, cfg);
        return cfg;
      }
    }
    return null;
  }

  public async updateTenantBudgets(
    tenantId: string,
    data: {
      dailyBudgetUsd?: Prisma.Decimal | null;
      monthlyBudgetUsd?: Prisma.Decimal | null;
    },
    periodBounds: { dailyStart: Date; monthlyStart: Date },
  ): Promise<TenantBudgetConfig | null> {
    const existing = await this.getTenantBudgetConfig(tenantId);
    if (!existing) {
      return null;
    }
    const updated: TenantBudgetConfig = {
      id: tenantId,
      dailyBudgetUsd:
        data.dailyBudgetUsd !== undefined ? data.dailyBudgetUsd : existing.dailyBudgetUsd,
      monthlyBudgetUsd:
        data.monthlyBudgetUsd !== undefined ? data.monthlyBudgetUsd : existing.monthlyBudgetUsd,
    };
    this.tenantBudgets.set(tenantId, updated);

    if (data.dailyBudgetUsd !== undefined && data.dailyBudgetUsd !== null) {
      const pKey = `${tenantId}:DAILY:${periodBounds.dailyStart.toISOString()}`;
      const period = this.periods.get(pKey);
      if (period) {
        this.periods.set(pKey, { ...period, limitAmount: data.dailyBudgetUsd });
      }
    }
    if (data.monthlyBudgetUsd !== undefined && data.monthlyBudgetUsd !== null) {
      const pKey = `${tenantId}:MONTHLY:${periodBounds.monthlyStart.toISOString()}`;
      const period = this.periods.get(pKey);
      if (period) {
        this.periods.set(pKey, { ...period, limitAmount: data.monthlyBudgetUsd });
      }
    }

    return updated;
  }

  public getBudgetPeriod(
    tenantId: string,
    periodType: BudgetPeriodType,
    periodStart: Date,
  ): Promise<BudgetPeriodRecord | null> {
    const key = `${tenantId}:${periodType}:${periodStart.toISOString()}`;
    return Promise.resolve(this.periods.get(key) ?? null);
  }

  private getOrCreatePeriod(
    tenantId: string,
    periodType: BudgetPeriodType,
    periodStart: Date,
    periodEnd: Date,
    limitAmount: Prisma.Decimal,
  ): BudgetPeriodRecord {
    const key = `${tenantId}:${periodType}:${periodStart.toISOString()}`;
    const existing = this.periods.get(key);
    if (existing) {
      const updated = { ...existing, limitAmount };
      this.periods.set(key, updated);
      return updated;
    }
    const created: BudgetPeriodRecord = {
      id: `per_${randomUUID().slice(0, 8)}`,
      tenantId,
      periodType,
      periodStart,
      periodEnd,
      limitAmount,
      spentAmount: new Prisma.Decimal(0),
      reservedAmount: new Prisma.Decimal(0),
    };
    this.periods.set(key, created);
    return created;
  }

  private findPeriodById(periodId: string): [string, BudgetPeriodRecord] | null {
    for (const entry of this.periods.entries()) {
      if (entry[1].id === periodId) {
        return entry;
      }
    }
    return null;
  }

  public reserveBudgetAtomic(input: ReserveBudgetAtomicInput): Promise<BudgetReservationRecord> {
    const existing = this.reservations.get(input.requestId);
    if (existing) {
      return Promise.resolve(existing);
    }

    // Check both periods BEFORE mutating either (simulating atomic transaction rollback)
    const dailyPeriod = input.dailyPeriod
      ? this.getOrCreatePeriod(
          input.tenantId,
          'DAILY',
          input.dailyPeriod.periodStart,
          input.dailyPeriod.periodEnd,
          input.dailyPeriod.limitAmount,
        )
      : null;

    const monthlyPeriod = input.monthlyPeriod
      ? this.getOrCreatePeriod(
          input.tenantId,
          'MONTHLY',
          input.monthlyPeriod.periodStart,
          input.monthlyPeriod.periodEnd,
          input.monthlyPeriod.limitAmount,
        )
      : null;

    if (dailyPeriod) {
      const projected = dailyPeriod.spentAmount
        .add(dailyPeriod.reservedAmount)
        .add(input.reservedAmount);
      if (projected.gt(dailyPeriod.limitAmount)) {
        return Promise.reject(
          new BudgetExceededError('Daily tenant budget limit would be exceeded'),
        );
      }
    }

    if (monthlyPeriod) {
      const projected = monthlyPeriod.spentAmount
        .add(monthlyPeriod.reservedAmount)
        .add(input.reservedAmount);
      if (projected.gt(monthlyPeriod.limitAmount)) {
        return Promise.reject(
          new BudgetExceededError('Monthly tenant budget limit would be exceeded'),
        );
      }
    }

    if (dailyPeriod) {
      const key = `${input.tenantId}:DAILY:${dailyPeriod.periodStart.toISOString()}`;
      this.periods.set(key, {
        ...dailyPeriod,
        reservedAmount: dailyPeriod.reservedAmount.add(input.reservedAmount),
      });
    }

    if (monthlyPeriod) {
      const key = `${input.tenantId}:MONTHLY:${monthlyPeriod.periodStart.toISOString()}`;
      this.periods.set(key, {
        ...monthlyPeriod,
        reservedAmount: monthlyPeriod.reservedAmount.add(input.reservedAmount),
      });
    }

    const reservation: BudgetReservationRecord = {
      id: `res_${randomUUID().slice(0, 8)}`,
      requestId: input.requestId,
      tenantId: input.tenantId,
      apiKeyId: input.apiKeyId,
      dailyBudgetPeriodId: dailyPeriod?.id ?? null,
      monthlyBudgetPeriodId: monthlyPeriod?.id ?? null,
      pricingId: input.pricingId,
      pricingVersion: input.pricingVersion,
      estimatedInputTokens: input.estimatedInputTokens,
      maximumOutputTokens: input.maximumOutputTokens,
      reservedAmount: input.reservedAmount,
      actualCost: null,
      status: 'RESERVED',
      expiresAt: input.expiresAt,
      settledAt: null,
      releasedAt: null,
      createdAt: new Date(),
    };
    this.reservations.set(input.requestId, reservation);
    return Promise.resolve(reservation);
  }

  public settleReservationAndRecordUsage(
    input: SettleAndRecordUsageInput,
  ): Promise<{ reservation: BudgetReservationRecord | null; usage: UsageRecordEntity }> {
    let reservation: BudgetReservationRecord | null = null;
    if (input.reservationId) {
      for (const [reqId, res] of this.reservations.entries()) {
        if (res.id === input.reservationId) {
          if (res.status === 'RESERVED') {
            if (input.usageSource === 'REPORTED' && input.costAmount !== null) {
              const settled: BudgetReservationRecord = {
                ...res,
                status: 'SETTLED',
                actualCost: input.costAmount,
                settledAt: new Date(),
              };
              this.reservations.set(reqId, settled);
              reservation = settled;

              for (const pId of [res.dailyBudgetPeriodId, res.monthlyBudgetPeriodId]) {
                if (pId) {
                  const found = this.findPeriodById(pId);
                  if (found) {
                    const [pKey, pVal] = found;
                    this.periods.set(pKey, {
                      ...pVal,
                      reservedAmount: Prisma.Decimal.max(
                        new Prisma.Decimal(0),
                        pVal.reservedAmount.sub(res.reservedAmount),
                      ),
                      spentAmount: pVal.spentAmount.add(input.costAmount),
                    });
                  }
                }
              }
            } else {
              const recon: BudgetReservationRecord = {
                ...res,
                status: 'RECONCILIATION_REQUIRED',
              };
              this.reservations.set(reqId, recon);
              reservation = recon;
            }
          } else {
            reservation = res;
          }
          break;
        }
      }
      if (!reservation) {
        return Promise.reject(
          new ResourceNotFoundError(`Reservation "${input.reservationId}" not found`),
        );
      }
    }

    const existingUsage = this.usageRecords.get(input.requestId);
    const usage: UsageRecordEntity = existingUsage ?? {
      id: `usg_${randomUUID().slice(0, 8)}`,
      requestId: input.requestId,
      tenantId: input.tenantId,
      apiKeyId: input.apiKeyId,
      providerId: input.providerId,
      modelId: input.modelId,
      requestedModelAlias: input.requestedModelAlias ?? null,
      attemptCount: input.attemptCount ?? 1,
      fallbackUsed: input.fallbackUsed ?? false,
      traceId: input.traceId ?? null,
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      totalTokens: input.totalTokens,
      usageSource: input.usageSource,
      costAmount: input.costAmount,
      currency: input.currency,
      pricingId: input.pricingId,
      pricingVersion: input.pricingVersion,
      latencyMs: input.latencyMs,
      status: 'SUCCEEDED',
      errorCode: null,
      createdAt: new Date(),
    };
    this.usageRecords.set(input.requestId, usage);

    return Promise.resolve({ reservation, usage });
  }

  public releaseReservationAndRecordFailure(
    input: ReleaseAndRecordFailureInput,
  ): Promise<{ reservation: BudgetReservationRecord | null; usage: UsageRecordEntity }> {
    let reservation: BudgetReservationRecord | null = null;
    if (input.reservationId) {
      for (const [reqId, res] of this.reservations.entries()) {
        if (res.id === input.reservationId) {
          if (res.status === 'RESERVED') {
            const released: BudgetReservationRecord = {
              ...res,
              status: 'RELEASED',
              releasedAt: new Date(),
            };
            this.reservations.set(reqId, released);
            reservation = released;

            for (const pId of [res.dailyBudgetPeriodId, res.monthlyBudgetPeriodId]) {
              if (pId) {
                const found = this.findPeriodById(pId);
                if (found) {
                  const [pKey, pVal] = found;
                  this.periods.set(pKey, {
                    ...pVal,
                    reservedAmount: Prisma.Decimal.max(
                      new Prisma.Decimal(0),
                      pVal.reservedAmount.sub(res.reservedAmount),
                    ),
                  });
                }
              }
            }
          } else {
            reservation = res;
          }
          break;
        }
      }
    }

    const existingUsage = this.usageRecords.get(input.requestId);
    const usage: UsageRecordEntity = existingUsage ?? {
      id: `usg_${randomUUID().slice(0, 8)}`,
      requestId: input.requestId,
      tenantId: input.tenantId,
      apiKeyId: input.apiKeyId,
      providerId: input.providerId,
      modelId: input.modelId,
      requestedModelAlias: input.requestedModelAlias ?? null,
      attemptCount: input.attemptCount ?? 1,
      fallbackUsed: input.fallbackUsed ?? false,
      traceId: input.traceId ?? null,
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      usageSource: 'UNKNOWN',
      costAmount: null,
      currency: 'USD',
      pricingId: input.pricingId,
      pricingVersion: input.pricingVersion,
      latencyMs: input.latencyMs,
      status: 'FAILED',
      errorCode: input.errorCode,
      createdAt: new Date(),
    };
    this.usageRecords.set(input.requestId, usage);

    return Promise.resolve({ reservation, usage });
  }

  public expireDueReservations(now: Date): Promise<number> {
    let count = 0;
    for (const [reqId, res] of this.reservations.entries()) {
      if (res.status === 'RESERVED' && res.expiresAt.getTime() <= now.getTime()) {
        this.reservations.set(reqId, { ...res, status: 'EXPIRED', releasedAt: now });
        for (const pId of [res.dailyBudgetPeriodId, res.monthlyBudgetPeriodId]) {
          if (pId) {
            const found = this.findPeriodById(pId);
            if (found) {
              const [pKey, pVal] = found;
              this.periods.set(pKey, {
                ...pVal,
                reservedAmount: Prisma.Decimal.max(
                  new Prisma.Decimal(0),
                  pVal.reservedAmount.sub(res.reservedAmount),
                ),
              });
            }
          }
        }
        count += 1;
      }
    }
    return Promise.resolve(count);
  }

  public findReservationByRequestId(requestId: string): Promise<BudgetReservationRecord | null> {
    return Promise.resolve(this.reservations.get(requestId) ?? null);
  }

  public listUsageRecords(
    tenantId: string,
    query: UsageQuery,
  ): Promise<{ items: UsageRecordEntity[]; total: number }> {
    const filtered = Array.from(this.usageRecords.values()).filter((r) => {
      if (r.tenantId !== tenantId) return false;
      if (query.provider && r.providerId !== query.provider) return false;
      if (query.model && r.modelId !== query.model) return false;
      if (query.status && r.status !== query.status) return false;
      if (query.from && r.createdAt.getTime() < new Date(query.from).getTime()) return false;
      if (query.to && r.createdAt.getTime() > new Date(query.to).getTime()) return false;
      return true;
    });

    const start = (query.page - 1) * query.pageSize;
    return Promise.resolve({
      items: filtered.slice(start, start + query.pageSize),
      total: filtered.length,
    });
  }

  public listUsageRecordsInRange(
    tenantId: string,
    from: Date,
    to: Date,
  ): Promise<UsageRecordEntity[]> {
    return Promise.resolve(
      Array.from(this.usageRecords.values()).filter(
        (r) =>
          r.tenantId === tenantId &&
          r.createdAt.getTime() >= from.getTime() &&
          r.createdAt.getTime() < to.getTime(),
      ),
    );
  }
}
