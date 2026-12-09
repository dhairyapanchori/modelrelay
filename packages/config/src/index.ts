import { z } from 'zod';

export const PLACEHOLDER_ADMIN_SECRET = 'replace-with-a-secure-random-secret-min-32-chars';

const optionalNonEmptyString = z.preprocess((val) => {
  if (typeof val === 'string' && val.trim() === '') {
    return undefined;
  }
  return val;
}, z.string().trim().min(1).optional());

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
  })
  .superRefine((data, ctx) => {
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
