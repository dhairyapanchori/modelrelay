import { describe, expect, it } from 'vitest';
import { applySafetyBufferBps, calculateUsageCost, formatUsd } from './cost-calculator.js';

describe('CostCalculator', () => {
  it('calculates exact input, output, and combined costs without floating-point drift', () => {
    const result = calculateUsageCost({
      inputTokens: 1000,
      outputTokens: 500,
      inputPricePerMillion: '2.00',
      outputPricePerMillion: '8.00',
    });

    expect(formatUsd(result.inputCost)).toBe('0.00200000');
    expect(formatUsd(result.outputCost)).toBe('0.00400000');
    expect(formatUsd(result.totalCost)).toBe('0.00600000');
  });

  it('handles zero tokens, very small costs, and high token counts', () => {
    const zero = calculateUsageCost({
      inputTokens: 0,
      outputTokens: 0,
      inputPricePerMillion: '3.00',
      outputPricePerMillion: '15.00',
    });
    expect(formatUsd(zero.totalCost)).toBe('0.00000000');

    const tiny = calculateUsageCost({
      inputTokens: 1,
      outputTokens: 1,
      inputPricePerMillion: '0.15',
      outputPricePerMillion: '0.60',
    });
    expect(formatUsd(tiny.totalCost)).toBe('0.00000075');

    const large = calculateUsageCost({
      inputTokens: 2_500_000,
      outputTokens: 1_250_000,
      inputPricePerMillion: '2.50',
      outputPricePerMillion: '10.00',
    });
    expect(formatUsd(large.totalCost)).toBe('18.75000000');
  });

  it('uses ROUND_HALF_UP at 8 decimal places and applies basis-point safety buffer', () => {
    const rounded = calculateUsageCost({
      inputTokens: 1,
      outputTokens: 0,
      inputPricePerMillion: '0.005',
      outputPricePerMillion: '0',
    });
    // 1 / 1_000_000 * 0.005 = 0.000000005 -> rounds half up to 0.00000001
    expect(formatUsd(rounded.totalCost)).toBe('0.00000001');

    const buffered = applySafetyBufferBps(
      calculateUsageCost({
        inputTokens: 1000,
        outputTokens: 500,
        inputPricePerMillion: '2',
        outputPricePerMillion: '8',
      }).totalCost,
      1500,
    );
    // 0.006 * 1.15 = 0.0069
    expect(formatUsd(buffered)).toBe('0.00690000');
  });
});
