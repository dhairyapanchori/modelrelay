import { Prisma, type PrismaClient } from '@prisma/client';
import type {
  ObservabilityOverview,
  ObservabilityProviderStatus,
  ObservabilityProvidersResponse,
  ObservabilityRange,
  ObservabilityRequestItem,
  ObservabilityRequestsQuery,
  ObservabilityRequestsResponse,
  ObservabilityTimeseriesPoint,
  ObservabilityTimeseriesResponse,
  ProviderBreakdownSummary,
  TeamBreakdownSummary,
  TenantStatus,
} from '@modelrelay/contracts';
import type { InMemoryAccountingRepository } from '../test-helpers/in-memory-accounting.js';
import type { InMemoryAuthRepository } from '../test-helpers/in-memory-auth.js';
import type { CircuitBreakerManager } from './circuit-breaker.js';
import type { ProviderConcurrencyLimiter } from './provider-concurrency.js';

export interface ProviderObservabilityAggregate {
  providerId: string;
  requestCount: number;
  errorCount: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  retryCount: number;
  fallbackCount: number;
}

export interface ObservabilityRepository {
  getOverview(params: {
    range: ObservabilityRange;
    periodStart: Date;
    periodEnd: Date;
    configuredProviders: string[];
  }): Promise<ObservabilityOverview>;

  getTimeseries(params: {
    range: ObservabilityRange;
    periodStart: Date;
    periodEnd: Date;
    bucketInterval: 'hour' | 'day';
  }): Promise<ObservabilityTimeseriesResponse>;

  getProviderAggregates(params: {
    periodStart: Date;
    periodEnd: Date;
  }): Promise<ProviderObservabilityAggregate[]>;

  listRequests(
    query: ObservabilityRequestsQuery & { periodStart?: Date; periodEnd?: Date },
  ): Promise<ObservabilityRequestsResponse>;
}

function getRangeWindow(
  range: ObservabilityRange,
  now = new Date(),
): { periodStart: Date; periodEnd: Date; bucketInterval: 'hour' | 'day' } {
  const periodEnd = new Date(now);
  const hours = range === '24h' ? 24 : range === '7d' ? 24 * 7 : 24 * 30;
  const periodStart = new Date(periodEnd.getTime() - hours * 60 * 60 * 1000);
  const bucketInterval = range === '24h' ? 'hour' : 'day';
  return { periodStart, periodEnd, bucketInterval };
}

function computePercentile(sortedValues: number[], percentile: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  const idx = Math.ceil((percentile / 100) * sortedValues.length) - 1;
  const clamped = Math.max(0, Math.min(sortedValues.length - 1, idx));
  return Number((sortedValues[clamped] ?? 0).toFixed(2));
}

function roundPct(numerator: number, denominator: number): number {
  if (denominator <= 0) {
    return 0;
  }
  return Number(((numerator / denominator) * 100).toFixed(2));
}

function roundAvg(sum: number, count: number): number {
  if (count <= 0) {
    return 0;
  }
  return Number((sum / count).toFixed(2));
}

interface OverviewTotalsRow {
  total_requests: bigint;
  successful_requests: bigint;
  failed_requests: bigint;
  fallback_count: bigint;
  reported_input_tokens: bigint;
  reported_output_tokens: bigint;
  estimated_tokens: bigint;
  known_total_cost: Prisma.Decimal | null;
  unknown_cost_requests: bigint;
  avg_latency_ms: number | null;
  p50_latency_ms: number | null;
  p95_latency_ms: number | null;
}

interface ProviderBreakdownRow {
  provider_id: string;
  model_id: string;
  requests: bigint;
  errors: bigint;
  avg_latency_ms: number | null;
  p50_latency_ms: number | null;
  p95_latency_ms: number | null;
  known_spend_usd: Prisma.Decimal | null;
  reported_input_tokens: bigint;
  reported_output_tokens: bigint;
  fallback_count: bigint;
}

interface TeamBreakdownRow {
  tenant_id: string;
  tenant_name: string;
  tenant_slug: string;
  status: TenantStatus;
  daily_budget_usd: Prisma.Decimal | null;
  monthly_budget_usd: Prisma.Decimal | null;
  requests: bigint;
  successful_requests: bigint;
  failed_requests: bigint;
  reported_tokens: bigint;
  estimated_tokens: bigint;
  known_spend_usd: Prisma.Decimal | null;
  unknown_cost_requests: bigint;
}

interface TimeseriesRow {
  bucket_start: Date;
  request_count: bigint;
  successful_requests: bigint;
  failed_requests: bigint;
  avg_latency_ms: number | null;
  p95_latency_ms: number | null;
  fallback_count: bigint;
  known_cost_usd: Prisma.Decimal | null;
  reported_tokens: bigint;
}

interface ProviderAggregateRow {
  provider_id: string;
  request_count: bigint;
  error_count: bigint;
  avg_latency_ms: number | null;
  p95_latency_ms: number | null;
  retry_count: bigint;
  fallback_count: bigint;
}

export class PrismaObservabilityRepository implements ObservabilityRepository {
  constructor(private readonly prisma: PrismaClient) {}

  public async getOverview(params: {
    range: ObservabilityRange;
    periodStart: Date;
    periodEnd: Date;
    configuredProviders: string[];
  }): Promise<ObservabilityOverview> {
    const [totalsRows, providerRows, teamRows, activeTenants] = await Promise.all([
      this.prisma.$queryRaw<OverviewTotalsRow[]>`
        SELECT
          COUNT(*)::bigint AS total_requests,
          COUNT(*) FILTER (WHERE "status" = 'SUCCEEDED')::bigint AS successful_requests,
          COUNT(*) FILTER (WHERE "status" = 'FAILED')::bigint AS failed_requests,
          COUNT(*) FILTER (WHERE "fallbackUsed" = true)::bigint AS fallback_count,
          COALESCE(SUM(CASE WHEN "usageSource" = 'REPORTED' THEN COALESCE("inputTokens", 0) ELSE 0 END), 0)::bigint AS reported_input_tokens,
          COALESCE(SUM(CASE WHEN "usageSource" = 'REPORTED' THEN COALESCE("outputTokens", 0) ELSE 0 END), 0)::bigint AS reported_output_tokens,
          COALESCE(SUM(CASE WHEN "usageSource" = 'ESTIMATED' THEN COALESCE("totalTokens", COALESCE("inputTokens", 0) + COALESCE("outputTokens", 0)) ELSE 0 END), 0)::bigint AS estimated_tokens,
          COALESCE(SUM("costAmount"), 0) AS known_total_cost,
          COUNT(*) FILTER (WHERE "costAmount" IS NULL)::bigint AS unknown_cost_requests,
          COALESCE(AVG("latencyMs"), 0)::float8 AS avg_latency_ms,
          COALESCE(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY "latencyMs"), 0)::float8 AS p50_latency_ms,
          COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY "latencyMs"), 0)::float8 AS p95_latency_ms
        FROM "UsageRecord"
        WHERE "createdAt" >= ${params.periodStart} AND "createdAt" <= ${params.periodEnd}
      `,
      this.prisma.$queryRaw<ProviderBreakdownRow[]>`
        SELECT
          "providerId" AS provider_id,
          "modelId" AS model_id,
          COUNT(*)::bigint AS requests,
          COUNT(*) FILTER (WHERE "status" = 'FAILED')::bigint AS errors,
          COALESCE(AVG("latencyMs"), 0)::float8 AS avg_latency_ms,
          COALESCE(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY "latencyMs"), 0)::float8 AS p50_latency_ms,
          COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY "latencyMs"), 0)::float8 AS p95_latency_ms,
          COALESCE(SUM("costAmount"), 0) AS known_spend_usd,
          COALESCE(SUM(CASE WHEN "usageSource" = 'REPORTED' THEN COALESCE("inputTokens", 0) ELSE 0 END), 0)::bigint AS reported_input_tokens,
          COALESCE(SUM(CASE WHEN "usageSource" = 'REPORTED' THEN COALESCE("outputTokens", 0) ELSE 0 END), 0)::bigint AS reported_output_tokens,
          COUNT(*) FILTER (WHERE "fallbackUsed" = true)::bigint AS fallback_count
        FROM "UsageRecord"
        WHERE "createdAt" >= ${params.periodStart} AND "createdAt" <= ${params.periodEnd}
        GROUP BY "providerId", "modelId"
        ORDER BY requests DESC
      `,
      this.prisma.$queryRaw<TeamBreakdownRow[]>`
        SELECT
          t."id" AS tenant_id,
          t."name" AS tenant_name,
          t."slug" AS tenant_slug,
          t."status" AS status,
          t."dailyBudgetUsd" AS daily_budget_usd,
          t."monthlyBudgetUsd" AS monthly_budget_usd,
          COUNT(u."id")::bigint AS requests,
          COUNT(u."id") FILTER (WHERE u."status" = 'SUCCEEDED')::bigint AS successful_requests,
          COUNT(u."id") FILTER (WHERE u."status" = 'FAILED')::bigint AS failed_requests,
          COALESCE(SUM(CASE WHEN u."usageSource" = 'REPORTED' THEN COALESCE(u."totalTokens", COALESCE(u."inputTokens", 0) + COALESCE(u."outputTokens", 0)) ELSE 0 END), 0)::bigint AS reported_tokens,
          COALESCE(SUM(CASE WHEN u."usageSource" = 'ESTIMATED' THEN COALESCE(u."totalTokens", COALESCE(u."inputTokens", 0) + COALESCE(u."outputTokens", 0)) ELSE 0 END), 0)::bigint AS estimated_tokens,
          COALESCE(SUM(u."costAmount"), 0) AS known_spend_usd,
          COUNT(u."id") FILTER (WHERE u."id" IS NOT NULL AND u."costAmount" IS NULL)::bigint AS unknown_cost_requests
        FROM "Tenant" t
        LEFT JOIN "UsageRecord" u
          ON u."tenantId" = t."id"
          AND u."createdAt" >= ${params.periodStart}
          AND u."createdAt" <= ${params.periodEnd}
        GROUP BY t."id"
        ORDER BY known_spend_usd DESC, requests DESC, t."createdAt" DESC
      `,
      this.prisma.tenant.count({ where: { status: 'ACTIVE' } }),
    ]);

    const t = totalsRows[0];
    const totalRequests = Number(t?.total_requests ?? 0n);
    const successfulRequests = Number(t?.successful_requests ?? 0n);
    const failedRequests = Number(t?.failed_requests ?? 0n);
    const fallbackCount = Number(t?.fallback_count ?? 0n);

    return {
      range: params.range,
      periodStart: params.periodStart.toISOString(),
      periodEnd: params.periodEnd.toISOString(),
      totalRequests,
      successfulRequests,
      failedRequests,
      successRate: roundPct(successfulRequests, totalRequests),
      errorRate: roundPct(failedRequests, totalRequests),
      fallbackCount,
      fallbackRate: roundPct(fallbackCount, totalRequests),
      reportedInputTokens: Number(t?.reported_input_tokens ?? 0n),
      reportedOutputTokens: Number(t?.reported_output_tokens ?? 0n),
      estimatedTokens: Number(t?.estimated_tokens ?? 0n),
      knownTotalCostUsd: new Prisma.Decimal(t?.known_total_cost ?? 0).toString(),
      unknownCostRequests: Number(t?.unknown_cost_requests ?? 0n),
      avgLatencyMs: Number((t?.avg_latency_ms ?? 0).toFixed(2)),
      p50LatencyMs: Number((t?.p50_latency_ms ?? 0).toFixed(2)),
      p95LatencyMs: Number((t?.p95_latency_ms ?? 0).toFixed(2)),
      activeTenants,
      configuredProviders: params.configuredProviders,
      providerBreakdown: providerRows.map((row) => {
        const reqs = Number(row.requests);
        const errs = Number(row.errors);
        return {
          providerId: row.provider_id,
          modelId: row.model_id,
          requests: reqs,
          errors: errs,
          successRate: roundPct(reqs - errs, reqs),
          avgLatencyMs: Number((row.avg_latency_ms ?? 0).toFixed(2)),
          p50LatencyMs: Number((row.p50_latency_ms ?? 0).toFixed(2)),
          p95LatencyMs: Number((row.p95_latency_ms ?? 0).toFixed(2)),
          knownSpendUsd: new Prisma.Decimal(row.known_spend_usd ?? 0).toString(),
          reportedInputTokens: Number(row.reported_input_tokens),
          reportedOutputTokens: Number(row.reported_output_tokens),
          fallbackCount: Number(row.fallback_count),
        };
      }),
      teamBreakdown: teamRows.map((row) => ({
        tenantId: row.tenant_id,
        tenantName: row.tenant_name,
        tenantSlug: row.tenant_slug,
        status: row.status,
        requests: Number(row.requests),
        successfulRequests: Number(row.successful_requests),
        failedRequests: Number(row.failed_requests),
        reportedTokens: Number(row.reported_tokens),
        estimatedTokens: Number(row.estimated_tokens),
        knownSpendUsd: new Prisma.Decimal(row.known_spend_usd ?? 0).toString(),
        unknownCostRequests: Number(row.unknown_cost_requests),
        dailyBudgetUsd: row.daily_budget_usd ? row.daily_budget_usd.toString() : null,
        monthlyBudgetUsd: row.monthly_budget_usd ? row.monthly_budget_usd.toString() : null,
      })),
    };
  }

  public async getTimeseries(params: {
    range: ObservabilityRange;
    periodStart: Date;
    periodEnd: Date;
    bucketInterval: 'hour' | 'day';
  }): Promise<ObservabilityTimeseriesResponse> {
    const unit = params.bucketInterval === 'hour' ? 'hour' : 'day';
    const rows = await this.prisma.$queryRaw<TimeseriesRow[]>`
      SELECT
        date_trunc(${unit}, "createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS bucket_start,
        COUNT(*)::bigint AS request_count,
        COUNT(*) FILTER (WHERE "status" = 'SUCCEEDED')::bigint AS successful_requests,
        COUNT(*) FILTER (WHERE "status" = 'FAILED')::bigint AS failed_requests,
        COALESCE(AVG("latencyMs"), 0)::float8 AS avg_latency_ms,
        COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY "latencyMs"), 0)::float8 AS p95_latency_ms,
        COUNT(*) FILTER (WHERE "fallbackUsed" = true)::bigint AS fallback_count,
        COALESCE(SUM("costAmount"), 0) AS known_cost_usd,
        COALESCE(SUM(CASE WHEN "usageSource" = 'REPORTED' THEN COALESCE("totalTokens", COALESCE("inputTokens", 0) + COALESCE("outputTokens", 0)) ELSE 0 END), 0)::bigint AS reported_tokens
      FROM "UsageRecord"
      WHERE "createdAt" >= ${params.periodStart} AND "createdAt" <= ${params.periodEnd}
      GROUP BY 1
      ORDER BY 1 ASC
    `;

    return {
      range: params.range,
      bucketInterval: params.bucketInterval,
      points: rows.map((row) => {
        const total = Number(row.request_count);
        const failed = Number(row.failed_requests);
        return {
          bucketStart: new Date(row.bucket_start).toISOString(),
          requestCount: total,
          successfulRequests: Number(row.successful_requests),
          failedRequests: failed,
          errorRate: roundPct(failed, total),
          avgLatencyMs: Number((row.avg_latency_ms ?? 0).toFixed(2)),
          p95LatencyMs: Number((row.p95_latency_ms ?? 0).toFixed(2)),
          fallbackCount: Number(row.fallback_count),
          knownCostUsd: new Prisma.Decimal(row.known_cost_usd ?? 0).toString(),
          reportedTokens: Number(row.reported_tokens),
        };
      }),
    };
  }

  public async getProviderAggregates(params: {
    periodStart: Date;
    periodEnd: Date;
  }): Promise<ProviderObservabilityAggregate[]> {
    const rows = await this.prisma.$queryRaw<ProviderAggregateRow[]>`
      SELECT
        "providerId" AS provider_id,
        COUNT(*)::bigint AS request_count,
        COUNT(*) FILTER (WHERE "status" = 'FAILED')::bigint AS error_count,
        COALESCE(AVG("latencyMs"), 0)::float8 AS avg_latency_ms,
        COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY "latencyMs"), 0)::float8 AS p95_latency_ms,
        COALESCE(SUM(GREATEST("attemptCount" - 1, 0)), 0)::bigint AS retry_count,
        COUNT(*) FILTER (WHERE "fallbackUsed" = true)::bigint AS fallback_count
      FROM "UsageRecord"
      WHERE "createdAt" >= ${params.periodStart} AND "createdAt" <= ${params.periodEnd}
      GROUP BY "providerId"
    `;

    return rows.map((row) => ({
      providerId: row.provider_id,
      requestCount: Number(row.request_count),
      errorCount: Number(row.error_count),
      avgLatencyMs: Number((row.avg_latency_ms ?? 0).toFixed(2)),
      p95LatencyMs: Number((row.p95_latency_ms ?? 0).toFixed(2)),
      retryCount: Number(row.retry_count),
      fallbackCount: Number(row.fallback_count),
    }));
  }

  public async listRequests(
    query: ObservabilityRequestsQuery & { periodStart?: Date; periodEnd?: Date },
  ): Promise<ObservabilityRequestsResponse> {
    const where: Prisma.UsageRecordWhereInput = {};
    if (query.tenantId) {
      where.tenantId = query.tenantId;
    }
    if (query.provider) {
      where.providerId = query.provider;
    }
    if (query.model) {
      where.modelId = query.model;
    }
    if (query.status) {
      where.status = query.status;
    }
    if (query.fallbackUsed !== undefined) {
      where.fallbackUsed = query.fallbackUsed;
    }
    if (query.periodStart || query.periodEnd) {
      where.createdAt = {
        ...(query.periodStart ? { gte: query.periodStart } : {}),
        ...(query.periodEnd ? { lte: query.periodEnd } : {}),
      };
    }

    const skip = (query.page - 1) * query.pageSize;
    const [records, total] = await this.prisma.$transaction([
      this.prisma.usageRecord.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.pageSize,
        include: {
          tenant: {
            select: { name: true, slug: true },
          },
        },
      }),
      this.prisma.usageRecord.count({ where }),
    ]);

    return {
      data: records.map((r) => ({
        requestId: r.requestId,
        tenantId: r.tenantId,
        tenantName: r.tenant.name,
        tenantSlug: r.tenant.slug,
        requestedModelAlias: r.requestedModelAlias,
        providerId: r.providerId,
        modelId: r.modelId,
        attemptCount: r.attemptCount,
        fallbackUsed: r.fallbackUsed,
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        usageSource: r.usageSource,
        costAmount: r.costAmount ? r.costAmount.toString() : null,
        latencyMs: r.latencyMs,
        status: r.status,
        errorCode: r.errorCode,
        traceId: r.traceId,
        createdAt: r.createdAt.toISOString(),
      })),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
      },
    };
  }
}

export class InMemoryObservabilityRepository implements ObservabilityRepository {
  constructor(
    private readonly accountingRepo: InMemoryAccountingRepository,
    private readonly authRepo: InMemoryAuthRepository,
  ) {}

  public getOverview(params: {
    range: ObservabilityRange;
    periodStart: Date;
    periodEnd: Date;
    configuredProviders: string[];
  }): Promise<ObservabilityOverview> {
    const records = [...this.accountingRepo.usageRecords.values()].filter(
      (r) => r.createdAt >= params.periodStart && r.createdAt <= params.periodEnd,
    );

    const totalRequests = records.length;
    const successfulRequests = records.filter((r) => r.status === 'SUCCEEDED').length;
    const failedRequests = records.filter((r) => r.status === 'FAILED').length;
    const fallbackCount = records.filter((r) => r.fallbackUsed).length;

    let reportedInputTokens = 0;
    let reportedOutputTokens = 0;
    let estimatedTokens = 0;
    let knownTotalCost = new Prisma.Decimal(0);
    let unknownCostRequests = 0;
    let latencySum = 0;
    const latencies: number[] = [];

    const byProviderModel = new Map<string, typeof records>();
    const byTenant = new Map<string, typeof records>();

    for (const r of records) {
      if (r.usageSource === 'REPORTED') {
        reportedInputTokens += r.inputTokens ?? 0;
        reportedOutputTokens += r.outputTokens ?? 0;
      } else if (r.usageSource === 'ESTIMATED') {
        estimatedTokens += r.totalTokens ?? (r.inputTokens ?? 0) + (r.outputTokens ?? 0);
      }

      if (r.costAmount !== null) {
        knownTotalCost = knownTotalCost.plus(r.costAmount);
      } else {
        unknownCostRequests += 1;
      }

      latencySum += r.latencyMs;
      latencies.push(r.latencyMs);

      const pmKey = `${r.providerId}::${r.modelId}`;
      const pmList = byProviderModel.get(pmKey) ?? [];
      pmList.push(r);
      byProviderModel.set(pmKey, pmList);

      const tList = byTenant.get(r.tenantId) ?? [];
      tList.push(r);
      byTenant.set(r.tenantId, tList);
    }

    latencies.sort((a, b) => a - b);

    const providerBreakdown: ProviderBreakdownSummary[] = [...byProviderModel.entries()].map(
      ([, group]) => {
        const first = group[0];
        const reqs = group.length;
        const errs = group.filter((r) => r.status === 'FAILED').length;
        const gLatencies = group.map((r) => r.latencyMs).sort((a, b) => a - b);
        const gLatSum = group.reduce((s, r) => s + r.latencyMs, 0);
        const spend = group.reduce(
          (acc, r) => (r.costAmount ? acc.plus(r.costAmount) : acc),
          new Prisma.Decimal(0),
        );
        return {
          providerId: first?.providerId ?? 'unknown',
          modelId: first?.modelId ?? 'unknown',
          requests: reqs,
          errors: errs,
          successRate: roundPct(reqs - errs, reqs),
          avgLatencyMs: roundAvg(gLatSum, reqs),
          p50LatencyMs: computePercentile(gLatencies, 50),
          p95LatencyMs: computePercentile(gLatencies, 95),
          knownSpendUsd: spend.toString(),
          reportedInputTokens: group
            .filter((r) => r.usageSource === 'REPORTED')
            .reduce((s, r) => s + (r.inputTokens ?? 0), 0),
          reportedOutputTokens: group
            .filter((r) => r.usageSource === 'REPORTED')
            .reduce((s, r) => s + (r.outputTokens ?? 0), 0),
          fallbackCount: group.filter((r) => r.fallbackUsed).length,
        };
      },
    );

    const tenants = [...this.authRepo.tenants.values()];
    const activeTenants = tenants.filter((t) => t.status === 'ACTIVE').length;
    const teamBreakdown: TeamBreakdownSummary[] = tenants.map((tenant) => {
      const tRecords = byTenant.get(tenant.id) ?? [];
      const budgetCfg = this.accountingRepo.tenantBudgets.get(tenant.id);
      const spend = tRecords.reduce(
        (acc, r) => (r.costAmount ? acc.plus(r.costAmount) : acc),
        new Prisma.Decimal(0),
      );
      return {
        tenantId: tenant.id,
        tenantName: tenant.name,
        tenantSlug: tenant.slug,
        status: tenant.status,
        requests: tRecords.length,
        successfulRequests: tRecords.filter((r) => r.status === 'SUCCEEDED').length,
        failedRequests: tRecords.filter((r) => r.status === 'FAILED').length,
        reportedTokens: tRecords
          .filter((r) => r.usageSource === 'REPORTED')
          .reduce((s, r) => s + (r.totalTokens ?? (r.inputTokens ?? 0) + (r.outputTokens ?? 0)), 0),
        estimatedTokens: tRecords
          .filter((r) => r.usageSource === 'ESTIMATED')
          .reduce((s, r) => s + (r.totalTokens ?? (r.inputTokens ?? 0) + (r.outputTokens ?? 0)), 0),
        knownSpendUsd: spend.toString(),
        unknownCostRequests: tRecords.filter((r) => r.costAmount === null).length,
        dailyBudgetUsd: budgetCfg?.dailyBudgetUsd ? budgetCfg.dailyBudgetUsd.toString() : null,
        monthlyBudgetUsd: budgetCfg?.monthlyBudgetUsd
          ? budgetCfg.monthlyBudgetUsd.toString()
          : null,
      };
    });

    return Promise.resolve({
      range: params.range,
      periodStart: params.periodStart.toISOString(),
      periodEnd: params.periodEnd.toISOString(),
      totalRequests,
      successfulRequests,
      failedRequests,
      successRate: roundPct(successfulRequests, totalRequests),
      errorRate: roundPct(failedRequests, totalRequests),
      fallbackCount,
      fallbackRate: roundPct(fallbackCount, totalRequests),
      reportedInputTokens,
      reportedOutputTokens,
      estimatedTokens,
      knownTotalCostUsd: knownTotalCost.toString(),
      unknownCostRequests,
      avgLatencyMs: roundAvg(latencySum, totalRequests),
      p50LatencyMs: computePercentile(latencies, 50),
      p95LatencyMs: computePercentile(latencies, 95),
      activeTenants,
      configuredProviders: params.configuredProviders,
      providerBreakdown,
      teamBreakdown,
    });
  }

  public getTimeseries(params: {
    range: ObservabilityRange;
    periodStart: Date;
    periodEnd: Date;
    bucketInterval: 'hour' | 'day';
  }): Promise<ObservabilityTimeseriesResponse> {
    const records = [...this.accountingRepo.usageRecords.values()].filter(
      (r) => r.createdAt >= params.periodStart && r.createdAt <= params.periodEnd,
    );

    const buckets = new Map<string, typeof records>();
    for (const r of records) {
      const d = new Date(r.createdAt);
      if (params.bucketInterval === 'hour') {
        d.setUTCMinutes(0, 0, 0);
      } else {
        d.setUTCHours(0, 0, 0, 0);
      }
      const key = d.toISOString();
      const list = buckets.get(key) ?? [];
      list.push(r);
      buckets.set(key, list);
    }

    const points: ObservabilityTimeseriesPoint[] = [...buckets.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([bucketStart, group]) => {
        const total = group.length;
        const succeeded = group.filter((r) => r.status === 'SUCCEEDED').length;
        const failed = group.filter((r) => r.status === 'FAILED').length;
        const latSum = group.reduce((s, r) => s + r.latencyMs, 0);
        const sortedLat = group.map((r) => r.latencyMs).sort((a, b) => a - b);
        const cost = group.reduce(
          (acc, r) => (r.costAmount ? acc.plus(r.costAmount) : acc),
          new Prisma.Decimal(0),
        );
        return {
          bucketStart,
          requestCount: total,
          successfulRequests: succeeded,
          failedRequests: failed,
          errorRate: roundPct(failed, total),
          avgLatencyMs: roundAvg(latSum, total),
          p95LatencyMs: computePercentile(sortedLat, 95),
          fallbackCount: group.filter((r) => r.fallbackUsed).length,
          knownCostUsd: cost.toString(),
          reportedTokens: group
            .filter((r) => r.usageSource === 'REPORTED')
            .reduce(
              (s, r) => s + (r.totalTokens ?? (r.inputTokens ?? 0) + (r.outputTokens ?? 0)),
              0,
            ),
        };
      });

    return Promise.resolve({
      range: params.range,
      bucketInterval: params.bucketInterval,
      points,
    });
  }

  public getProviderAggregates(params: {
    periodStart: Date;
    periodEnd: Date;
  }): Promise<ProviderObservabilityAggregate[]> {
    const records = [...this.accountingRepo.usageRecords.values()].filter(
      (r) => r.createdAt >= params.periodStart && r.createdAt <= params.periodEnd,
    );
    const byProvider = new Map<string, typeof records>();
    for (const r of records) {
      const list = byProvider.get(r.providerId) ?? [];
      list.push(r);
      byProvider.set(r.providerId, list);
    }

    return Promise.resolve(
      [...byProvider.entries()].map(([providerId, group]) => {
        const sortedLat = group.map((r) => r.latencyMs).sort((a, b) => a - b);
        const latSum = group.reduce((s, r) => s + r.latencyMs, 0);
        return {
          providerId,
          requestCount: group.length,
          errorCount: group.filter((r) => r.status === 'FAILED').length,
          avgLatencyMs: roundAvg(latSum, group.length),
          p95LatencyMs: computePercentile(sortedLat, 95),
          retryCount: group.reduce((s, r) => s + Math.max(0, r.attemptCount - 1), 0),
          fallbackCount: group.filter((r) => r.fallbackUsed).length,
        };
      }),
    );
  }

  public listRequests(
    query: ObservabilityRequestsQuery & { periodStart?: Date; periodEnd?: Date },
  ): Promise<ObservabilityRequestsResponse> {
    let items = [...this.accountingRepo.usageRecords.values()];
    if (query.tenantId) {
      items = items.filter((r) => r.tenantId === query.tenantId);
    }
    if (query.provider) {
      items = items.filter((r) => r.providerId === query.provider);
    }
    if (query.model) {
      items = items.filter((r) => r.modelId === query.model);
    }
    if (query.status) {
      items = items.filter((r) => r.status === query.status);
    }
    if (query.fallbackUsed !== undefined) {
      items = items.filter((r) => r.fallbackUsed === query.fallbackUsed);
    }
    if (query.periodStart) {
      const start = query.periodStart;
      items = items.filter((r) => r.createdAt >= start);
    }
    if (query.periodEnd) {
      const end = query.periodEnd;
      items = items.filter((r) => r.createdAt <= end);
    }

    items.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const total = items.length;
    const startIdx = (query.page - 1) * query.pageSize;
    const paged = items.slice(startIdx, startIdx + query.pageSize);

    const data: ObservabilityRequestItem[] = paged.map((r) => {
      const tenant = this.authRepo.tenants.get(r.tenantId);
      return {
        requestId: r.requestId,
        tenantId: r.tenantId,
        tenantName: tenant?.name ?? 'Unknown',
        tenantSlug: tenant?.slug ?? 'unknown',
        requestedModelAlias: r.requestedModelAlias,
        providerId: r.providerId,
        modelId: r.modelId,
        attemptCount: r.attemptCount,
        fallbackUsed: r.fallbackUsed,
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        usageSource: r.usageSource,
        costAmount: r.costAmount ? r.costAmount.toString() : null,
        latencyMs: r.latencyMs,
        status: r.status,
        errorCode: r.errorCode,
        traceId: r.traceId,
        createdAt: r.createdAt.toISOString(),
      };
    });

    return Promise.resolve({
      data,
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
      },
    });
  }
}

export class ObservabilityService {
  constructor(
    private readonly repo: ObservabilityRepository,
    private readonly circuitBreaker: CircuitBreakerManager,
    private readonly concurrencyLimiter: ProviderConcurrencyLimiter,
    private readonly configuredProviders: string[],
  ) {}

  public async getOverview(range: ObservabilityRange = '24h'): Promise<ObservabilityOverview> {
    const { periodStart, periodEnd } = getRangeWindow(range);
    return this.repo.getOverview({
      range,
      periodStart,
      periodEnd,
      configuredProviders: this.configuredProviders,
    });
  }

  public async getTimeseries(
    range: ObservabilityRange = '24h',
  ): Promise<ObservabilityTimeseriesResponse> {
    const { periodStart, periodEnd, bucketInterval } = getRangeWindow(range);
    return this.repo.getTimeseries({
      range,
      periodStart,
      periodEnd,
      bucketInterval,
    });
  }

  public async getProviders(
    range: ObservabilityRange = '24h',
  ): Promise<ObservabilityProvidersResponse> {
    const { periodStart, periodEnd } = getRangeWindow(range);
    const aggregates = await this.repo.getProviderAggregates({ periodStart, periodEnd });
    const aggMap = new Map(aggregates.map((a) => [a.providerId, a]));

    const allProviderIds = Array.from(
      new Set([...this.configuredProviders, ...aggregates.map((a) => a.providerId)]),
    );

    const providers: ObservabilityProviderStatus[] = await Promise.all(
      allProviderIds.map(async (providerId) => {
        const agg = aggMap.get(providerId);
        const circuitState = await this.circuitBreaker.getStateSnapshot(providerId);
        const concurrency = this.concurrencyLimiter.getStatusSnapshot(providerId);
        const requestCount = agg?.requestCount ?? 0;
        const errorCount = agg?.errorCount ?? 0;

        return {
          providerId,
          configured: this.configuredProviders.includes(providerId),
          circuitState,
          activeRequests: concurrency.activeRequests,
          queuedRequests: concurrency.queuedRequests,
          configuredConcurrency: concurrency.configuredConcurrency,
          requestCount,
          errorCount,
          successRate: roundPct(requestCount - errorCount, requestCount),
          avgLatencyMs: agg?.avgLatencyMs ?? 0,
          p95LatencyMs: agg?.p95LatencyMs ?? 0,
          retryCount: agg?.retryCount ?? 0,
          fallbackCount: agg?.fallbackCount ?? 0,
        };
      }),
    );

    return { providers };
  }

  public async listRequests(
    query: ObservabilityRequestsQuery,
  ): Promise<ObservabilityRequestsResponse> {
    const window = query.range ? getRangeWindow(query.range) : undefined;
    return this.repo.listRequests({
      ...query,
      ...(window ? { periodStart: window.periodStart, periodEnd: window.periodEnd } : {}),
    });
  }
}
