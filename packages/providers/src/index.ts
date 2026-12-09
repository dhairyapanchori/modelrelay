/**
 * Provider abstraction boundary for ModelRelay.
 *
 * Phase 1 establishes the interface contracts only; concrete provider adapters
 * (OpenAI, Anthropic, Gemini, etc.) will be implemented in later phases.
 */

export type ProviderId = 'openai' | 'anthropic' | 'google' | 'azure-openai' | 'custom';

export type ProviderCapability = 'chat' | 'streaming' | 'embeddings' | 'tool_calling';

export interface ProviderDescriptor {
  readonly id: ProviderId;
  readonly displayName: string;
  readonly capabilities: readonly ProviderCapability[];
}

export interface ProviderAdapter {
  readonly descriptor: ProviderDescriptor;
  /**
   * Validates that adapter-specific configuration is well-formed.
   * Does not perform network calls.
   */
  validateConfig(config: Record<string, unknown>): boolean;
}
