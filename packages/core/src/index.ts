/**
 * Core domain primitives and shared platform constants for ModelRelay.
 */

export const SERVICE_NAME = 'modelrelay-api';

/**
 * Pino redaction paths to prevent sensitive credentials and secrets from
 * leaking into structured logs.
 */
export const LOG_REDACT_PATHS: string[] = [
  'req.headers.authorization',
  'req.headers["x-api-key"]',
  'req.headers["x-admin-secret"]',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
];

export class AppError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 500) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode;
  }
}
