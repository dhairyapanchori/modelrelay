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
