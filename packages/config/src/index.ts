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
    }
  })
  .transform((data) => ({
    ...data,
    DATABASE_URL:
      data.DATABASE_URL ??
      'postgresql://modelrelay:modelrelay@localhost:5432/modelrelay?schema=public',
    REDIS_URL: data.REDIS_URL ?? 'redis://localhost:6379',
    ADMIN_SECRET: data.ADMIN_SECRET ?? PLACEHOLDER_ADMIN_SECRET,
  }));

export type EnvConfig = z.infer<typeof envSchema>;

/**
 * Parses and validates environment variables against the ModelRelay schema.
 * Throws a descriptive Error if validation fails.
 */
export function parseEnv(rawEnv: Record<string, string | undefined> = process.env): EnvConfig {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }
  return result.data;
}
