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
  constructor(message: string, statusCode = 502, code = 'PROVIDER_ERROR') {
    super(code, message, statusCode);
  }
}
