/**
 * Core domain primitives and shared platform constants for ModelRelay.
 */

export const SERVICE_NAME = 'modelrelay-api';

/**
 * Pino redaction paths to prevent sensitive credentials, secrets, and
 * request prompt payloads from leaking into structured logs.
 */
export const LOG_REDACT_PATHS: string[] = [
  'req.headers.authorization',
  'req.headers["x-api-key"]',
  'req.headers["x-admin-secret"]',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  'req.body.messages',
];

export class AppError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 500) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class ValidationError extends AppError {
  constructor(message: string) {
    super('INVALID_REQUEST', message, 400);
  }
}

export class UnsupportedFeatureError extends AppError {
  constructor(message: string) {
    super('UNSUPPORTED_FEATURE', message, 400);
  }
}

export class UnknownModelError extends AppError {
  constructor(model: string) {
    super('MODEL_NOT_FOUND', `Unknown model: ${model}`, 404);
  }
}

export class UnknownProviderError extends AppError {
  constructor(providerId: string) {
    super('PROVIDER_NOT_FOUND', `Unknown provider: ${providerId}`, 502);
  }
}

export class ProviderExecutionError extends AppError {
  public readonly retryable: boolean;
  public readonly retryAfterMs?: number;

  constructor(
    message: string,
    statusCode = 502,
    code = 'PROVIDER_ERROR',
    options?: { retryable?: boolean; retryAfterMs?: number },
  ) {
    super(code, message, statusCode);
    this.retryable = options?.retryable ?? false;
    if (options?.retryAfterMs !== undefined) {
      this.retryAfterMs = options.retryAfterMs;
    }
  }
}

export class ProviderCircuitOpenError extends AppError {
  constructor(providerId: string) {
    super('PROVIDER_CIRCUIT_OPEN', `Provider "${providerId}" circuit breaker is open`, 503);
  }
}

export class AllProvidersUnavailableError extends AppError {
  constructor(message = 'All configured provider candidates are unavailable') {
    super('ALL_PROVIDERS_UNAVAILABLE', message, 503);
  }
}

export class ProviderOverloadedError extends AppError {
  constructor(providerId: string) {
    super('PROVIDER_OVERLOADED', `Provider "${providerId}" concurrency queue is saturated`, 503);
  }
}

export class ResilienceStateUnavailableError extends AppError {
  constructor(message = 'Provider resilience state store is temporarily unavailable') {
    super('RESILIENCE_STATE_UNAVAILABLE', message, 503);
  }
}

export class GatewayRequestTimeoutError extends AppError {
  constructor(message = 'Gateway request deadline exceeded') {
    super('GATEWAY_REQUEST_TIMEOUT', message, 504);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication credentials are required') {
    super('UNAUTHORIZED', message, 401);
  }
}

export class InvalidApiKeyError extends AppError {
  constructor(message = 'Invalid or expired API key') {
    super('INVALID_API_KEY', message, 401);
  }
}

export class TenantSuspendedError extends AppError {
  constructor(message = 'Tenant account is suspended') {
    super('TENANT_SUSPENDED', message, 403);
  }
}

export class AdminNotConfiguredError extends AppError {
  constructor(message = 'Administrative authentication is not configured') {
    super('ADMIN_NOT_CONFIGURED', message, 503);
  }
}

export class AdminUnauthorizedError extends AppError {
  constructor(message = 'Invalid administrative credentials') {
    super('ADMIN_UNAUTHORIZED', message, 401);
  }
}

export class RateLimitExceededError extends AppError {
  public readonly headers: Record<string, string>;

  constructor(message = 'Rate limit exceeded', headers: Record<string, string> = {}) {
    super('RATE_LIMIT_EXCEEDED', message, 429);
    this.headers = headers;
  }
}

export class RateLimitServiceUnavailableError extends AppError {
  constructor(message = 'Rate limiting service is temporarily unavailable') {
    super('RATE_LIMIT_SERVICE_UNAVAILABLE', message, 503);
  }
}

export class ConflictError extends AppError {
  constructor(message: string) {
    super('CONFLICT', message, 409);
  }
}

export class ResourceNotFoundError extends AppError {
  constructor(message: string) {
    super('NOT_FOUND', message, 404);
  }
}

export class BudgetExceededError extends AppError {
  constructor(message = 'Configured tenant spending budget would be exceeded') {
    super('BUDGET_EXCEEDED', message, 402);
  }
}

export class ModelPricingNotConfiguredError extends AppError {
  constructor(providerId: string, modelId: string) {
    super(
      'MODEL_PRICING_NOT_CONFIGURED',
      `No active pricing configured for ${providerId}/${modelId}`,
      503,
    );
  }
}

export class BudgetReservationFailedError extends AppError {
  constructor(message = 'Unable to reserve tenant budget') {
    super('BUDGET_RESERVATION_FAILED', message, 503);
  }
}

export class UsageAccountingUnavailableError extends AppError {
  constructor(message = 'Usage accounting service is temporarily unavailable') {
    super('USAGE_ACCOUNTING_UNAVAILABLE', message, 503);
  }
}
