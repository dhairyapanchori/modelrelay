import { Prisma } from '@prisma/client';
import { BudgetExceededError, ModelPricingNotConfiguredError } from '@modelrelay/core';
import { describe, expect, it } from 'vitest';
import { InMemoryAccountingRepository } from '../test-helpers/in-memory-accounting.js';
import { BudgetReservationService, getUtcDailyPeriodBounds } from './budget-reservations.js';
import { formatUsd } from './cost-calculator.js';
import { PricingService } from './pricing.js';
import { Utf8TokenEstimator } from './token-estimator.js';

function createFixture() {
  const repo = new InMemoryAccountingRepository();
  repo.linkTenant('ten_1');
  const pricingService = new PricingService(repo);
  const estimator = new Utf8TokenEstimator({
    charsPerToken: 4,
    messageOverheadTokens: 4,
    defaultMaxTokens: 1000,
  });
  const budgetService = new BudgetReservationService(repo, pricingService, estimator, {
    bufferBps: 1500,
    ttlSeconds: 1200,
  });
  return { repo, pricingService, budgetService };
}

describe('BudgetReservationService & Settlement', () => {
  it('fails closed with MODEL_PRICING_NOT_CONFIGURED when budget is set without active pricing', async () => {
    const { repo, budgetService } = createFixture();
    await budgetService.updateTenantBudgets('ten_1', { dailyBudgetUsd: '5.00' });

    await expect(
      budgetService.prepareAndReserve({
        requestId: 'req-no-price',
        tenantId: 'ten_1',
        apiKeyId: 'key_1',
        providerId: 'openai',
        modelId: 'gpt-6.2-sol',
        messages: [{ role: 'user', content: 'Hello' }],
      }),
    ).rejects.toBeInstanceOf(ModelPricingNotConfiguredError);

    expect(repo.reservations.size).toBe(0);
  });

  it('reserves daily and monthly budgets atomically, rolls back daily if monthly fails, and enforces concurrent limits', async () => {
    const { repo, pricingService, budgetService } = createFixture();
    await pricingService.createPricingVersion({
      providerId: 'openai',
      modelId: 'gpt-6.2-sol',
      inputPricePerMillion: '1000.00',
      outputPricePerMillion: '1000.00',
      currency: 'USD',
      version: 'test-high',
    });

    // Request with ~1000 max tokens costs ~$1.005 * 1.15 = ~$1.15575
    // Set daily = 5.00, monthly = 1.50 -> 1st succeeds, 2nd fails monthly & rolls back daily!
    await budgetService.updateTenantBudgets('ten_1', {
      dailyBudgetUsd: '5.00',
      monthlyBudgetUsd: '1.50',
    });

    const now = new Date('2026-12-09T12:00:00.000Z');
    const first = await budgetService.prepareAndReserve({
      requestId: 'req-1',
      tenantId: 'ten_1',
      apiKeyId: 'key_1',
      providerId: 'openai',
      modelId: 'gpt-6.2-sol',
      messages: [{ role: 'user', content: 'Hello' }],
      requestedMaxTokens: 1000,
      now,
    });
    expect(first.reservation?.status).toBe('RESERVED');

    // Concurrent / second request exceeds monthly (1.50) even though daily (5.00) has room
    await expect(
      budgetService.prepareAndReserve({
        requestId: 'req-2',
        tenantId: 'ten_1',
        apiKeyId: 'key_1',
        providerId: 'openai',
        modelId: 'gpt-6.2-sol',
        messages: [{ role: 'user', content: 'Hello' }],
        requestedMaxTokens: 1000,
        now,
      }),
    ).rejects.toBeInstanceOf(BudgetExceededError);

    // Daily reserved amount must still reflect ONLY req-1 (not req-2)
    const dailyBounds = getUtcDailyPeriodBounds(now);
    const dailyPeriod = await repo.getBudgetPeriod('ten_1', 'DAILY', dailyBounds.periodStart);
    expect(dailyPeriod?.reservedAmount.toFixed(8)).toBe(
      first.reservation?.reservedAmount.toFixed(8),
    );
  });

  it('supports idempotent reservation, settlement (including overage), failure release, and expiry', async () => {
    const { repo, pricingService, budgetService } = createFixture();
    const pricing = await pricingService.createPricingVersion({
      providerId: 'openai',
      modelId: 'gpt-6.2-sol',
      inputPricePerMillion: '10.00',
      outputPricePerMillion: '20.00',
      currency: 'USD',
      version: 'v1',
    });
    await budgetService.updateTenantBudgets('ten_1', { dailyBudgetUsd: '10.00' });

    const now = new Date('2026-12-09T12:00:00.000Z');
    const first = await budgetService.prepareAndReserve({
      requestId: 'req-idem',
      tenantId: 'ten_1',
      apiKeyId: 'key_1',
      providerId: 'openai',
      modelId: 'gpt-6.2-sol',
      messages: [{ role: 'user', content: 'Test' }],
      requestedMaxTokens: 100,
      now,
    });
    const dup = await budgetService.prepareAndReserve({
      requestId: 'req-idem',
      tenantId: 'ten_1',
      apiKeyId: 'key_1',
      providerId: 'openai',
      modelId: 'gpt-6.2-sol',
      messages: [{ role: 'user', content: 'Test' }],
      requestedMaxTokens: 100,
      now,
    });
    expect(dup.reservation?.id).toBe(first.reservation?.id);

    // Settle with actual cost > reserved (overage must be recorded faithfully)
    const actualCost = new Prisma.Decimal('0.05000000');
    await repo.settleReservationAndRecordUsage({
      requestId: 'req-idem',
      tenantId: 'ten_1',
      apiKeyId: 'key_1',
      providerId: 'openai',
      modelId: 'gpt-6.2-sol',
      reservationId: first.reservation?.id ?? null,
      pricingId: pricing.id,
      pricingVersion: pricing.version,
      inputTokens: 1000,
      outputTokens: 2000,
      totalTokens: 3000,
      usageSource: 'REPORTED',
      costAmount: actualCost,
      currency: 'USD',
      latencyMs: 50,
    });

    // Duplicate settlement must NOT double-charge
    await repo.settleReservationAndRecordUsage({
      requestId: 'req-idem',
      tenantId: 'ten_1',
      apiKeyId: 'key_1',
      providerId: 'openai',
      modelId: 'gpt-6.2-sol',
      reservationId: first.reservation?.id ?? null,
      pricingId: pricing.id,
      pricingVersion: pricing.version,
      inputTokens: 1000,
      outputTokens: 2000,
      totalTokens: 3000,
      usageSource: 'REPORTED',
      costAmount: actualCost,
      currency: 'USD',
      latencyMs: 50,
    });

    const summary = await budgetService.getTenantBudgetSummary('ten_1', now);
    expect(summary.dailySpentUsd).toBe('0.05000000');
    expect(summary.dailyReservedUsd).toBe('0.00000000');

    // Reserve another and release on failure (twice -> idempotent)
    const failRes = await budgetService.prepareAndReserve({
      requestId: 'req-fail',
      tenantId: 'ten_1',
      apiKeyId: 'key_1',
      providerId: 'openai',
      modelId: 'gpt-6.2-sol',
      messages: [{ role: 'user', content: 'Fail' }],
      requestedMaxTokens: 100,
      now,
    });
    await repo.releaseReservationAndRecordFailure({
      requestId: 'req-fail',
      tenantId: 'ten_1',
      apiKeyId: 'key_1',
      providerId: 'openai',
      modelId: 'gpt-6.2-sol',
      reservationId: failRes.reservation?.id ?? null,
      pricingId: pricing.id,
      pricingVersion: pricing.version,
      latencyMs: 25,
      errorCode: 'PROVIDER_TIMEOUT',
    });
    await repo.releaseReservationAndRecordFailure({
      requestId: 'req-fail',
      tenantId: 'ten_1',
      apiKeyId: 'key_1',
      providerId: 'openai',
      modelId: 'gpt-6.2-sol',
      reservationId: failRes.reservation?.id ?? null,
      pricingId: pricing.id,
      pricingVersion: pricing.version,
      latencyMs: 25,
      errorCode: 'PROVIDER_TIMEOUT',
    });
    const afterRelease = await budgetService.getTenantBudgetSummary('ten_1', now);
    expect(afterRelease.dailyReservedUsd).toBe('0.00000000');

    // Reserve and expire
    await budgetService.prepareAndReserve({
      requestId: 'req-expire',
      tenantId: 'ten_1',
      apiKeyId: 'key_1',
      providerId: 'openai',
      modelId: 'gpt-6.2-sol',
      messages: [{ role: 'user', content: 'Expire' }],
      requestedMaxTokens: 100,
      now,
    });
    const expiredCount = await budgetService.expireDueReservations(
      new Date(now.getTime() + 1300 * 1000),
    );
    expect(expiredCount).toBe(1);
    const expiredRecord = await repo.findReservationByRequestId('req-expire');
    expect(expiredRecord?.status).toBe('EXPIRED');
    const periodAfterExpire = await repo.getBudgetPeriod(
      'ten_1',
      'DAILY',
      getUtcDailyPeriodBounds(now).periodStart,
    );
    expect(periodAfterExpire).not.toBeNull();
    if (periodAfterExpire) {
      expect(formatUsd(periodAfterExpire.reservedAmount)).toBe('0.00000000');
    }
  });

  it('moves budgeted requests with ESTIMATED or UNKNOWN usage to RECONCILIATION_REQUIRED', async () => {
    const { repo, pricingService, budgetService } = createFixture();
    const pricing = await pricingService.createPricingVersion({
      providerId: 'mock',
      modelId: 'mock-1',
      inputPricePerMillion: '1.00',
      outputPricePerMillion: '2.00',
      currency: 'USD',
      version: 'mock-v1',
    });
    await budgetService.updateTenantBudgets('ten_1', { dailyBudgetUsd: '5.00' });

    const now = new Date('2026-12-09T12:00:00.000Z');
    const reserved = await budgetService.prepareAndReserve({
      requestId: 'req-est',
      tenantId: 'ten_1',
      apiKeyId: 'key_1',
      providerId: 'mock',
      modelId: 'mock-1',
      messages: [{ role: 'user', content: 'Mock' }],
      requestedMaxTokens: 100,
      now,
    });

    const settled = await repo.settleReservationAndRecordUsage({
      requestId: 'req-est',
      tenantId: 'ten_1',
      apiKeyId: 'key_1',
      providerId: 'mock',
      modelId: 'mock-1',
      reservationId: reserved.reservation?.id ?? null,
      pricingId: pricing.id,
      pricingVersion: pricing.version,
      inputTokens: 5,
      outputTokens: 10,
      totalTokens: 15,
      usageSource: 'ESTIMATED',
      costAmount: null,
      currency: 'USD',
      latencyMs: 5,
    });

    expect(settled.reservation?.status).toBe('RECONCILIATION_REQUIRED');
    expect(settled.usage.usageSource).toBe('ESTIMATED');
    expect(settled.usage.costAmount).toBeNull();
  });
});
