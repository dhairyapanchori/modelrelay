import { readFileSync } from 'node:fs';
import { z } from 'zod';

export const PLACEHOLDER_ADMIN_SECRET = 'replace-with-a-secure-random-secret-min-32-chars';
export const MAX_ROUTE_CANDIDATES = 3;

const optionalNonEmptyString = z.preprocess((val) => {
  if (typeof val === 'string' && val.trim() === '') {
    return undefined;
  }
  return val;
}, z.string().trim().min(1).optional());

const booleanFromEnv = (defaultVal: boolean) =>
  z.preprocess((val) => {
    if (typeof val === 'string') {
      const normalized = val.trim().toLowerCase();
      if (normalized === 'true' || normalized === '1') return true;
      if (normalized === 'false' || normalized === '0') return false;
      if (normalized === '') return defaultVal;
    }
    return val;
  }, z.boolean().default(defaultVal));

export const routeCandidateSchema = z.object({
  providerId: z.enum(['openai', 'anthropic', 'mock']),
  modelId: z.string().trim().min(1).max(128),
});
export type RouteCandidateConfig = z.infer<typeof routeCandidateSchema>;

export const routePolicySchema = z
  .object({
    alias: z.string().trim().min(1).max(128),
    candidates: z.array(routeCandidateSchema).min(1).max(MAX_ROUTE_CANDIDATES),
  })
  .superRefine((policy, ctx) => {
    const seen = new Set<string>();
    for (const [idx, candidate] of policy.candidates.entries()) {
      const key = `${candidate.providerId}:${candidate.modelId}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['candidates', idx],
          message: `Duplicate route candidate ${key} in policy "${policy.alias}"`,
        });
      }
      seen.add(key);
    }
  });
export type RoutePolicyConfig = z.infer<typeof routePolicySchema>;

export const routePoliciesArraySchema = z.array(routePolicySchema).superRefine((policies, ctx) => {
  const aliases = new Set<string>();
  for (const [idx, policy] of policies.entries()) {
    if (aliases.has(policy.alias)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [idx, 'alias'],
        message: `Duplicate route policy alias "${policy.alias}"`,
      });
    }
    aliases.add(policy.alias);
  }
});

const routePoliciesJsonSchema = z.preprocess(
  (val) => {
    if (val === undefined || (typeof val === 'string' && val.trim() === '')) {
      return [];
    }
    if (typeof val === 'string') {
      try {
        return JSON.parse(val) as unknown;
      } catch {
        return '__INVALID_JSON__';
      }
    }
    return val;
  },
  z
    .union([routePoliciesArraySchema, z.literal('__INVALID_JSON__')])
    .superRefine((val, ctx) => {
      if (val === '__INVALID_JSON__') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'MODEL_ROUTE_POLICIES_JSON must be valid JSON',
        });
      }
    })
    .transform((val): RoutePolicyConfig[] => (val === '__INVALID_JSON__' ? [] : val)),
);

export const nodeEnvSchema = z.enum(['development', 'test', 'production']);
export const logLevelSchema = z.enum([
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
  'silent',
]);

export const envSchema = z
  .object({
    NODE_ENV: nodeEnvSchema.default('development'),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    API_HOST: z.string().min(1).default('0.0.0.0'),
    WEB_PORT: z.coerce.number().int().min(1).max(65535).default(5173),
    CORS_ORIGIN: z.string().min(1).default('http://localhost:5173'),
    BODY_LIMIT_BYTES: z.coerce
      .number()
      .int()
      .min(1024)
      .max(10 * 1024 * 1024)
      .default(1048576),
    LOG_LEVEL: logLevelSchema.default('info'),
    DATABASE_URL: z
      .string()
      .url()
      .refine(
        (val) => val.startsWith('postgresql://') || val.startsWith('postgres://'),
        'DATABASE_URL must be a valid PostgreSQL connection string',
      )
      .optional(),
    REDIS_URL: z
      .string()
      .url()
      .refine(
        (val) => val.startsWith('redis://') || val.startsWith('rediss://'),
        'REDIS_URL must be a valid Redis connection string',
      )
      .optional(),
    ADMIN_SECRET: z.string().min(16).optional(),

    // Phase 3: Optional Provider Integrations
    OPENAI_API_KEY: optionalNonEmptyString,
    ANTHROPIC_API_KEY: optionalNonEmptyString,
    OPENAI_MODEL: z.string().trim().min(1).default('gpt-6.2-sol'),
    ANTHROPIC_MODEL: z.string().trim().min(1).default('claude-sonnet-5-5'),
    PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300000).default(30000),
    PROVIDER_DEFAULT_MAX_TOKENS: z.coerce.number().int().min(16).max(16384).default(1024),

    // Phase 4: Auth & Rate Limiting Defaults
    DEFAULT_API_KEY_RPM: z.coerce.number().int().min(1).max(100000).default(60),
    DEFAULT_TENANT_RPM: z.coerce.number().int().min(1).max(1000000).default(600),

    // Phase 5: Usage Accounting & Budget Reservation
    TOKEN_ESTIMATOR_CHARS_PER_TOKEN: z.coerce.number().int().min(1).max(16).default(4),
    TOKEN_ESTIMATOR_MESSAGE_OVERHEAD: z.coerce.number().int().min(0).max(100).default(4),
    BUDGET_RESERVATION_BUFFER_BPS: z.coerce.number().int().min(0).max(10000).default(1500),
    BUDGET_RESERVATION_TTL_SECONDS: z.coerce.number().int().min(30).max(86400).default(1200),

    // Phase 6: Resilience, Retries, Circuit Breakers, Concurrency & Route Policies
    RETRY_MAX_ATTEMPTS_PER_PROVIDER: z.coerce.number().int().min(1).max(10).default(2),
    RETRY_BASE_DELAY_MS: z.coerce.number().int().min(10).max(30000).default(250),
    RETRY_MAX_DELAY_MS: z.coerce.number().int().min(10).max(60000).default(3000),
    GATEWAY_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300000).default(60000),

    CIRCUIT_BREAKER_FAILURE_THRESHOLD: z.coerce.number().int().min(1).max(100).default(5),
    CIRCUIT_BREAKER_FAILURE_WINDOW_MS: z.coerce.number().int().min(1000).max(300000).default(30000),
    CIRCUIT_BREAKER_OPEN_MS: z.coerce.number().int().min(1000).max(300000).default(30000),
    CIRCUIT_BREAKER_HALF_OPEN_MAX_CALLS: z.coerce.number().int().min(1).max(10).default(1),

    PROVIDER_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(1000).default(20),
    PROVIDER_MAX_QUEUE: z.coerce.number().int().min(0).max(5000).default(40),
    PROVIDER_QUEUE_TIMEOUT_MS: z.coerce.number().int().min(50).max(60000).default(1000),
    PROVIDER_SHUTDOWN_GRACE_MS: z.coerce.number().int().min(100).max(120000).default(10000),

    MODEL_ROUTE_POLICIES_JSON: routePoliciesJsonSchema.default([]),

    // Phase 7: OpenTelemetry & Prometheus Observability
    OTEL_SERVICE_NAME: z.string().trim().min(1).default('modelrelay-api'),
    OTEL_TRACES_ENABLED: booleanFromEnv(true),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.preprocess((val) => {
      if (typeof val === 'string' && val.trim() === '') {
        return undefined;
      }
      return val;
    }, z.string().url().optional()),
    OTEL_TRACE_SAMPLING_RATIO: z.coerce.number().min(0).max(1).default(1.0),
    OTEL_RESOURCE_ATTRIBUTES: optionalNonEmptyString,
    OTEL_METRICS_ENABLED: booleanFromEnv(true),
    OTEL_METRICS_HOST: z.string().trim().min(1).default('127.0.0.1'),
    OTEL_METRICS_PORT: z.coerce.number().int().min(1).max(65535).default(9464),

    // Phase 8: Admin Session Auth, CSRF, and Reverse Proxy Hardening
    ADMIN_SESSION_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(1800),
    ADMIN_LOGIN_RPM: z.coerce.number().int().min(1).max(100).default(5),
    ADMIN_SECRET_HEADER_ENABLED: z.preprocess((val) => {
      if (typeof val === 'string') {
        const normalized = val.trim().toLowerCase();
        if (normalized === 'true' || normalized === '1') return true;
        if (normalized === 'false' || normalized === '0') return false;
        if (normalized === '') return undefined;
      }
      return val;
    }, z.boolean().optional()),
    TRUST_PROXY: booleanFromEnv(false),
  })
  .superRefine((data, ctx) => {
    if (data.RETRY_MAX_DELAY_MS < data.RETRY_BASE_DELAY_MS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['RETRY_MAX_DELAY_MS'],
        message: 'RETRY_MAX_DELAY_MS must be >= RETRY_BASE_DELAY_MS',
      });
    }

    if (data.NODE_ENV === 'production') {
      if (!data.DATABASE_URL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['DATABASE_URL'],
          message: 'DATABASE_URL is required in production',
        });
      }
      if (!data.REDIS_URL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['REDIS_URL'],
          message: 'REDIS_URL is required in production',
        });
      }
      if (!data.ADMIN_SECRET || data.ADMIN_SECRET === PLACEHOLDER_ADMIN_SECRET) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ADMIN_SECRET'],
          message: 'A non-placeholder ADMIN_SECRET (min 16 chars) is required in production',
        });
      }
      if (data.CORS_ORIGIN.trim() === '*') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['CORS_ORIGIN'],
          message: 'Wildcard CORS_ORIGIN="*" is not allowed in production',
        });
      }
    }
  })
  .transform((data) => ({
    ...data,
    DATABASE_URL:
      data.DATABASE_URL ??
      'postgresql://modelrelay:modelrelay@localhost:5432/modelrelay?schema=public',
    REDIS_URL: data.REDIS_URL ?? 'redis://localhost:6379',
    ADMIN_SECRET: data.ADMIN_SECRET ?? PLACEHOLDER_ADMIN_SECRET,
    ADMIN_SECRET_HEADER_ENABLED: data.ADMIN_SECRET_HEADER_ENABLED ?? data.NODE_ENV !== 'production',
  }));

export type EnvConfig = z.infer<typeof envSchema>;

const SECRET_FILE_KEYS = [
  'ADMIN_SECRET',
  'DATABASE_URL',
  'REDIS_URL',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
] as const;

function resolveSecretFiles(
  rawEnv: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const resolved: Record<string, string | undefined> = { ...rawEnv };
  for (const key of SECRET_FILE_KEYS) {
    const fileKey = `${key}_FILE`;
    const filePath = resolved[fileKey]?.trim();
    if (!filePath) {
      continue;
    }
    if (resolved[key] && resolved[key].trim().length > 0) {
      continue;
    }
    let content: string;
    try {
      content = readFileSync(filePath, 'utf8').trim();
    } catch {
      throw new Error(
        `Invalid environment configuration: Unable to read secret file for ${fileKey}`,
      );
    }
    if (content.length === 0) {
      throw new Error(`Invalid environment configuration: Secret file for ${fileKey} is empty`);
    }
    resolved[key] = content;
  }
  return resolved;
}

/**
 * Parses and validates environment variables against the ModelRelay schema.
 * Throws a descriptive Error if validation fails.
 */
export function parseEnv(rawEnv: Record<string, string | undefined> = process.env): EnvConfig {
  const resolved = resolveSecretFiles(rawEnv);
  const result = envSchema.safeParse(resolved);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }
  return result.data;
}
