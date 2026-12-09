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

export interface RouteCandidateInput {
  readonly providerId: ProviderId;
  readonly targetModel: string;
}

export interface ModelRoutePolicy {
  readonly alias: string;
  readonly candidates: readonly RouteCandidateInput[];
  readonly ownedBy: string;
  readonly created: number;
}

export interface RouteCandidate {
  readonly providerId: ProviderId;
  readonly targetModel: string;
  readonly adapter: ProviderAdapter;
}

export interface ResolvedRoute {
  readonly alias: string;
  readonly candidates: readonly RouteCandidate[];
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
 * Resolves gateway model aliases (e.g. "modelrelay/mock", "openai/gpt-6.2-sol",
 * or logical fallback routes like "modelrelay/standard") to ordered provider
 * candidates.
 */
export class ModelResolver {
  private readonly aliases = new Map<string, ModelAliasMapping>();
  private readonly routes = new Map<string, ModelRoutePolicy>();

  constructor(private readonly registry: ProviderRegistry) {}

  public registerAlias(mapping: ModelAliasMapping): void {
    if (this.aliases.has(mapping.alias) || this.routes.has(mapping.alias)) {
      throw new Error(`Model alias "${mapping.alias}" is already registered`);
    }
    if (!this.registry.has(mapping.providerId)) {
      throw new ProviderNotRegisteredError(mapping.providerId);
    }
    this.aliases.set(mapping.alias, mapping);
  }

  public registerRoutePolicy(policy: ModelRoutePolicy): void {
    if (this.aliases.has(policy.alias) || this.routes.has(policy.alias)) {
      throw new Error(`Model alias "${policy.alias}" is already registered`);
    }
    if (policy.candidates.length === 0) {
      throw new Error(`Route policy "${policy.alias}" requires at least one candidate`);
    }

    const seen = new Set<string>();
    for (const candidate of policy.candidates) {
      if (!this.registry.has(candidate.providerId)) {
        throw new ProviderNotRegisteredError(candidate.providerId);
      }
      const key = `${candidate.providerId}:${candidate.targetModel}`;
      if (seen.has(key)) {
        throw new Error(`Duplicate candidate "${key}" in route policy "${policy.alias}"`);
      }
      seen.add(key);
    }

    this.routes.set(policy.alias, policy);
  }

  public resolve(modelAlias: string): ResolvedModel {
    const route = this.resolveRoute(modelAlias);
    const primary = route.candidates[0];
    if (!primary) {
      throw new ModelNotFoundError(modelAlias);
    }
    return {
      alias: route.alias,
      targetModel: primary.targetModel,
      adapter: primary.adapter,
    };
  }

  public resolveRoute(modelAlias: string): ResolvedRoute {
    const routePolicy = this.routes.get(modelAlias);
    if (routePolicy) {
      return {
        alias: routePolicy.alias,
        candidates: routePolicy.candidates.map((candidate) => ({
          providerId: candidate.providerId,
          targetModel: candidate.targetModel,
          adapter: this.registry.get(candidate.providerId),
        })),
      };
    }

    const mapping = this.aliases.get(modelAlias);
    if (!mapping) {
      throw new ModelNotFoundError(modelAlias);
    }
    const adapter = this.registry.get(mapping.providerId);
    return {
      alias: mapping.alias,
      candidates: [
        {
          providerId: mapping.providerId,
          targetModel: mapping.targetModel,
          adapter,
        },
      ],
    };
  }

  public listAliases(): readonly ModelAliasMapping[] {
    const routeMappings: ModelAliasMapping[] = Array.from(this.routes.values()).map((route) => {
      const primary = route.candidates[0];
      return {
        alias: route.alias,
        providerId: primary ? primary.providerId : 'custom',
        targetModel: primary ? primary.targetModel : route.alias,
        ownedBy: route.ownedBy,
        created: route.created,
      };
    });
    return [...this.aliases.values(), ...routeMappings];
  }
}
