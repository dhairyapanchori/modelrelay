import { Prisma } from '@prisma/client';
import type {
  ChatCompletionRequest,
  ChatCompletionResponse,
  UsageListResponse,
  UsageQuery,
  UsageRecordItem,
  UsageSource,
  UsageSummaryResponse,
} from '@modelrelay/contracts';
import {
  AppError,
  BudgetExceededError,
  ModelPricingNotConfiguredError,
  ResourceNotFoundError,
} from '@modelrelay/core';
import type { TelemetryService } from '../observability/telemetry.js';
import type {
  AccountingRepository,
  UsageRecordEntity,
} from '../repositories/accounting-repository.js';
import {
  type BudgetReservationService,
  getUtcDailyPeriodBounds,
  getUtcMonthlyPeriodBounds,
} from './budget-reservations.js';
import { calculateUsageCost, formatUsd } from './cost-calculator.js';
import type { GatewayService } from './gateway.js';

function toUsageRecordItem(entity: UsageRecordEntity): UsageRecordItem {
  return {
    requestId: entity.requestId,
    providerId: entity.providerId,
    modelId: entity.modelId,
    requestedModelAlias: entity.requestedModelAlias,
    attemptCount: entity.attemptCount,
    fallbackUsed: entity.fallbackUsed,
    traceId: entity.traceId,
    inputTokens: entity.inputTokens,
    outputTokens: entity.outputTokens,
    totalTokens: entity.totalTokens,
    usageSource: entity.usageSource,
    costAmount: entity.costAmount ? formatUsd(entity.costAmount) : null,
    currency: entity.currency,
    pricingVersion: entity.pricingVersion,
    latencyMs: entity.latencyMs,
    status: entity.status,
    errorCode: entity.errorCode,
    createdAt: entity.createdAt.toISOString(),
  };
}

export class UsageAccountingService {
  constructor(
    private readonly repository: AccountingRepository,
    private readonly budgetService: BudgetReservationService,
    private readonly telemetry?: TelemetryService,
  ) {}

  public async executeMeteredChatCompletion(params: {
    requestId: string;
    tenantId: string;
    apiKeyId: string;
    request: ChatCompletionRequest;
    gateway: GatewayService;
  }): Promise<ChatCompletionResponse> {
    const route = params.gateway.resolveRouteForChat(params.request);
    const primaryCandidate = route.candidates[0];
    const traceId = this.telemetry?.getActiveTraceContext()?.traceId ?? null;

    let prepared;
    try {
      prepared = await (this.telemetry
        ? this.telemetry.withSpan(
            'budget.reserve',
            { 'modelrelay.request_id': params.requestId, 'modelrelay.model_alias': route.alias },
            () =>
              this.budgetService.prepareAndReserveForRoute({
                requestId: params.requestId,
                tenantId: params.tenantId,
                apiKeyId: params.apiKeyId,
                candidates: route.candidates,
                messages: params.request.messages,
                ...(params.request.max_tokens !== undefined
                  ? { requestedMaxTokens: params.request.max_tokens }
                  : {}),
              }),
          )
        : this.budgetService.prepareAndReserveForRoute({
            requestId: params.requestId,
            tenantId: params.tenantId,
            apiKeyId: params.apiKeyId,
            candidates: route.candidates,
            messages: params.request.messages,
            ...(params.request.max_tokens !== undefined
              ? { requestedMaxTokens: params.request.max_tokens }
              : {}),
          }));
    } catch (error) {
      if (error instanceof BudgetExceededError) {
        this.telemetry?.recordBudgetDenial('budget_exceeded');
      } else if (error instanceof ModelPricingNotConfiguredError) {
        this.telemetry?.recordBudgetDenial('pricing_missing');
      }
      throw error;
    }

    const startedAt = performance.now();

    try {
      const execution = await params.gateway.executeResilientRoute(route, params.request);
      const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
      const attemptCount = execution.metadata?.attempts ?? 1;
      const fallbackUsed = execution.metadata?.fallbackUsed ?? false;

      if (fallbackUsed && primaryCandidate) {
        this.telemetry?.recordFallback(primaryCandidate.providerId, execution.providerId);
      }

      const actualPricing =
        prepared.candidatePricing?.get(`${execution.providerId}:${execution.targetModel}`) ??
        prepared.pricing;

      const hasValidCounts =
        Number.isInteger(execution.usage.promptTokens) &&
        Number.isInteger(execution.usage.completionTokens) &&
        execution.usage.promptTokens >= 0 &&
        execution.usage.completionTokens >= 0;

      let usageSource: UsageSource;
      let inputTokens: number | null = null;
      let outputTokens: number | null = null;
      let totalTokens: number | null = null;
      let costAmount: Prisma.Decimal | null = null;

      if (!hasValidCounts) {
        usageSource = 'UNKNOWN';
      } else if (execution.usage.estimated) {
        usageSource = 'ESTIMATED';
        inputTokens = execution.usage.promptTokens;
        outputTokens = execution.usage.completionTokens;
        totalTokens = execution.usage.totalTokens;
      } else {
        usageSource = 'REPORTED';
        inputTokens = execution.usage.promptTokens;
        outputTokens = execution.usage.completionTokens;
        totalTokens = execution.usage.totalTokens;

        if (actualPricing) {
          costAmount = calculateUsageCost({
            inputTokens,
            outputTokens,
            inputPricePerMillion: actualPricing.inputPricePerMillion,
            outputPricePerMillion: actualPricing.outputPricePerMillion,
          }).totalCost;
        }
      }

      const settlePayload = {
        requestId: params.requestId,
        tenantId: params.tenantId,
        apiKeyId: params.apiKeyId,
        providerId: execution.providerId,
        modelId: execution.targetModel,
        requestedModelAlias: route.alias,
        attemptCount,
        fallbackUsed,
        traceId,
        reservationId: prepared.reservation?.id ?? null,
        pricingId: actualPricing?.id ?? null,
        pricingVersion: actualPricing?.version ?? null,
        inputTokens,
        outputTokens,
        totalTokens,
        usageSource,
        costAmount,
        currency: actualPricing?.currency ?? 'USD',
        latencyMs,
      };

      await (this.telemetry
        ? this.telemetry.withSpan(
            'usage.settle',
            { 'modelrelay.request_id': params.requestId, 'modelrelay.usage_source': usageSource },
            () => this.repository.settleReservationAndRecordUsage(settlePayload),
          )
        : this.repository.settleReservationAndRecordUsage(settlePayload));

      const sourceLabel =
        usageSource === 'REPORTED'
          ? 'reported'
          : usageSource === 'ESTIMATED'
            ? 'estimated'
            : 'unknown';
      if (inputTokens !== null) {
        this.telemetry?.recordTokens(
          execution.providerId,
          execution.targetModel,
          'input',
          sourceLabel,
          inputTokens,
        );
      }
      if (outputTokens !== null) {
        this.telemetry?.recordTokens(
          execution.providerId,
          execution.targetModel,
          'output',
          sourceLabel,
          outputTokens,
        );
      }
      if (costAmount !== null) {
        this.telemetry?.recordKnownCost(
          execution.providerId,
          execution.targetModel,
          Number(costAmount.toFixed(8)),
        );
      }

      return execution.response;
    } catch (error) {
      const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
      const errorCode = error instanceof AppError ? error.code : 'INTERNAL_ERROR';

      await this.repository.releaseReservationAndRecordFailure({
        requestId: params.requestId,
        tenantId: params.tenantId,
        apiKeyId: params.apiKeyId,
        providerId: primaryCandidate?.providerId ?? 'unknown',
        modelId: primaryCandidate?.targetModel ?? params.request.model,
        requestedModelAlias: route.alias,
        attemptCount: 1,
        fallbackUsed: false,
        traceId,
        reservationId: prepared.reservation?.id ?? null,
        pricingId: prepared.pricing?.id ?? null,
        pricingVersion: prepared.pricing?.version ?? null,
        latencyMs,
        errorCode,
      });

      throw error;
    }
  }

  public async listTenantUsage(tenantId: string, query: UsageQuery): Promise<UsageListResponse> {
    const tenant = await this.repository.getTenantBudgetConfig(tenantId);
    if (!tenant) {
      throw new ResourceNotFoundError(`Tenant "${tenantId}" not found`);
    }

    const { items, total } = await this.repository.listUsageRecords(tenantId, query);
    return {
      data: items.map(toUsageRecordItem),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
      },
    };
  }

  public async getTenantUsageSummary(
    tenantId: string,
    period: 'daily' | 'monthly',
    now = new Date(),
  ): Promise<UsageSummaryResponse> {
    const tenant = await this.repository.getTenantBudgetConfig(tenantId);
    if (!tenant) {
      throw new ResourceNotFoundError(`Tenant "${tenantId}" not found`);
    }

    const bounds =
      period === 'daily' ? getUtcDailyPeriodBounds(now) : getUtcMonthlyPeriodBounds(now);
    const records = await this.repository.listUsageRecordsInRange(
      tenantId,
      bounds.periodStart,
      bounds.periodEnd,
    );

    let successfulRequestCount = 0;
    let failedRequestCount = 0;
    let totalReportedInputTokens = 0;
    let totalReportedOutputTokens = 0;
    let totalEstimatedInputTokens = 0;
    let totalEstimatedOutputTokens = 0;
    let totalKnownCost = new Prisma.Decimal(0);
    let unknownCostRequestCount = 0;

    const providerMap = new Map<string, { count: number; cost: Prisma.Decimal }>();
    const modelMap = new Map<string, { count: number; cost: Prisma.Decimal }>();

    for (const record of records) {
      if (record.status === 'SUCCEEDED') {
        successfulRequestCount += 1;
      } else {
        failedRequestCount += 1;
      }

      if (record.usageSource === 'REPORTED') {
        totalReportedInputTokens += record.inputTokens ?? 0;
        totalReportedOutputTokens += record.outputTokens ?? 0;
      } else if (record.usageSource === 'ESTIMATED') {
        totalEstimatedInputTokens += record.inputTokens ?? 0;
        totalEstimatedOutputTokens += record.outputTokens ?? 0;
      }

      if (record.costAmount !== null) {
        totalKnownCost = totalKnownCost.add(record.costAmount);
      } else {
        unknownCostRequestCount += 1;
      }

      const pEntry = providerMap.get(record.providerId) ?? {
        count: 0,
        cost: new Prisma.Decimal(0),
      };
      pEntry.count += 1;
      if (record.costAmount !== null) {
        pEntry.cost = pEntry.cost.add(record.costAmount);
      }
      providerMap.set(record.providerId, pEntry);

      const modelKey = `${record.providerId}/${record.modelId}`;
      const mEntry = modelMap.get(modelKey) ?? {
        count: 0,
        cost: new Prisma.Decimal(0),
      };
      mEntry.count += 1;
      if (record.costAmount !== null) {
        mEntry.cost = mEntry.cost.add(record.costAmount);
      }
      modelMap.set(modelKey, mEntry);
    }

    return {
      tenantId,
      period,
      periodStart: bounds.periodStart.toISOString(),
      periodEnd: bounds.periodEnd.toISOString(),
      requestCount: records.length,
      successfulRequestCount,
      failedRequestCount,
      totalReportedInputTokens,
      totalReportedOutputTokens,
      totalEstimatedInputTokens,
      totalEstimatedOutputTokens,
      totalKnownCost: formatUsd(totalKnownCost),
      unknownCostRequestCount,
      providerBreakdown: Array.from(providerMap.entries()).map(([key, val]) => ({
        key,
        requestCount: val.count,
        totalKnownCost: formatUsd(val.cost),
      })),
      modelBreakdown: Array.from(modelMap.entries()).map(([key, val]) => ({
        key,
        requestCount: val.count,
        totalKnownCost: formatUsd(val.cost),
      })),
    };
  }
}
