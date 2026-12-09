import type { ChatMessage } from '@modelrelay/contracts';

export interface TokenEstimationResult {
  estimatedInputTokens: number;
  maximumOutputTokens: number;
}

export interface TokenEstimator {
  estimateInputTokens(messages: readonly ChatMessage[]): number;
  estimateForReservation(
    messages: readonly ChatMessage[],
    requestedMaxTokens?: number,
  ): TokenEstimationResult;
}

export interface Utf8TokenEstimatorConfig {
  charsPerToken: number;
  messageOverheadTokens: number;
  defaultMaxTokens: number;
}

/**
 * Conservative UTF-8 byte-length token estimator used strictly for pre-call
 * budget reservation. Never recorded as provider-reported usage.
 */
export class Utf8TokenEstimator implements TokenEstimator {
  constructor(private readonly config: Utf8TokenEstimatorConfig) {}

  public estimateInputTokens(messages: readonly ChatMessage[]): number {
    if (messages.length === 0) {
      return 0;
    }

    let totalUtf8Bytes = 0;
    for (const message of messages) {
      totalUtf8Bytes += Buffer.byteLength(message.content, 'utf8');
    }

    const contentTokens = Math.ceil(totalUtf8Bytes / this.config.charsPerToken);
    const overheadTokens = messages.length * this.config.messageOverheadTokens;
    return contentTokens + overheadTokens;
  }

  public estimateForReservation(
    messages: readonly ChatMessage[],
    requestedMaxTokens?: number,
  ): TokenEstimationResult {
    return {
      estimatedInputTokens: this.estimateInputTokens(messages),
      maximumOutputTokens: requestedMaxTokens ?? this.config.defaultMaxTokens,
    };
  }
}
