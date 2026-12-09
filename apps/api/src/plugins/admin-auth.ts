import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest, preHandlerHookHandler } from 'fastify';
import { PLACEHOLDER_ADMIN_SECRET } from '@modelrelay/config';
import { AdminNotConfiguredError, AdminUnauthorizedError, AppError } from '@modelrelay/core';
import { ADMIN_SESSION_COOKIE_NAME, type AdminSessionService } from '../services/admin-sessions.js';

declare module 'fastify' {
  interface FastifyRequest {
    adminActor?: 'admin-session' | 'admin-secret-header';
  }
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function sha256Buffer(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export interface AdminAuthOptions {
  adminSecret: string | undefined;
  adminSecretHeaderEnabled?: boolean;
  sessionService?: AdminSessionService;
  allowedOrigins?: string[];
}

export function createAdminAuthPreHandler(
  options: AdminAuthOptions | string | undefined,
): preHandlerHookHandler {
  const opts: AdminAuthOptions =
    typeof options === 'string' || options === undefined
      ? { adminSecret: options, adminSecretHeaderEnabled: true }
      : options;

  const headerEnabled = opts.adminSecretHeaderEnabled ?? true;
  const allowedOrigins = opts.allowedOrigins ?? [];

  return (request: FastifyRequest, _reply, done): void => {
    const secret = opts.adminSecret;
    if (!secret || secret.trim().length === 0 || secret === PLACEHOLDER_ADMIN_SECRET) {
      done(new AdminNotConfiguredError());
      return;
    }

    const rawCookie = request.cookies[ADMIN_SESSION_COOKIE_NAME];
    if (typeof rawCookie === 'string' && rawCookie.length > 0 && opts.sessionService) {
      const sessionService = opts.sessionService;
      void sessionService
        .validateSession(rawCookie)
        .then((session) => {
          if (!session) {
            done(new AdminUnauthorizedError('Admin session expired or invalid'));
            return;
          }

          if (MUTATING_METHODS.has(request.method.toUpperCase())) {
            const origin = request.headers.origin;
            if (
              typeof origin === 'string' &&
              allowedOrigins.length > 0 &&
              !allowedOrigins.includes('*') &&
              !allowedOrigins.includes(origin)
            ) {
              done(new AppError('CSRF_INVALID', 'Cross-origin request rejected', 403));
              return;
            }

            const csrfHeader = request.headers['x-csrf-token'];
            if (
              typeof csrfHeader !== 'string' ||
              !sessionService.validateCsrfToken(session, csrfHeader)
            ) {
              done(new AppError('CSRF_INVALID', 'Invalid or missing CSRF token', 403));
              return;
            }
          }

          request.adminActor = 'admin-session';
          done();
        })
        .catch((err: unknown) => {
          done(err instanceof Error ? err : new Error(String(err)));
        });
      return;
    }

    if (headerEnabled) {
      const supplied = request.headers['x-admin-secret'];
      if (typeof supplied === 'string' && supplied.trim().length > 0) {
        const expectedHash = sha256Buffer(secret);
        const suppliedHash = sha256Buffer(supplied);
        if (!timingSafeEqual(expectedHash, suppliedHash)) {
          done(new AdminUnauthorizedError('Invalid administrative credentials'));
          return;
        }
        request.adminActor = 'admin-secret-header';
        done();
        return;
      }
    }

    done(new AdminUnauthorizedError('Missing administrative credentials'));
  };
}
