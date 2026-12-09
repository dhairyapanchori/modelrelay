import type { FastifyPluginAsync, preHandlerHookHandler } from 'fastify';
import { usageQuerySchema, usageSummaryQuerySchema } from '@modelrelay/contracts';
import { ValidationError } from '@modelrelay/core';
import type { UsageAccountingService } from '../../services/usage-accounting.js';

export interface AdminUsageRouteOptions {
  usageAccounting: UsageAccountingService;
  adminAuth: preHandlerHookHandler;
}

export const adminUsageRoutes: FastifyPluginAsync<AdminUsageRouteOptions> = (fastify, opts) => {
  fastify.addHook('preHandler', opts.adminAuth);

  fastify.get<{ Params: { tenantId: string } }>(
    '/v1/admin/tenants/:tenantId/usage',
    async (request, reply) => {
      const parsed = usageQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        const details = parsed.error.issues
          .map((issue) => `${issue.path.join('.') || 'query'}: ${issue.message}`)
          .join('; ');
        throw new ValidationError(`Invalid usage query: ${details}`);
      }

      const result = await opts.usageAccounting.listTenantUsage(
        request.params.tenantId,
        parsed.data,
      );
      return reply.code(200).send(result);
    },
  );

  fastify.get<{ Params: { tenantId: string } }>(
    '/v1/admin/tenants/:tenantId/usage/summary',
    async (request, reply) => {
      const parsed = usageSummaryQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        const details = parsed.error.issues
          .map((issue) => `${issue.path.join('.') || 'query'}: ${issue.message}`)
          .join('; ');
        throw new ValidationError(`Invalid usage summary query: ${details}`);
      }

      const summary = await opts.usageAccounting.getTenantUsageSummary(
        request.params.tenantId,
        parsed.data.period,
      );
      return reply.code(200).send(summary);
    },
  );

  return Promise.resolve();
};
