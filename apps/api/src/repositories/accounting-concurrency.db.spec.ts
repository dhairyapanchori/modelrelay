import { Prisma, PrismaClient } from '@prisma/client';
import { BudgetExceededError } from '@modelrelay/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getUtcDailyPeriodBounds } from '../services/budget-reservations.js';
import { PrismaAccountingRepository } from './accounting-repository.js';
import { PrismaAuthRepository } from './auth-repository.js';

describe('PrismaAccountingRepository PostgreSQL concurrency', () => {
  const databaseUrl =
    process.env.DATABASE_URL ??
    'postgresql://modelrelay:modelrelay@127.0.0.1:5432/modelrelay?schema=public';
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  const authRepo = new PrismaAuthRepository(prisma);
  const accountingRepo = new PrismaAccountingRepository(prisma);

  let tenantId = '';
  let apiKeyId = '';
  let pricingId = '';

  beforeAll(async () => {
    const suffix = String(Date.now());
    const tenant = await authRepo.createTenant({
      name: `Concurrency Test ${suffix}`,
      slug: `concurrency-test-${suffix}`,
      requestsPerMinute: 600,
    });
    tenantId = tenant.id;

    const key = await authRepo.createApiKey({
      tenantId,
      name: 'Concurrency Key',
      keyPrefix: `mr_live_${suffix.slice(-12).padStart(12, '0')}`,
      keyHash: '0'.repeat(64),
      requestsPerMinute: 600,
      expiresAt: null,
    });
    apiKeyId = key.id;

    const pricing = await prisma.modelPricing.create({
      data: {
        providerId: 'test-provider',
        modelId: `test-model-${suffix}`,
        inputPricePerMillion: new Prisma.Decimal('1.00'),
        outputPricePerMillion: new Prisma.Decimal('1.00'),
        currency: 'USD',
        version: 'v1',
        effectiveAt: new Date(),
        isActive: true,
      },
    });
    pricingId = pricing.id;
  });

  afterAll(async () => {
    if (tenantId) {
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
    }
    if (pricingId) {
      await prisma.modelPricing.deleteMany({ where: { id: pricingId } });
    }
    await prisma.$disconnect();
  });

  it('allows only one of two simultaneous $0.70 reservations against a $1.00 daily budget', async () => {
    const now = new Date();
    const bounds = getUtcDailyPeriodBounds(now);
    const limit = new Prisma.Decimal('1.00');
    const amount = new Prisma.Decimal('0.70');
    const expiresAt = new Date(now.getTime() + 60_000);

    const results = await Promise.allSettled([
      accountingRepo.reserveBudgetAtomic({
        requestId: `conc-1-${String(Date.now())}`,
        tenantId,
        apiKeyId,
        pricingId,
        pricingVersion: 'v1',
        estimatedInputTokens: 10,
        maximumOutputTokens: 10,
        reservedAmount: amount,
        expiresAt,
        dailyPeriod: {
          periodStart: bounds.periodStart,
          periodEnd: bounds.periodEnd,
          limitAmount: limit,
        },
      }),
      accountingRepo.reserveBudgetAtomic({
        requestId: `conc-2-${String(Date.now())}`,
        tenantId,
        apiKeyId,
        pricingId,
        pricingVersion: 'v1',
        estimatedInputTokens: 10,
        maximumOutputTokens: 10,
        reservedAmount: amount,
        expiresAt,
        dailyPeriod: {
          periodStart: bounds.periodStart,
          periodEnd: bounds.periodEnd,
          limitAmount: limit,
        },
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(BudgetExceededError);
  });
});
