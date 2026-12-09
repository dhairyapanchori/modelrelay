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
  requestedModelAlias: z.string().nullable().optional(),
  attemptCount: z.number().int().positive().optional(),
  fallbackUsed: z.boolean().optional(),
  traceId: z.string().nullable().optional(),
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

// Phase 7: Admin Observability & Dashboard Contracts
export const observabilityRangeSchema = z.enum(['24h', '7d', '30d']).default('24h');
export type ObservabilityRange = z.infer<typeof observabilityRangeSchema>;

export const observabilityRangeQuerySchema = z.object({
  range: observabilityRangeSchema,
});
export type ObservabilityRangeQuery = z.infer<typeof observabilityRangeQuerySchema>;

export const providerBreakdownSummarySchema = z.object({
  providerId: z.string(),
  modelId: z.string(),
  requests: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  successRate: z.number().min(0).max(100),
  avgLatencyMs: z.number().nonnegative(),
  p50LatencyMs: z.number().nonnegative(),
  p95LatencyMs: z.number().nonnegative(),
  knownSpendUsd: z.string(),
  reportedInputTokens: z.number().int().nonnegative(),
  reportedOutputTokens: z.number().int().nonnegative(),
  fallbackCount: z.number().int().nonnegative(),
});
export type ProviderBreakdownSummary = z.infer<typeof providerBreakdownSummarySchema>;

export const teamBreakdownSummarySchema = z.object({
  tenantId: z.string(),
  tenantName: z.string(),
  tenantSlug: z.string(),
  status: tenantStatusSchema,
  requests: z.number().int().nonnegative(),
  successfulRequests: z.number().int().nonnegative(),
  failedRequests: z.number().int().nonnegative(),
  reportedTokens: z.number().int().nonnegative(),
  estimatedTokens: z.number().int().nonnegative(),
  knownSpendUsd: z.string(),
  unknownCostRequests: z.number().int().nonnegative(),
  dailyBudgetUsd: z.string().nullable(),
  monthlyBudgetUsd: z.string().nullable(),
});
export type TeamBreakdownSummary = z.infer<typeof teamBreakdownSummarySchema>;

export const observabilityOverviewSchema = z.object({
  range: observabilityRangeSchema,
  periodStart: z.string().datetime(),
  periodEnd: z.string().datetime(),
  totalRequests: z.number().int().nonnegative(),
  successfulRequests: z.number().int().nonnegative(),
  failedRequests: z.number().int().nonnegative(),
  successRate: z.number().min(0).max(100),
  errorRate: z.number().min(0).max(100),
  fallbackCount: z.number().int().nonnegative(),
  fallbackRate: z.number().min(0).max(100),
  reportedInputTokens: z.number().int().nonnegative(),
  reportedOutputTokens: z.number().int().nonnegative(),
  estimatedTokens: z.number().int().nonnegative(),
  knownTotalCostUsd: z.string(),
  unknownCostRequests: z.number().int().nonnegative(),
  avgLatencyMs: z.number().nonnegative(),
  p50LatencyMs: z.number().nonnegative(),
  p95LatencyMs: z.number().nonnegative(),
  activeTenants: z.number().int().nonnegative(),
  configuredProviders: z.array(z.string()),
  providerBreakdown: z.array(providerBreakdownSummarySchema),
  teamBreakdown: z.array(teamBreakdownSummarySchema),
});
export type ObservabilityOverview = z.infer<typeof observabilityOverviewSchema>;

export const observabilityTimeseriesPointSchema = z.object({
  bucketStart: z.string().datetime(),
  requestCount: z.number().int().nonnegative(),
  successfulRequests: z.number().int().nonnegative(),
  failedRequests: z.number().int().nonnegative(),
  errorRate: z.number().min(0).max(100),
  avgLatencyMs: z.number().nonnegative(),
  p95LatencyMs: z.number().nonnegative(),
  fallbackCount: z.number().int().nonnegative(),
  knownCostUsd: z.string(),
  reportedTokens: z.number().int().nonnegative(),
});
export type ObservabilityTimeseriesPoint = z.infer<typeof observabilityTimeseriesPointSchema>;

export const observabilityTimeseriesResponseSchema = z.object({
  range: observabilityRangeSchema,
  bucketInterval: z.enum(['hour', 'day']),
  points: z.array(observabilityTimeseriesPointSchema),
});
export type ObservabilityTimeseriesResponse = z.infer<typeof observabilityTimeseriesResponseSchema>;

export const circuitStateOutputSchema = z.enum(['CLOSED', 'OPEN', 'HALF_OPEN', 'UNKNOWN']);

export const observabilityProviderStatusSchema = z.object({
  providerId: z.string(),
  configured: z.boolean(),
  circuitState: circuitStateOutputSchema,
  activeRequests: z.number().int().nonnegative(),
  queuedRequests: z.number().int().nonnegative(),
  configuredConcurrency: z.number().int().nonnegative(),
  requestCount: z.number().int().nonnegative(),
  errorCount: z.number().int().nonnegative(),
  successRate: z.number().min(0).max(100),
  avgLatencyMs: z.number().nonnegative(),
  p95LatencyMs: z.number().nonnegative(),
  retryCount: z.number().int().nonnegative(),
  fallbackCount: z.number().int().nonnegative(),
});
export type ObservabilityProviderStatus = z.infer<typeof observabilityProviderStatusSchema>;

export const observabilityProvidersResponseSchema = z.object({
  providers: z.array(observabilityProviderStatusSchema),
});
export type ObservabilityProvidersResponse = z.infer<typeof observabilityProvidersResponseSchema>;

export const observabilityRequestsQuerySchema = z.object({
  range: observabilityRangeSchema.optional(),
  tenantId: z.string().trim().min(1).optional(),
  provider: z.string().trim().min(1).optional(),
  model: z.string().trim().min(1).optional(),
  status: usageStatusSchema.optional(),
  fallbackUsed: z.preprocess((val) => {
    if (val === 'true') return true;
    if (val === 'false') return false;
    return val;
  }, z.boolean().optional()),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type ObservabilityRequestsQuery = z.infer<typeof observabilityRequestsQuerySchema>;

export const observabilityRequestItemSchema = z.object({
  requestId: z.string(),
  tenantId: z.string(),
  tenantName: z.string(),
  tenantSlug: z.string(),
  requestedModelAlias: z.string().nullable(),
  providerId: z.string(),
  modelId: z.string(),
  attemptCount: z.number().int().positive(),
  fallbackUsed: z.boolean(),
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  usageSource: usageSourceSchema,
  costAmount: z.string().nullable(),
  latencyMs: z.number().int().nonnegative(),
  status: usageStatusSchema,
  errorCode: z.string().nullable(),
  traceId: z.string().nullable(),
  createdAt: z.string().datetime(),
});
export type ObservabilityRequestItem = z.infer<typeof observabilityRequestItemSchema>;

export const observabilityRequestsResponseSchema = z.object({
  data: z.array(observabilityRequestItemSchema),
  pagination: z.object({
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    total: z.number().int().nonnegative(),
  }),
});
export type ObservabilityRequestsResponse = z.infer<typeof observabilityRequestsResponseSchema>;

// Phase 8: Admin Session Auth & Audit Trail Contracts
export const adminLoginRequestSchema = z.object({
  secret: z.string({ required_error: 'secret is required' }).min(1, 'secret is required').max(512),
});
export type AdminLoginRequest = z.infer<typeof adminLoginRequestSchema>;

export const adminSessionResponseSchema = z.object({
  authenticated: z.boolean(),
  csrfToken: z.string().nullable(),
  expiresAt: z.string().datetime().nullable(),
});
export type AdminSessionResponse = z.infer<typeof adminSessionResponseSchema>;

export const adminAuditLogItemSchema = z.object({
  id: z.string(),
  action: z.string(),
  actor: z.string(),
  resourceType: z.string().nullable(),
  resourceId: z.string().nullable(),
  requestId: z.string().nullable(),
  traceId: z.string().nullable(),
  outcome: z.enum(['SUCCEEDED', 'FAILED']),
  metadata: z.record(z.string(), z.unknown()).nullable(),
  createdAt: z.string().datetime(),
});
export type AdminAuditLogItem = z.infer<typeof adminAuditLogItemSchema>;

export const adminAuditLogsQuerySchema = z.object({
  action: z.string().trim().min(1).optional(),
  outcome: z.enum(['SUCCEEDED', 'FAILED']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type AdminAuditLogsQuery = z.infer<typeof adminAuditLogsQuerySchema>;

export const adminAuditLogsResponseSchema = z.object({
  data: z.array(adminAuditLogItemSchema),
  pagination: z.object({
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    total: z.number().int().nonnegative(),
  }),
});
export type AdminAuditLogsResponse = z.infer<typeof adminAuditLogsResponseSchema>;
