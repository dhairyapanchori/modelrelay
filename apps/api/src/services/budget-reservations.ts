import { Prisma } from '@prisma/client';
import type {
  ChatMessage,
  TenantBudgetSummary,
  UpdateTenantBudgetsRequest,
} from '@modelrelay/contracts';
import {
  BudgetExceededError,
  BudgetReservationFailedError,
  ModelPricingNotConfiguredError,
  ResourceNotFoundError,
} from '@modelrelay/core';
import type { RouteCandidate } from '@modelrelay/providers';
import type {
  AccountingRepository,
  BudgetReservationRecord,
} from '../repositories/accounting-repository.js';
import { applySafetyBufferBps, calculateUsageCost, formatUsd } from './cost-calculator.js';
import type { PricingRecord, PricingService } from './pricing.js';
import type { TokenEstimator } from './token-estimator.js';

export interface PeriodBounds {
  periodStart: Date;
  periodEnd: Date;
}

export function getUtcDailyPeriodBounds(now = new Date()): PeriodBounds {
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0),
  );
  const end = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0),
  );
  return { periodStart: start, periodEnd: end };
}

export function getUtcMonthlyPeriodBounds(now = new Date()): PeriodBounds {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0, 0));
  return { periodStart: start, periodEnd: end };
}

export interface BudgetReservationConfig {
  bufferBps: number;
  ttlSeconds: number;
}

export interface PreparedBudgetContext {
  pricing: PricingRecord | null;
  candidatePricing?: Map<string, PricingRecord | null>;
  reservation: BudgetReservationRecord | null;
}

function computeRemainingAndPercent(
  budgetLimit: Prisma.Decimal | null,
  spent: Prisma.Decimal,
  reserved: Prisma.Decimal,
): { remaining: string | null; percent: string | null } {
  if (!budgetLimit) {
    return { remaining: null, percent: null };
  }
  const used = spent.add(reserved);
  const remaining = Prisma.Decimal.max(new Prisma.Decimal(0), budgetLimit.sub(used));
  const percent = budgetLimit.isZero()
    ? '0.00'
    : used.div(budgetLimit).mul(100).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2);
  return {
    remaining: formatUsd(remaining),
    percent,
  };
}

export class BudgetReservationService {
  constructor(
    private readonly repository: AccountingRepository,
    private readonly pricingService: PricingService,
    private readonly tokenEstimator: TokenEstimator,
    private readonly config: BudgetReservationConfig,
  ) {}

  public async prepareAndReserveForRoute(params: {
    requestId: string;
    tenantId: string;
    apiKeyId: string;
    candidates: readonly RouteCandidate[];
    messages: readonly ChatMessage[];
    requestedMaxTokens?: number;
    now?: Date;
  }): Promise<PreparedBudgetContext> {
    const now = params.now ?? new Date();
    const candidatePricing = new Map<string, PricingRecord | null>();

    let tenantBudgets;
    try {
      tenantBudgets = await this.repository.getTenantBudgetConfig(params.tenantId);
    } catch {
      throw new BudgetReservationFailedError('Unable to load tenant budget configuration');
    }

    if (!tenantBudgets) {
      throw new ResourceNotFoundError(`Tenant "${params.tenantId}" not found`);
    }

    const hasDailyBudget = tenantBudgets.dailyBudgetUsd !== null;
    const hasMonthlyBudget = tenantBudgets.monthlyBudgetUsd !== null;
    const hasAnyBudget = hasDailyBudget || hasMonthlyBudget;

    for (const candidate of params.candidates) {
      const key = `${candidate.providerId}:${candidate.targetModel}`;
      if (candidatePricing.has(key)) {
        continue;
      }

      let pricing: PricingRecord | null;
      try {
        pricing = await this.pricingService.getActivePricing(
          candidate.providerId,
          candidate.targetModel,
        );
      } catch {
        if (hasAnyBudget) {
          throw new BudgetReservationFailedError('Unable to load model pricing');
        }
        pricing = null;
      }

      if (!pricing && hasAnyBudget) {
        throw new ModelPricingNotConfiguredError(candidate.providerId, candidate.targetModel);
      }
      candidatePricing.set(key, pricing);
    }

    const primaryCandidate = params.candidates[0];
    const primaryPricing = primaryCandidate
      ? (candidatePricing.get(`${primaryCandidate.providerId}:${primaryCandidate.targetModel}`) ??
        null)
      : null;

    if (!hasAnyBudget) {
      return { pricing: primaryPricing, candidatePricing, reservation: null };
    }

    const estimation = this.tokenEstimator.estimateForReservation(
      params.messages,
      params.requestedMaxTokens,
    );

    let maxPricing: PricingRecord | null = null;
    let maxCost = new Prisma.Decimal(-1);

    for (const candidate of params.candidates) {
      const pricing = candidatePricing.get(`${candidate.providerId}:${candidate.targetModel}`);
      if (!pricing) {
        throw new ModelPricingNotConfiguredError(candidate.providerId, candidate.targetModel);
      }
      const candidateCost = calculateUsageCost({
        inputTokens: estimation.estimatedInputTokens,
        outputTokens: estimation.maximumOutputTokens,
        inputPricePerMillion: pricing.inputPricePerMillion,
        outputPricePerMillion: pricing.outputPricePerMillion,
      }).totalCost;

      if (candidateCost.gt(maxCost)) {
        maxCost = candidateCost;
        maxPricing = pricing;
      }
    }

    if (!maxPricing || maxCost.lt(0)) {
      const fallbackCandidate = params.candidates[0];
      throw new ModelPricingNotConfiguredError(
        fallbackCandidate?.providerId ?? 'unknown',
        fallbackCandidate?.targetModel ?? 'unknown',
      );
    }

    const reservedAmount = applySafetyBufferBps(maxCost, this.config.bufferBps);
    const dailyBounds = getUtcDailyPeriodBounds(now);
    const monthlyBounds = getUtcMonthlyPeriodBounds(now);
    const expiresAt = new Date(now.getTime() + this.config.ttlSeconds * 1000);

    try {
      const reservation = await this.repository.reserveBudgetAtomic({
        requestId: params.requestId,
        tenantId: params.tenantId,
        apiKeyId: params.apiKeyId,
        pricingId: maxPricing.id,
        pricingVersion: maxPricing.version,
        estimatedInputTokens: estimation.estimatedInputTokens,
        maximumOutputTokens: estimation.maximumOutputTokens,
        reservedAmount,
        expiresAt,
        ...(tenantBudgets.dailyBudgetUsd !== null
          ? {
              dailyPeriod: {
                periodStart: dailyBounds.periodStart,
                periodEnd: dailyBounds.periodEnd,
                limitAmount: tenantBudgets.dailyBudgetUsd,
              },
            }
          : {}),
        ...(tenantBudgets.monthlyBudgetUsd !== null
          ? {
              monthlyPeriod: {
                periodStart: monthlyBounds.periodStart,
                periodEnd: monthlyBounds.periodEnd,
                limitAmount: tenantBudgets.monthlyBudgetUsd,
              },
            }
          : {}),
      });

      return { pricing: maxPricing, candidatePricing, reservation };
    } catch (error) {
      if (error instanceof BudgetExceededError) {
        throw error;
      }
      throw new BudgetReservationFailedError('Failed to reserve tenant budget atomically');
    }
  }

  public async prepareAndReserve(params: {
    requestId: string;
    tenantId: string;
    apiKeyId: string;
    providerId: string;
    modelId: string;
    messages: readonly ChatMessage[];
    requestedMaxTokens?: number;
    now?: Date;
  }): Promise<PreparedBudgetContext> {
    const now = params.now ?? new Date();

    let tenantBudgets;
    try {
      tenantBudgets = await this.repository.getTenantBudgetConfig(params.tenantId);
    } catch {
      throw new BudgetReservationFailedError('Unable to load tenant budget configuration');
    }

    if (!tenantBudgets) {
      throw new ResourceNotFoundError(`Tenant "${params.tenantId}" not found`);
    }

    const hasDailyBudget = tenantBudgets.dailyBudgetUsd !== null;
    const hasMonthlyBudget = tenantBudgets.monthlyBudgetUsd !== null;
    const hasAnyBudget = hasDailyBudget || hasMonthlyBudget;

    let pricing: PricingRecord | null;
    try {
      pricing = await this.pricingService.getActivePricing(params.providerId, params.modelId);
    } catch {
      if (hasAnyBudget) {
        throw new BudgetReservationFailedError('Unable to load model pricing');
      }
      pricing = null;
    }

    if (!pricing) {
      if (hasAnyBudget) {
        throw new ModelPricingNotConfiguredError(params.providerId, params.modelId);
      }
      return { pricing: null, reservation: null };
    }

    if (!hasAnyBudget) {
      return { pricing, reservation: null };
    }

    const estimation = this.tokenEstimator.estimateForReservation(
      params.messages,
      params.requestedMaxTokens,
    );

    const maxCost = calculateUsageCost({
      inputTokens: estimation.estimatedInputTokens,
      outputTokens: estimation.maximumOutputTokens,
      inputPricePerMillion: pricing.inputPricePerMillion,
      outputPricePerMillion: pricing.outputPricePerMillion,
    }).totalCost;

    const reservedAmount = applySafetyBufferBps(maxCost, this.config.bufferBps);
    const dailyBounds = getUtcDailyPeriodBounds(now);
    const monthlyBounds = getUtcMonthlyPeriodBounds(now);
    const expiresAt = new Date(now.getTime() + this.config.ttlSeconds * 1000);

    try {
      const reservation = await this.repository.reserveBudgetAtomic({
        requestId: params.requestId,
        tenantId: params.tenantId,
        apiKeyId: params.apiKeyId,
        pricingId: pricing.id,
        pricingVersion: pricing.version,
        estimatedInputTokens: estimation.estimatedInputTokens,
        maximumOutputTokens: estimation.maximumOutputTokens,
        reservedAmount,
        expiresAt,
        ...(tenantBudgets.dailyBudgetUsd !== null
          ? {
              dailyPeriod: {
                periodStart: dailyBounds.periodStart,
                periodEnd: dailyBounds.periodEnd,
                limitAmount: tenantBudgets.dailyBudgetUsd,
              },
            }
          : {}),
        ...(tenantBudgets.monthlyBudgetUsd !== null
          ? {
              monthlyPeriod: {
                periodStart: monthlyBounds.periodStart,
                periodEnd: monthlyBounds.periodEnd,
                limitAmount: tenantBudgets.monthlyBudgetUsd,
              },
            }
          : {}),
      });

      return { pricing, reservation };
    } catch (error) {
      if (error instanceof BudgetExceededError) {
        throw error;
      }
      throw new BudgetReservationFailedError('Failed to reserve tenant budget atomically');
    }
  }

  public async expireDueReservations(now = new Date()): Promise<number> {
    return this.repository.expireDueReservations(now);
  }

  public async updateTenantBudgets(
    tenantId: string,
    input: UpdateTenantBudgetsRequest,
    now = new Date(),
  ): Promise<TenantBudgetSummary> {
    const dailyBounds = getUtcDailyPeriodBounds(now);
    const monthlyBounds = getUtcMonthlyPeriodBounds(now);

    const updated = await this.repository.updateTenantBudgets(
      tenantId,
      {
        ...(input.dailyBudgetUsd !== undefined
          ? {
              dailyBudgetUsd:
                input.dailyBudgetUsd === null ? null : new Prisma.Decimal(input.dailyBudgetUsd),
            }
          : {}),
        ...(input.monthlyBudgetUsd !== undefined
          ? {
              monthlyBudgetUsd:
                input.monthlyBudgetUsd === null ? null : new Prisma.Decimal(input.monthlyBudgetUsd),
            }
          : {}),
      },
      {
        dailyStart: dailyBounds.periodStart,
        monthlyStart: monthlyBounds.periodStart,
      },
    );

    if (!updated) {
      throw new ResourceNotFoundError(`Tenant "${tenantId}" not found`);
    }

    return this.getTenantBudgetSummary(tenantId, now);
  }

  public async getTenantBudgetSummary(
    tenantId: string,
    now = new Date(),
  ): Promise<TenantBudgetSummary> {
    const config = await this.repository.getTenantBudgetConfig(tenantId);
    if (!config) {
      throw new ResourceNotFoundError(`Tenant "${tenantId}" not found`);
    }

    const dailyBounds = getUtcDailyPeriodBounds(now);
    const monthlyBounds = getUtcMonthlyPeriodBounds(now);

    const [dailyPeriod, monthlyPeriod] = await Promise.all([
      this.repository.getBudgetPeriod(tenantId, 'DAILY', dailyBounds.periodStart),
      this.repository.getBudgetPeriod(tenantId, 'MONTHLY', monthlyBounds.periodStart),
    ]);

    const zero = new Prisma.Decimal(0);
    const dailySpent = dailyPeriod?.spentAmount ?? zero;
    const dailyReserved = dailyPeriod?.reservedAmount ?? zero;
    const monthlySpent = monthlyPeriod?.spentAmount ?? zero;
    const monthlyReserved = monthlyPeriod?.reservedAmount ?? zero;

    const dailyMetrics = computeRemainingAndPercent(
      config.dailyBudgetUsd,
      dailySpent,
      dailyReserved,
    );
    const monthlyMetrics = computeRemainingAndPercent(
      config.monthlyBudgetUsd,
      monthlySpent,
      monthlyReserved,
    );

    return {
      tenantId: config.id,
      dailyBudgetUsd: config.dailyBudgetUsd ? formatUsd(config.dailyBudgetUsd) : null,
      dailyPeriodStart: dailyBounds.periodStart.toISOString(),
      dailyPeriodEnd: dailyBounds.periodEnd.toISOString(),
      dailySpentUsd: formatUsd(dailySpent),
      dailyReservedUsd: formatUsd(dailyReserved),
      dailyRemainingUsd: dailyMetrics.remaining,
      dailyUsagePercent: dailyMetrics.percent,
      monthlyBudgetUsd: config.monthlyBudgetUsd ? formatUsd(config.monthlyBudgetUsd) : null,
      monthlyPeriodStart: monthlyBounds.periodStart.toISOString(),
      monthlyPeriodEnd: monthlyBounds.periodEnd.toISOString(),
      monthlySpentUsd: formatUsd(monthlySpent),
      monthlyReservedUsd: formatUsd(monthlyReserved),
      monthlyRemainingUsd: monthlyMetrics.remaining,
      monthlyUsagePercent: monthlyMetrics.percent,
    };
  }
}
