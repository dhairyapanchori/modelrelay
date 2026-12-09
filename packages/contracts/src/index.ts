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
