import type { ProviderAdapter, ProviderId } from './types.js';

export class DuplicateProviderError extends Error {
  public readonly providerId: ProviderId;

  constructor(providerId: ProviderId) {
    super(`Provider "${providerId}" is already registered`);
    this.name = 'DuplicateProviderError';
    this.providerId = providerId;
  }
}

export class ProviderNotRegisteredError extends Error {
  public readonly providerId: string;

  constructor(providerId: string) {
    super(`Provider "${providerId}" is not registered`);
    this.name = 'ProviderNotRegisteredError';
    this.providerId = providerId;
  }
}

export class ModelNotFoundError extends Error {
  public readonly modelAlias: string;

  constructor(modelAlias: string) {
    super(`Model "${modelAlias}" is not configured in ModelRelay`);
    this.name = 'ModelNotFoundError';
    this.modelAlias = modelAlias;
  }
}

export interface ModelAliasMapping {
  readonly alias: string;
  readonly providerId: ProviderId;
  readonly targetModel: string;
  readonly ownedBy: string;
  readonly created: number;
}

export interface ResolvedModel {
  readonly alias: string;
  readonly targetModel: string;
  readonly adapter: ProviderAdapter;
}

/**
 * Central registry for vendor-neutral provider adapters.
 */
export class ProviderRegistry {
  private readonly adapters = new Map<ProviderId, ProviderAdapter>();

  public register(adapter: ProviderAdapter): void {
    const id = adapter.descriptor.id;
    if (this.adapters.has(id)) {
      throw new DuplicateProviderError(id);
    }
    this.adapters.set(id, adapter);
  }

  public get(providerId: ProviderId): ProviderAdapter {
    const adapter = this.adapters.get(providerId);
    if (!adapter) {
      throw new ProviderNotRegisteredError(providerId);
    }
    return adapter;
  }

  public has(providerId: ProviderId): boolean {
    return this.adapters.has(providerId);
  }

  public list(): readonly ProviderAdapter[] {
    return Array.from(this.adapters.values());
  }
}

/**
 * Resolves gateway model aliases (e.g. "modelrelay/mock") to a registered
 * provider adapter and upstream model identifier.
 */
export class ModelResolver {
  private readonly aliases = new Map<string, ModelAliasMapping>();

  constructor(private readonly registry: ProviderRegistry) {}

  public registerAlias(mapping: ModelAliasMapping): void {
    if (this.aliases.has(mapping.alias)) {
      throw new Error(`Model alias "${mapping.alias}" is already registered`);
    }
    if (!this.registry.has(mapping.providerId)) {
      throw new ProviderNotRegisteredError(mapping.providerId);
    }
    this.aliases.set(mapping.alias, mapping);
  }

  public resolve(modelAlias: string): ResolvedModel {
    const mapping = this.aliases.get(modelAlias);
    if (!mapping) {
      throw new ModelNotFoundError(modelAlias);
    }
    const adapter = this.registry.get(mapping.providerId);
    return {
      alias: mapping.alias,
      targetModel: mapping.targetModel,
      adapter,
    };
  }

  public listAliases(): readonly ModelAliasMapping[] {
    return Array.from(this.aliases.values());
  }
}
