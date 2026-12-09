import { ConflictError } from '@modelrelay/core';
import { describe, expect, it } from 'vitest';
import { InMemoryAccountingRepository } from '../test-helpers/in-memory-accounting.js';
import { PricingService } from './pricing.js';

describe('PricingService', () => {
  it('creates pricing versions, deactivates prior active versions, and preserves history', async () => {
    const repo = new InMemoryAccountingRepository();
    const service = new PricingService(repo);

    const v1 = await service.createPricingVersion({
      providerId: 'openai',
      modelId: 'gpt-6.2-sol',
      inputPricePerMillion: '2.00',
      outputPricePerMillion: '8.00',
      currency: 'USD',
      version: 'test-v1',
    });
    expect(v1.isActive).toBe(true);
    expect(v1.inputPricePerMillion).toBe('2.00000000');

    const v2 = await service.createPricingVersion({
      providerId: 'openai',
      modelId: 'gpt-6.2-sol',
      inputPricePerMillion: '1.50',
      outputPricePerMillion: '6.00',
      currency: 'USD',
      version: 'test-v2',
    });
    expect(v2.isActive).toBe(true);

    const all = await service.listPricing();
    expect(all).toHaveLength(2);
    expect(all.filter((p) => p.isActive)).toHaveLength(1);
    expect(all.find((p) => p.version === 'test-v1')?.isActive).toBe(false);
    expect(all.find((p) => p.version === 'test-v2')?.isActive).toBe(true);
  });

  it('rejects duplicate version for the same provider and model', async () => {
    const repo = new InMemoryAccountingRepository();
    const service = new PricingService(repo);

    await service.createPricingVersion({
      providerId: 'anthropic',
      modelId: 'claude-sonnet-5-5',
      inputPricePerMillion: '3.00',
      outputPricePerMillion: '15.00',
      currency: 'USD',
      version: 'v1',
    });

    await expect(
      service.createPricingVersion({
        providerId: 'anthropic',
        modelId: 'claude-sonnet-5-5',
        inputPricePerMillion: '3.50',
        outputPricePerMillion: '16.00',
        currency: 'USD',
        version: 'v1',
      }),
    ).rejects.toBeInstanceOf(ConflictError);
  });
});
