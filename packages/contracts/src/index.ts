import { z } from 'zod';

export const dependencyStateSchema = z.enum(['up', 'down']);
export type DependencyState = z.infer<typeof dependencyStateSchema>;

export const dependencyCheckSchema = z.object({
  status: dependencyStateSchema,
  latencyMs: z.number().nonnegative(),
  error: z.string().optional(),
});
export type DependencyCheck = z.infer<typeof dependencyCheckSchema>;

export const livenessResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.string(),
  timestamp: z.string().datetime(),
  uptimeSeconds: z.number().nonnegative(),
});
export type LivenessResponse = z.infer<typeof livenessResponseSchema>;

export const readinessResponseSchema = z.object({
  status: z.enum(['ready', 'degraded']),
  service: z.string(),
  timestamp: z.string().datetime(),
  checks: z.object({
    postgres: dependencyCheckSchema,
    redis: dependencyCheckSchema,
  }),
});
export type ReadinessResponse = z.infer<typeof readinessResponseSchema>;

export const apiErrorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    requestId: z.string().optional(),
  }),
});
export type ApiErrorResponse = z.infer<typeof apiErrorResponseSchema>;

export const chatRoleSchema = z.enum(['system', 'user', 'assistant']);
export type ChatRole = z.infer<typeof chatRoleSchema>;

export const chatMessageSchema = z.object({
  role: chatRoleSchema,
  content: z
    .string({ required_error: 'Message content is required' })
    .min(1, 'Message content must not be empty')
    .max(32768, 'Message content exceeds maximum length of 32768 characters'),
});
export type ChatMessage = z.infer<typeof chatMessageSchema>;

export const chatCompletionRequestSchema = z.object({
  model: z
    .string({ required_error: 'model is required' })
    .trim()
    .min(1, 'model must not be empty')
    .max(128, 'model identifier exceeds maximum length of 128 characters'),
  messages: z
    .array(chatMessageSchema, { required_error: 'messages is required' })
    .min(1, 'messages must contain at least one message')
    .max(64, 'messages cannot exceed 64 entries'),
  temperature: z
    .number()
    .min(0, 'temperature must be >= 0')
    .max(2, 'temperature must be <= 2')
    .optional(),
  max_tokens: z
    .number()
    .int('max_tokens must be an integer')
    .min(16, 'max_tokens must be >= 16')
    .max(16384, 'max_tokens must be <= 16384')
    .optional(),
  stream: z.boolean().optional().default(false),
});
export type ChatCompletionRequest = z.infer<typeof chatCompletionRequestSchema>;

export const chatCompletionChoiceSchema = z.object({
  index: z.number().int().nonnegative(),
  message: z.object({
    role: z.literal('assistant'),
    content: z.string(),
  }),
  finish_reason: z.enum(['stop', 'length']),
});
export type ChatCompletionChoice = z.infer<typeof chatCompletionChoiceSchema>;

export const tokenUsageSchema = z.object({
  prompt_tokens: z.number().int().nonnegative(),
  completion_tokens: z.number().int().nonnegative(),
  total_tokens: z.number().int().nonnegative(),
});
export type TokenUsage = z.infer<typeof tokenUsageSchema>;

export const chatCompletionResponseSchema = z.object({
  id: z.string(),
  object: z.literal('chat.completion'),
  created: z.number().int().nonnegative(),
  model: z.string(),
  choices: z.array(chatCompletionChoiceSchema).min(1),
  usage: tokenUsageSchema,
});
export type ChatCompletionResponse = z.infer<typeof chatCompletionResponseSchema>;

export const modelDescriptorSchema = z.object({
  id: z.string(),
  object: z.literal('model'),
  created: z.number().int().nonnegative(),
  owned_by: z.string(),
  provider: z.string(),
});
export type ModelDescriptor = z.infer<typeof modelDescriptorSchema>;

export const modelsListResponseSchema = z.object({
  object: z.literal('list'),
  data: z.array(modelDescriptorSchema),
});
export type ModelsListResponse = z.infer<typeof modelsListResponseSchema>;

// Phase 4: Tenant & API Key Management Contracts
export const tenantStatusSchema = z.enum(['ACTIVE', 'SUSPENDED']);
export type TenantStatus = z.infer<typeof tenantStatusSchema>;

export const tenantSlugSchema = z
  .string({ required_error: 'slug is required' })
  .trim()
  .min(3, 'slug must be at least 3 characters')
  .max(64, 'slug must not exceed 64 characters')
  .regex(/^[a-z0-9-]+$/, 'slug must contain only lowercase letters, numbers, and hyphens');

export const createTenantRequestSchema = z.object({
  name: z
    .string({ required_error: 'name is required' })
    .trim()
    .min(1, 'name must not be empty')
    .max(100, 'name must not exceed 100 characters'),
  slug: tenantSlugSchema,
  requestsPerMinute: z
    .number()
    .int('requestsPerMinute must be an integer')
    .min(1, 'requestsPerMinute must be >= 1')
    .max(1000000, 'requestsPerMinute must be <= 1000000')
    .optional(),
});
export type CreateTenantRequest = z.infer<typeof createTenantRequestSchema>;

export const updateTenantRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'name must not be empty')
      .max(100, 'name must not exceed 100 characters')
      .optional(),
    requestsPerMinute: z
      .number()
      .int('requestsPerMinute must be an integer')
      .min(1, 'requestsPerMinute must be >= 1')
      .max(1000000, 'requestsPerMinute must be <= 1000000')
      .optional(),
    status: tenantStatusSchema.optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined || data.requestsPerMinute !== undefined || data.status !== undefined,
    'At least one field (name, requestsPerMinute, or status) must be provided',
  );
export type UpdateTenantRequest = z.infer<typeof updateTenantRequestSchema>;

export const tenantResponseSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  status: tenantStatusSchema,
  requestsPerMinute: z.number().int().positive(),
  dailyBudgetUsd: z.string().nullable().optional(),
  monthlyBudgetUsd: z.string().nullable().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type TenantResponse = z.infer<typeof tenantResponseSchema>;
export const tenantsListResponseSchema = z.array(tenantResponseSchema);

export const apiKeyStatusSchema = z.enum(['ACTIVE', 'REVOKED']);
export type ApiKeyStatus = z.infer<typeof apiKeyStatusSchema>;

export const createApiKeyRequestSchema = z.object({
  name: z
    .string({ required_error: 'name is required' })
    .trim()
    .min(1, 'name must not be empty')
    .max(100, 'name must not exceed 100 characters'),
  requestsPerMinute: z
    .number()
    .int('requestsPerMinute must be an integer')
    .min(1, 'requestsPerMinute must be >= 1')
    .max(100000, 'requestsPerMinute must be <= 100000')
    .nullable()
    .optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});
export type CreateApiKeyRequest = z.infer<typeof createApiKeyRequestSchema>;

export const apiKeyMetadataSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  name: z.string(),
  keyPrefix: z.string(),
  status: apiKeyStatusSchema,
  requestsPerMinute: z.number().int().positive().nullable(),
  expiresAt: z.string().datetime().nullable(),
  lastUsedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  revokedAt: z.string().datetime().nullable(),
});
export type ApiKeyMetadata = z.infer<typeof apiKeyMetadataSchema>;
export const apiKeysListResponseSchema = z.array(apiKeyMetadataSchema);

export const createApiKeyResponseSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  name: z.string(),
  apiKey: z.string(),
  prefix: z.string(),
  status: apiKeyStatusSchema,
  requestsPerMinute: z.number().int().positive(),
  expiresAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type CreateApiKeyResponse = z.infer<typeof createApiKeyResponseSchema>;

// Phase 5: Model Pricing, Budgets, and Usage Accounting Contracts
export const decimalStringSchema = z
  .string({ required_error: 'Decimal string is required' })
  .trim()
  .regex(/^\d+(\.\d{1,8})?$/, 'Must be a non-negative decimal string with up to 8 decimal places');

export const createPricingRequestSchema = z.object({
  providerId: z.string().trim().min(1).max(64),
  modelId: z.string().trim().min(1).max(128),
  inputPricePerMillion: decimalStringSchema,
  outputPricePerMillion: decimalStringSchema,
  currency: z.literal('USD').default('USD'),
  version: z.string().trim().min(1).max(64),
  effectiveAt: z.string().datetime().optional(),
});
export type CreatePricingRequest = z.infer<typeof createPricingRequestSchema>;

export const pricingResponseSchema = z.object({
  id: z.string(),
  providerId: z.string(),
  modelId: z.string(),
  inputPricePerMillion: z.string(),
  outputPricePerMillion: z.string(),
  currency: z.string(),
  version: z.string(),
  effectiveAt: z.string().datetime(),
  isActive: z.boolean(),
  createdAt: z.string().datetime(),
});
export type PricingResponse = z.infer<typeof pricingResponseSchema>;
export const pricingListResponseSchema = z.array(pricingResponseSchema);

export const updateTenantBudgetsRequestSchema = z
  .object({
    dailyBudgetUsd: decimalStringSchema.nullable().optional(),
    monthlyBudgetUsd: decimalStringSchema.nullable().optional(),
  })
  .refine(
    (data) => data.dailyBudgetUsd !== undefined || data.monthlyBudgetUsd !== undefined,
    'At least one of dailyBudgetUsd or monthlyBudgetUsd must be provided',
  );
export type UpdateTenantBudgetsRequest = z.infer<typeof updateTenantBudgetsRequestSchema>;

export const tenantBudgetSummarySchema = z.object({
  tenantId: z.string(),
  dailyBudgetUsd: z.string().nullable(),
  dailyPeriodStart: z.string().datetime(),
  dailyPeriodEnd: z.string().datetime(),
  dailySpentUsd: z.string(),
  dailyReservedUsd: z.string(),
  dailyRemainingUsd: z.string().nullable(),
  dailyUsagePercent: z.string().nullable(),
  monthlyBudgetUsd: z.string().nullable(),
  monthlyPeriodStart: z.string().datetime(),
  monthlyPeriodEnd: z.string().datetime(),
  monthlySpentUsd: z.string(),
  monthlyReservedUsd: z.string(),
  monthlyRemainingUsd: z.string().nullable(),
  monthlyUsagePercent: z.string().nullable(),
});
export type TenantBudgetSummary = z.infer<typeof tenantBudgetSummarySchema>;

export const usageSourceSchema = z.enum(['REPORTED', 'ESTIMATED', 'UNKNOWN']);
export type UsageSource = z.infer<typeof usageSourceSchema>;

export const usageStatusSchema = z.enum(['SUCCEEDED', 'FAILED']);
export type UsageStatus = z.infer<typeof usageStatusSchema>;

export const budgetPeriodTypeSchema = z.enum(['DAILY', 'MONTHLY']);
export type BudgetPeriodType = z.infer<typeof budgetPeriodTypeSchema>;

export const reservationStatusSchema = z.enum([
  'RESERVED',
  'SETTLED',
  'RELEASED',
  'EXPIRED',
  'RECONCILIATION_REQUIRED',
]);
export type ReservationStatus = z.infer<typeof reservationStatusSchema>;

export const usageQuerySchema = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  provider: z.string().trim().min(1).optional(),
  model: z.string().trim().min(1).optional(),
  status: usageStatusSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type UsageQuery = z.infer<typeof usageQuerySchema>;

export const usageRecordItemSchema = z.object({
  requestId: z.string(),
  providerId: z.string(),
  modelId: z.string(),
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  totalTokens: z.number().int().nonnegative().nullable(),
  usageSource: usageSourceSchema,
  costAmount: z.string().nullable(),
  currency: z.string(),
  pricingVersion: z.string().nullable(),
  latencyMs: z.number().int().nonnegative(),
  status: usageStatusSchema,
  errorCode: z.string().nullable(),
  createdAt: z.string().datetime(),
});
export type UsageRecordItem = z.infer<typeof usageRecordItemSchema>;

export const usageListResponseSchema = z.object({
  data: z.array(usageRecordItemSchema),
  pagination: z.object({
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    total: z.number().int().nonnegative(),
  }),
});
export type UsageListResponse = z.infer<typeof usageListResponseSchema>;

export const usageSummaryQuerySchema = z.object({
  period: z.enum(['daily', 'monthly']).default('daily'),
});
export type UsageSummaryQuery = z.infer<typeof usageSummaryQuerySchema>;

export const usageSummaryBreakdownItemSchema = z.object({
  key: z.string(),
  requestCount: z.number().int().nonnegative(),
  totalKnownCost: z.string(),
});

export const usageSummaryResponseSchema = z.object({
  tenantId: z.string(),
  period: z.enum(['daily', 'monthly']),
  periodStart: z.string().datetime(),
  periodEnd: z.string().datetime(),
  requestCount: z.number().int().nonnegative(),
  successfulRequestCount: z.number().int().nonnegative(),
  failedRequestCount: z.number().int().nonnegative(),
  totalReportedInputTokens: z.number().int().nonnegative(),
  totalReportedOutputTokens: z.number().int().nonnegative(),
  totalEstimatedInputTokens: z.number().int().nonnegative(),
  totalEstimatedOutputTokens: z.number().int().nonnegative(),
  totalKnownCost: z.string(),
  unknownCostRequestCount: z.number().int().nonnegative(),
  providerBreakdown: z.array(usageSummaryBreakdownItemSchema),
  modelBreakdown: z.array(usageSummaryBreakdownItemSchema),
});
export type UsageSummaryResponse = z.infer<typeof usageSummaryResponseSchema>;
