import { describe, expect, it } from 'vitest';
import { parseEnv } from './index.js';

describe('parseEnv', () => {
  it('applies safe development defaults when optional values are omitted', () => {
    const env = parseEnv({});
    expect(env.NODE_ENV).toBe('development');
    expect(env.API_PORT).toBe(3001);
    expect(env.WEB_PORT).toBe(5173);
    expect(env.DATABASE_URL).toContain('postgresql://');
    expect(env.REDIS_URL).toContain('redis://');
    expect(env.ADMIN_SECRET).toBeTruthy();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.OPENAI_MODEL).toBe('gpt-6.2-sol');
    expect(env.ANTHROPIC_MODEL).toBe('claude-sonnet-5-5');
    expect(env.PROVIDER_TIMEOUT_MS).toBe(30000);
    expect(env.PROVIDER_DEFAULT_MAX_TOKENS).toBe(1024);
    expect(env.DEFAULT_API_KEY_RPM).toBe(60);
    expect(env.DEFAULT_TENANT_RPM).toBe(600);
    expect(env.TOKEN_ESTIMATOR_CHARS_PER_TOKEN).toBe(4);
    expect(env.TOKEN_ESTIMATOR_MESSAGE_OVERHEAD).toBe(4);
    expect(env.BUDGET_RESERVATION_BUFFER_BPS).toBe(1500);
    expect(env.BUDGET_RESERVATION_TTL_SECONDS).toBe(1200);
    expect(env.RETRY_MAX_ATTEMPTS_PER_PROVIDER).toBe(2);
    expect(env.RETRY_BASE_DELAY_MS).toBe(250);
    expect(env.RETRY_MAX_DELAY_MS).toBe(3000);
    expect(env.GATEWAY_REQUEST_TIMEOUT_MS).toBe(60000);
    expect(env.CIRCUIT_BREAKER_FAILURE_THRESHOLD).toBe(5);
    expect(env.PROVIDER_MAX_CONCURRENCY).toBe(20);
    expect(env.PROVIDER_MAX_QUEUE).toBe(40);
    expect(env.MODEL_ROUTE_POLICIES_JSON).toEqual([]);
    expect(env.OTEL_SERVICE_NAME).toBe('modelrelay-api');
    expect(env.OTEL_TRACES_ENABLED).toBe(true);
    expect(env.OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined();
    expect(env.OTEL_TRACE_SAMPLING_RATIO).toBe(1.0);
    expect(env.OTEL_METRICS_ENABLED).toBe(true);
    expect(env.OTEL_METRICS_HOST).toBe('127.0.0.1');
    expect(env.OTEL_METRICS_PORT).toBe(9464);
  });

  it('validates MODEL_ROUTE_POLICIES_JSON and rejects malformed or duplicate policies', () => {
    const valid = parseEnv({
      MODEL_ROUTE_POLICIES_JSON: JSON.stringify([
        {
          alias: 'modelrelay/standard',
          candidates: [
            { providerId: 'openai', modelId: 'gpt-6.2-sol' },
            { providerId: 'anthropic', modelId: 'claude-sonnet-5-5' },
          ],
        },
      ]),
    });
    expect(valid.MODEL_ROUTE_POLICIES_JSON).toHaveLength(1);
    expect(valid.MODEL_ROUTE_POLICIES_JSON[0]?.alias).toBe('modelrelay/standard');

    expect(() => parseEnv({ MODEL_ROUTE_POLICIES_JSON: '{not-valid-json' })).toThrow(
      /MODEL_ROUTE_POLICIES_JSON must be valid JSON/,
    );

    expect(() =>
      parseEnv({
        MODEL_ROUTE_POLICIES_JSON: JSON.stringify([
          {
            alias: 'dup',
            candidates: [
              { providerId: 'openai', modelId: 'gpt-6.2-sol' },
              { providerId: 'openai', modelId: 'gpt-6.2-sol' },
            ],
          },
        ]),
      }),
    ).toThrow(/Duplicate route candidate/);

    expect(() =>
      parseEnv({
        RETRY_BASE_DELAY_MS: '5000',
        RETRY_MAX_DELAY_MS: '1000',
      }),
    ).toThrow(/RETRY_MAX_DELAY_MS must be >= RETRY_BASE_DELAY_MS/);
  });

  it('treats empty or whitespace-only provider API keys as not configured', () => {
    const env = parseEnv({
      OPENAI_API_KEY: '',
      ANTHROPIC_API_KEY: '   ',
    });
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('accepts valid provider API keys, custom model IDs, timeout, and default max tokens', () => {
    const env = parseEnv({
      OPENAI_API_KEY: 'test-openai-key-placeholder',
      ANTHROPIC_API_KEY: 'test-anthropic-key-placeholder',
      OPENAI_MODEL: 'gpt-custom',
      ANTHROPIC_MODEL: 'claude-custom',
      PROVIDER_TIMEOUT_MS: '45000',
      PROVIDER_DEFAULT_MAX_TOKENS: '2048',
    });
    expect(env.OPENAI_API_KEY).toBe('test-openai-key-placeholder');
    expect(env.ANTHROPIC_API_KEY).toBe('test-anthropic-key-placeholder');
    expect(env.OPENAI_MODEL).toBe('gpt-custom');
    expect(env.ANTHROPIC_MODEL).toBe('claude-custom');
    expect(env.PROVIDER_TIMEOUT_MS).toBe(45000);
    expect(env.PROVIDER_DEFAULT_MAX_TOKENS).toBe(2048);
  });

  it('coerces numeric ports and body limits from strings', () => {
    const env = parseEnv({
      API_PORT: '4000',
      WEB_PORT: '8080',
      BODY_LIMIT_BYTES: '2097152',
    });
    expect(env.API_PORT).toBe(4000);
    expect(env.WEB_PORT).toBe(8080);
    expect(env.BODY_LIMIT_BYTES).toBe(2097152);
  });

  it('rejects invalid port numbers, invalid provider timeouts/max tokens, and invalid database URLs', () => {
    expect(() => parseEnv({ API_PORT: '70000' })).toThrow(/Invalid environment configuration/);
    expect(() => parseEnv({ PROVIDER_TIMEOUT_MS: '100' })).toThrow(
      /Invalid environment configuration/,
    );
    expect(() => parseEnv({ PROVIDER_DEFAULT_MAX_TOKENS: '8' })).toThrow(
      /Invalid environment configuration/,
    );
    expect(() => parseEnv({ DEFAULT_API_KEY_RPM: '0' })).toThrow(
      /Invalid environment configuration/,
    );
    expect(() => parseEnv({ DEFAULT_TENANT_RPM: '-5' })).toThrow(
      /Invalid environment configuration/,
    );
    expect(() => parseEnv({ DATABASE_URL: 'mysql://localhost:3306/db' })).toThrow(
      /DATABASE_URL must be a valid PostgreSQL connection string/,
    );
    expect(() => parseEnv({ REDIS_URL: 'http://localhost:6379' })).toThrow(
      /REDIS_URL must be a valid Redis connection string/,
    );
  });

  it('requires explicit non-placeholder secrets and connection strings in production', () => {
    expect(() => parseEnv({ NODE_ENV: 'production' })).toThrow(
      /DATABASE_URL is required in production/,
    );

    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@db:5432/modelrelay',
        REDIS_URL: 'redis://redis:6379',
        ADMIN_SECRET: 'replace-with-a-secure-random-secret-min-32-chars',
      }),
    ).toThrow(/non-placeholder ADMIN_SECRET/);

    const prod = parseEnv({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://user:pass@db:5432/modelrelay',
      REDIS_URL: 'redis://redis:6379',
      ADMIN_SECRET: 'super-secure-production-secret-value-1234',
      CORS_ORIGIN: 'https://modelrelay.example.com',
    });
    expect(prod.NODE_ENV).toBe('production');
    expect(prod.ADMIN_SECRET).toBe('super-secure-production-secret-value-1234');
    expect(prod.ADMIN_SECRET_HEADER_ENABLED).toBe(false);

    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@db:5432/modelrelay',
        REDIS_URL: 'redis://redis:6379',
        ADMIN_SECRET: 'super-secure-production-secret-value-1234',
        CORS_ORIGIN: '*',
      }),
    ).toThrow(/Wildcard CORS_ORIGIN/);
  });

  it('supports *_FILE secret loading and fails cleanly on missing secret files', () => {
    expect(() =>
      parseEnv({
        ADMIN_SECRET_FILE: '/nonexistent/path/to/admin_secret',
      }),
    ).toThrow(/Unable to read secret file for ADMIN_SECRET_FILE/);
  });
});
