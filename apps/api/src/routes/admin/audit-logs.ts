import type { FastifyPluginAsync, preHandlerHookHandler } from 'fastify';
import { adminAuditLogsQuerySchema } from '@modelrelay/contracts';
import { ValidationError } from '@modelrelay/core';
import type { AdminAuditService } from '../../services/admin-audit.js';

export interface AdminAuditRouteOptions {
  auditService: AdminAuditService;
  adminAuth: preHandlerHookHandler;
}

export const adminAuditRoutes: FastifyPluginAsync<AdminAuditRouteOptions> = (fastify, opts) => {
  fastify.addHook('preHandler', opts.adminAuth);

  fastify.get('/v1/admin/audit-logs', async (request, reply) => {
    const parsed = adminAuditLogsQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      const details = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'query'}: ${issue.message}`)
        .join('; ');
      throw new ValidationError(`Invalid audit-logs query: ${details}`);
    }
    const result = await opts.auditService.list(parsed.data);
    return reply.code(200).send(result);
  });

  return Promise.resolve();
};
