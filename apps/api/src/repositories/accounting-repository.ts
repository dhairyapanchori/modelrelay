import { Prisma, type PrismaClient } from '@prisma/client';
import type {
  BudgetPeriodType,
  ReservationStatus,
  UsageQuery,
  UsageSource,
  UsageStatus,
} from '@modelrelay/contracts';
import { BudgetExceededError, ResourceNotFoundError } from '@modelrelay/core';

export interface TenantBudgetConfig {
  id: string;
  dailyBudgetUsd: Prisma.Decimal | null;
  monthlyBudgetUsd: Prisma.Decimal | null;
}

export interface BudgetPeriodRecord {
  id: string;
  tenantId: string;
  periodType: BudgetPeriodType;
  periodStart: Date;
  periodEnd: Date;
  limitAmount: Prisma.Decimal;
  spentAmount: Prisma.Decimal;
  reservedAmount: Prisma.Decimal;
}

export interface BudgetReservationRecord {
  id: string;
  requestId: string;
  tenantId: string;
  apiKeyId: string;
  dailyBudgetPeriodId: string | null;
  monthlyBudgetPeriodId: string | null;
  pricingId: string | null;
  pricingVersion: string | null;
  estimatedInputTokens: number;
  maximumOutputTokens: number;
  reservedAmount: Prisma.Decimal;
  actualCost: Prisma.Decimal | null;
  status: ReservationStatus;
  expiresAt: Date;
  settledAt: Date | null;
  releasedAt: Date | null;
  createdAt: Date;
}

export interface UsageRecordEntity {
  id: string;
  requestId: string;
  tenantId: string;
  apiKeyId: string;
  providerId: string;
  modelId: string;
  requestedModelAlias: string | null;
  attemptCount: number;
  fallbackUsed: boolean;
  traceId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  usageSource: UsageSource;
  costAmount: Prisma.Decimal | null;
  currency: string;
  pricingId: string | null;
  pricingVersion: string | null;
  latencyMs: number;
  status: UsageStatus;
  errorCode: string | null;
  createdAt: Date;
}

export interface ReserveBudgetAtomicInput {
  requestId: string;
  tenantId: string;
  apiKeyId: string;
  pricingId: string;
  pricingVersion: string;
  estimatedInputTokens: number;
  maximumOutputTokens: number;
  reservedAmount: Prisma.Decimal;
  expiresAt: Date;
  dailyPeriod?: {
    periodStart: Date;
    periodEnd: Date;
    limitAmount: Prisma.Decimal;
  };
  monthlyPeriod?: {
    periodStart: Date;
    periodEnd: Date;
    limitAmount: Prisma.Decimal;
  };
}

export interface SettleAndRecordUsageInput {
  requestId: string;
  tenantId: string;
  apiKeyId: string;
  providerId: string;
  modelId: string;
  requestedModelAlias?: string | null;
  attemptCount?: number;
  fallbackUsed?: boolean;
  traceId?: string | null;
  reservationId: string | null;
  pricingId: string | null;
  pricingVersion: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  usageSource: UsageSource;
  costAmount: Prisma.Decimal | null;
  currency: string;
  latencyMs: number;
}

export interface ReleaseAndRecordFailureInput {
  requestId: string;
  tenantId: string;
  apiKeyId: string;
  providerId: string;
  modelId: string;
  requestedModelAlias?: string | null;
  attemptCount?: number;
  fallbackUsed?: boolean;
  traceId?: string | null;
  reservationId: string | null;
  pricingId: string | null;
  pricingVersion: string | null;
  latencyMs: number;
  errorCode: string;
}

export interface AccountingRepository {
  getTenantBudgetConfig(tenantId: string): Promise<TenantBudgetConfig | null>;
  updateTenantBudgets(
    tenantId: string,
    data: {
      dailyBudgetUsd?: Prisma.Decimal | null;
      monthlyBudgetUsd?: Prisma.Decimal | null;
    },
    periodBounds: {
      dailyStart: Date;
      monthlyStart: Date;
    },
  ): Promise<TenantBudgetConfig | null>;
  getBudgetPeriod(
    tenantId: string,
    periodType: BudgetPeriodType,
    periodStart: Date,
  ): Promise<BudgetPeriodRecord | null>;
  reserveBudgetAtomic(input: ReserveBudgetAtomicInput): Promise<BudgetReservationRecord>;
  settleReservationAndRecordUsage(
    input: SettleAndRecordUsageInput,
  ): Promise<{ reservation: BudgetReservationRecord | null; usage: UsageRecordEntity }>;
  releaseReservationAndRecordFailure(
    input: ReleaseAndRecordFailureInput,
  ): Promise<{ reservation: BudgetReservationRecord | null; usage: UsageRecordEntity }>;
  expireDueReservations(now: Date): Promise<number>;
  findReservationByRequestId(requestId: string): Promise<BudgetReservationRecord | null>;
  listUsageRecords(
    tenantId: string,
    query: UsageQuery,
  ): Promise<{ items: UsageRecordEntity[]; total: number }>;
  listUsageRecordsInRange(tenantId: string, from: Date, to: Date): Promise<UsageRecordEntity[]>;
}

export class PrismaAccountingRepository implements AccountingRepository {
  constructor(private readonly prisma: PrismaClient) {}

  public async getTenantBudgetConfig(tenantId: string): Promise<TenantBudgetConfig | null> {
    return this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        dailyBudgetUsd: true,
        monthlyBudgetUsd: true,
      },
    });
  }

  public async updateTenantBudgets(
    tenantId: string,
    data: {
      dailyBudgetUsd?: Prisma.Decimal | null;
      monthlyBudgetUsd?: Prisma.Decimal | null;
    },
    periodBounds: {
      dailyStart: Date;
      monthlyStart: Date;
    },
  ): Promise<TenantBudgetConfig | null> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const updated = await tx.tenant.update({
          where: { id: tenantId },
          data: {
            ...(data.dailyBudgetUsd !== undefined ? { dailyBudgetUsd: data.dailyBudgetUsd } : {}),
            ...(data.monthlyBudgetUsd !== undefined
              ? { monthlyBudgetUsd: data.monthlyBudgetUsd }
              : {}),
          },
          select: {
            id: true,
            dailyBudgetUsd: true,
            monthlyBudgetUsd: true,
          },
        });

        if (data.dailyBudgetUsd !== undefined && data.dailyBudgetUsd !== null) {
          await tx.budgetPeriod.updateMany({
            where: {
              tenantId,
              periodType: 'DAILY',
              periodStart: periodBounds.dailyStart,
            },
            data: { limitAmount: data.dailyBudgetUsd },
          });
        }

        if (data.monthlyBudgetUsd !== undefined && data.monthlyBudgetUsd !== null) {
          await tx.budgetPeriod.updateMany({
            where: {
              tenantId,
              periodType: 'MONTHLY',
              periodStart: periodBounds.monthlyStart,
            },
            data: { limitAmount: data.monthlyBudgetUsd },
          });
        }

        return updated;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        return null;
      }
      throw error;
    }
  }

  public async getBudgetPeriod(
    tenantId: string,
    periodType: BudgetPeriodType,
    periodStart: Date,
  ): Promise<BudgetPeriodRecord | null> {
    return this.prisma.budgetPeriod.findUnique({
      where: {
        tenantId_periodType_periodStart: {
          tenantId,
          periodType,
          periodStart,
        },
      },
    });
  }

  public async reserveBudgetAtomic(
    input: ReserveBudgetAtomicInput,
  ): Promise<BudgetReservationRecord> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.budgetReservation.findUnique({
        where: { requestId: input.requestId },
      });
      if (existing) {
        return existing;
      }

      let dailyPeriodId: string | null = null;
      let monthlyPeriodId: string | null = null;

      if (input.dailyPeriod) {
        const period = await tx.budgetPeriod.upsert({
          where: {
            tenantId_periodType_periodStart: {
              tenantId: input.tenantId,
              periodType: 'DAILY',
              periodStart: input.dailyPeriod.periodStart,
            },
          },
          create: {
            tenantId: input.tenantId,
            periodType: 'DAILY',
            periodStart: input.dailyPeriod.periodStart,
            periodEnd: input.dailyPeriod.periodEnd,
            limitAmount: input.dailyPeriod.limitAmount,
          },
          update: {
            limitAmount: input.dailyPeriod.limitAmount,
          },
        });

        const reserved = await tx.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`
            UPDATE "BudgetPeriod"
            SET "reservedAmount" = "reservedAmount" + ${input.reservedAmount},
                "updatedAt" = NOW()
            WHERE "id" = ${period.id}
              AND ("spentAmount" + "reservedAmount" + ${input.reservedAmount}) <= "limitAmount"
            RETURNING "id"
          `,
        );

        if (reserved.length === 0) {
          throw new BudgetExceededError('Daily tenant budget limit would be exceeded');
        }
        dailyPeriodId = period.id;
      }

      if (input.monthlyPeriod) {
        const period = await tx.budgetPeriod.upsert({
          where: {
            tenantId_periodType_periodStart: {
              tenantId: input.tenantId,
              periodType: 'MONTHLY',
              periodStart: input.monthlyPeriod.periodStart,
            },
          },
          create: {
            tenantId: input.tenantId,
            periodType: 'MONTHLY',
            periodStart: input.monthlyPeriod.periodStart,
            periodEnd: input.monthlyPeriod.periodEnd,
            limitAmount: input.monthlyPeriod.limitAmount,
          },
          update: {
            limitAmount: input.monthlyPeriod.limitAmount,
          },
        });

        const reserved = await tx.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`
            UPDATE "BudgetPeriod"
            SET "reservedAmount" = "reservedAmount" + ${input.reservedAmount},
                "updatedAt" = NOW()
            WHERE "id" = ${period.id}
              AND ("spentAmount" + "reservedAmount" + ${input.reservedAmount}) <= "limitAmount"
            RETURNING "id"
          `,
        );

        if (reserved.length === 0) {
          throw new BudgetExceededError('Monthly tenant budget limit would be exceeded');
        }
        monthlyPeriodId = period.id;
      }

      return tx.budgetReservation.create({
        data: {
          requestId: input.requestId,
          tenantId: input.tenantId,
          apiKeyId: input.apiKeyId,
          dailyBudgetPeriodId: dailyPeriodId,
          monthlyBudgetPeriodId: monthlyPeriodId,
          pricingId: input.pricingId,
          pricingVersion: input.pricingVersion,
          estimatedInputTokens: input.estimatedInputTokens,
          maximumOutputTokens: input.maximumOutputTokens,
          reservedAmount: input.reservedAmount,
          status: 'RESERVED',
          expiresAt: input.expiresAt,
        },
      });
    });
  }

  public async settleReservationAndRecordUsage(
    input: SettleAndRecordUsageInput,
  ): Promise<{ reservation: BudgetReservationRecord | null; usage: UsageRecordEntity }> {
    return this.prisma.$transaction(async (tx) => {
      let reservation: BudgetReservationRecord | null = null;

      if (input.reservationId) {
        const current = await tx.budgetReservation.findUnique({
          where: { id: input.reservationId },
        });
        if (!current) {
          throw new ResourceNotFoundError(`Reservation "${input.reservationId}" not found`);
        }

        if (current.status === 'RESERVED') {
          const now = new Date();
          if (input.usageSource === 'REPORTED' && input.costAmount !== null) {
            const updated = await tx.budgetReservation.updateMany({
              where: { id: current.id, status: 'RESERVED' },
              data: {
                status: 'SETTLED',
                actualCost: input.costAmount,
                settledAt: now,
              },
            });

            if (updated.count === 1) {
              const periodIds = [current.dailyBudgetPeriodId, current.monthlyBudgetPeriodId].filter(
                (id): id is string => id !== null,
              );

              for (const periodId of periodIds) {
                await tx.$executeRaw(
                  Prisma.sql`
                    UPDATE "BudgetPeriod"
                    SET "reservedAmount" = GREATEST(0, "reservedAmount" - ${current.reservedAmount}),
                        "spentAmount" = "spentAmount" + ${input.costAmount},
                        "updatedAt" = NOW()
                    WHERE "id" = ${periodId}
                  `,
                );
              }
            }
          } else {
            await tx.budgetReservation.updateMany({
              where: { id: current.id, status: 'RESERVED' },
              data: {
                status: 'RECONCILIATION_REQUIRED',
              },
            });
          }
        }

        reservation = await tx.budgetReservation.findUnique({
          where: { id: input.reservationId },
        });
      }

      const existingUsage = await tx.usageRecord.findUnique({
        where: { requestId: input.requestId },
      });

      const usage =
        existingUsage ??
        (await tx.usageRecord.create({
          data: {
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
          },
        }));

      return { reservation, usage };
    });
  }

  public async releaseReservationAndRecordFailure(
    input: ReleaseAndRecordFailureInput,
  ): Promise<{ reservation: BudgetReservationRecord | null; usage: UsageRecordEntity }> {
    return this.prisma.$transaction(async (tx) => {
      let reservation: BudgetReservationRecord | null = null;

      if (input.reservationId) {
        const current = await tx.budgetReservation.findUnique({
          where: { id: input.reservationId },
        });
        if (current && current.status === 'RESERVED') {
          const updated = await tx.budgetReservation.updateMany({
            where: { id: current.id, status: 'RESERVED' },
            data: {
              status: 'RELEASED',
              releasedAt: new Date(),
            },
          });

          if (updated.count === 1) {
            const periodIds = [current.dailyBudgetPeriodId, current.monthlyBudgetPeriodId].filter(
              (id): id is string => id !== null,
            );

            for (const periodId of periodIds) {
              await tx.$executeRaw(
                Prisma.sql`
                  UPDATE "BudgetPeriod"
                  SET "reservedAmount" = GREATEST(0, "reservedAmount" - ${current.reservedAmount}),
                      "updatedAt" = NOW()
                  WHERE "id" = ${periodId}
                `,
              );
            }
          }
        }
        reservation = await tx.budgetReservation.findUnique({
          where: { id: input.reservationId },
        });
      }

      const existingUsage = await tx.usageRecord.findUnique({
        where: { requestId: input.requestId },
      });

      const usage =
        existingUsage ??
        (await tx.usageRecord.create({
          data: {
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
          },
        }));

      return { reservation, usage };
    });
  }

  public async expireDueReservations(now: Date): Promise<number> {
    const due = await this.prisma.budgetReservation.findMany({
      where: {
        status: 'RESERVED',
        expiresAt: { lte: now },
      },
      take: 100,
    });

    let expiredCount = 0;
    for (const item of due) {
      await this.prisma.$transaction(async (tx) => {
        const updated = await tx.budgetReservation.updateMany({
          where: { id: item.id, status: 'RESERVED' },
          data: {
            status: 'EXPIRED',
            releasedAt: now,
          },
        });

        if (updated.count === 1) {
          const periodIds = [item.dailyBudgetPeriodId, item.monthlyBudgetPeriodId].filter(
            (id): id is string => id !== null,
          );

          for (const periodId of periodIds) {
            await tx.$executeRaw(
              Prisma.sql`
                UPDATE "BudgetPeriod"
                SET "reservedAmount" = GREATEST(0, "reservedAmount" - ${item.reservedAmount}),
                    "updatedAt" = NOW()
                WHERE "id" = ${periodId}
              `,
            );
          }
          expiredCount += 1;
        }
      });
    }

    return expiredCount;
  }

  public async findReservationByRequestId(
    requestId: string,
  ): Promise<BudgetReservationRecord | null> {
    return this.prisma.budgetReservation.findUnique({ where: { requestId } });
  }

  public async listUsageRecords(
    tenantId: string,
    query: UsageQuery,
  ): Promise<{ items: UsageRecordEntity[]; total: number }> {
    const where: Prisma.UsageRecordWhereInput = {
      tenantId,
      ...(query.provider ? { providerId: query.provider } : {}),
      ...(query.model ? { modelId: query.model } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.from || query.to
        ? {
            createdAt: {
              ...(query.from ? { gte: new Date(query.from) } : {}),
              ...(query.to ? { lte: new Date(query.to) } : {}),
            },
          }
        : {}),
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.usageRecord.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.usageRecord.count({ where }),
    ]);

    return { items, total };
  }

  public async listUsageRecordsInRange(
    tenantId: string,
    from: Date,
    to: Date,
  ): Promise<UsageRecordEntity[]> {
    return this.prisma.usageRecord.findMany({
      where: {
        tenantId,
        createdAt: {
          gte: from,
          lt: to,
        },
      },
      orderBy: { createdAt: 'asc' },
    });
  }
}
