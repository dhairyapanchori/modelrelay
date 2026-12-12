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

  it('rejects invalid port numbers and invalid database URLs', () => {
    expect(() => parseEnv({ API_PORT: '70000' })).toThrow(/Invalid environment configuration/);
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
    });
    expect(prod.NODE_ENV).toBe('production');
    expect(prod.ADMIN_SECRET).toBe('super-secure-production-secret-value-1234');
  });
});
