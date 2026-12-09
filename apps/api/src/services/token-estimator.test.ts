import { describe, expect, it } from 'vitest';
import { Utf8TokenEstimator } from './token-estimator.js';

describe('Utf8TokenEstimator', () => {
  const estimator = new Utf8TokenEstimator({
    charsPerToken: 4,
    messageOverheadTokens: 4,
    defaultMaxTokens: 1024,
  });

  it('returns 0 for empty message lists', () => {
    expect(estimator.estimateInputTokens([])).toBe(0);
  });

  it('estimates single, multiple, and multi-byte UTF-8 messages conservatively', () => {
    // "abcd" = 4 bytes -> ceil(4/4) + 4 overhead = 5
    expect(estimator.estimateInputTokens([{ role: 'user', content: 'abcd' }])).toBe(5);

    // Multiple messages add overhead per message
    expect(
      estimator.estimateInputTokens([
        { role: 'system', content: 'abcd' },
        { role: 'user', content: 'abcdefgh' },
      ]),
    ).toBe(3 + 8);

    // Multi-byte UTF-8 emoji: "🚀" is 4 UTF-8 bytes
    expect(estimator.estimateInputTokens([{ role: 'user', content: '🚀🚀' }])).toBe(2 + 4);
  });

  it('uses requested max_tokens when supplied and falls back to defaultMaxTokens', () => {
    expect(
      estimator.estimateForReservation([{ role: 'user', content: 'hello' }], 256)
        .maximumOutputTokens,
    ).toBe(256);

    expect(
      estimator.estimateForReservation([{ role: 'user', content: 'hello' }]).maximumOutputTokens,
    ).toBe(1024);
  });
});
