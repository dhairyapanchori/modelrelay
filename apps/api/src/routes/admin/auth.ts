import type { FastifyPluginAsync } from 'fastify';
import { adminLoginRequestSchema, type AdminSessionResponse } from '@modelrelay/contracts';
import { AdminUnauthorizedError, AppError, ValidationError } from '@modelrelay/core';
import type { AdminAuditService } from '../../services/admin-audit.js';
import {
  ADMIN_SESSION_COOKIE_NAME,
  type AdminSessionService,
} from '../../services/admin-sessions.js';

export interface AdminAuthRouteOptions {
  sessionService: AdminSessionService;
  auditService: AdminAuditService;
  isProduction: boolean;
  sessionTtlSeconds: number;
  allowedOrigins: string[];
}

export const adminAuthRoutes: FastifyPluginAsync<AdminAuthRouteOptions> = (fastify, opts) => {
  fastify.post('/v1/admin/auth/login', async (request, reply) => {
    const parsed = adminLoginRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError('Invalid login payload');
    }

    try {
      await opts.sessionService.enforceLoginRateLimit(request.ip || 'unknown');
      opts.sessionService.verifyAdminSecret(parsed.data.secret);
      const created = await opts.sessionService.createSession();

      await opts.auditService.log({
        action: 'ADMIN_LOGIN',
        actor: 'admin-session',
        requestId: request.id,
        outcome: 'SUCCEEDED',
      });

      void reply.setCookie(ADMIN_SESSION_COOKIE_NAME, created.rawSessionToken, {
        httpOnly: true,
        secure: opts.isProduction,
        sameSite: 'strict',
        path: '/v1/admin',
        maxAge: opts.sessionTtlSeconds,
      });

      const payload: AdminSessionResponse = {
        authenticated: true,
        csrfToken: created.csrfToken,
        expiresAt: created.expiresAt,
      };
      return await reply.code(200).send(payload);
    } catch (error) {
      await opts.auditService.log({
        action: 'ADMIN_LOGIN',
        actor: 'anonymous',
        requestId: request.id,
        outcome: 'FAILED',
        metadata: {
          code: error instanceof AppError ? error.code : 'UNKNOWN',
        },
      });
      throw error;
    }
  });

  fastify.get('/v1/admin/auth/session', async (request, reply) => {
    const rawCookie = request.cookies[ADMIN_SESSION_COOKIE_NAME];
    if (!rawCookie) {
      throw new AdminUnauthorizedError('No active admin session');
    }

    const session = await opts.sessionService.validateSession(rawCookie);
    if (!session) {
      throw new AdminUnauthorizedError('Admin session expired or invalid');
    }

    const payload: AdminSessionResponse = {
      authenticated: true,
      csrfToken: null,
      expiresAt: new Date(session.expiresAtMs).toISOString(),
    };
    return reply.code(200).send(payload);
  });

  fastify.post('/v1/admin/auth/logout', async (request, reply) => {
    const rawCookie = request.cookies[ADMIN_SESSION_COOKIE_NAME];
    if (rawCookie) {
      const origin = request.headers.origin;
      if (
        typeof origin === 'string' &&
        opts.allowedOrigins.length > 0 &&
        !opts.allowedOrigins.includes('*') &&
        !opts.allowedOrigins.includes(origin)
      ) {
        throw new AppError('CSRF_INVALID', 'Cross-origin request rejected', 403);
      }

      const session = await opts.sessionService.validateSession(rawCookie);
      if (session) {
        const csrfHeader = request.headers['x-csrf-token'];
        if (
          typeof csrfHeader !== 'string' ||
          !opts.sessionService.validateCsrfToken(session, csrfHeader)
        ) {
          throw new AppError('CSRF_INVALID', 'Invalid or missing CSRF token', 403);
        }
        await opts.sessionService.revokeSession(rawCookie);
      }
    }

    void reply.clearCookie(ADMIN_SESSION_COOKIE_NAME, {
      httpOnly: true,
      secure: opts.isProduction,
      sameSite: 'strict',
      path: '/v1/admin',
    });

    await opts.auditService.log({
      action: 'ADMIN_LOGOUT',
      actor: 'admin-session',
      requestId: request.id,
      outcome: 'SUCCEEDED',
    });

    return reply.code(200).send({ authenticated: false, csrfToken: null, expiresAt: null });
  });

  return Promise.resolve();
};
