import { describe, expect, it } from 'vitest';
import { MockProvider } from './mock-provider.js';
import {
  DuplicateProviderError,
  ModelNotFoundError,
  ModelResolver,
  ProviderNotRegisteredError,
  ProviderRegistry,
} from './registry.js';

describe('ProviderRegistry', () => {
  it('registers and retrieves a provider adapter', () => {
    const registry = new ProviderRegistry();
    const mock = new MockProvider();
    registry.register(mock);

    expect(registry.has('mock')).toBe(true);
    expect(registry.get('mock')).toBe(mock);
    expect(registry.list()).toHaveLength(1);
  });

  it('prevents duplicate provider registrations', () => {
    const registry = new ProviderRegistry();
    registry.register(new MockProvider());

    expect(() => {
      registry.register(new MockProvider());
    }).toThrow(DuplicateProviderError);
  });

  it('throws ProviderNotRegisteredError for unknown providers', () => {
    const registry = new ProviderRegistry();
    expect(() => registry.get('openai')).toThrow(ProviderNotRegisteredError);
  });
});

describe('ModelResolver', () => {
  it('resolves modelrelay/mock to the registered MockProvider', () => {
    const registry = new ProviderRegistry();
    const mock = new MockProvider();
    registry.register(mock);

    const resolver = new ModelResolver(registry);
    resolver.registerAlias({
      alias: 'modelrelay/mock',
      providerId: 'mock',
      targetModel: 'mock-1',
      ownedBy: 'modelrelay',
      created: 1700000000,
    });

    const resolved = resolver.resolve('modelrelay/mock');
    expect(resolved.alias).toBe('modelrelay/mock');
    expect(resolved.targetModel).toBe('mock-1');
    expect(resolved.adapter).toBe(mock);
  });

  it('throws ModelNotFoundError for unknown model aliases', () => {
    const registry = new ProviderRegistry();
    const resolver = new ModelResolver(registry);

    expect(() => resolver.resolve('openai/gpt-4o')).toThrow(ModelNotFoundError);
  });
});

describe('MockProvider', () => {
  it('produces deterministic responses and simulated token usage', async () => {
    const provider = new MockProvider();
    const request = {
      model: 'mock-1',
      messages: [
        { role: 'system' as const, content: 'Be concise.' },
        { role: 'user' as const, content: 'Explain what an API gateway is.' },
      ],
      temperature: 0.2,
    };

    const first = await provider.completeChat(request);
    const second = await provider.completeChat(request);

    expect(first).toEqual(second);
    expect(first.providerId).toBe('mock');
    expect(first.finishReason).toBe('stop');
    expect(first.usage.estimated).toBe(true);
    expect(first.usage.totalTokens).toBe(first.usage.promptTokens + first.usage.completionTokens);
    expect(first.content).toContain('[mock-response]');
  });
});
