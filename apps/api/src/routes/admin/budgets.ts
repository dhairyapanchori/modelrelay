import type { FastifyPluginAsync, preHandlerHookHandler } from 'fastify';
import { updateTenantBudgetsRequestSchema } from '@modelrelay/contracts';
import { ValidationError } from '@modelrelay/core';
import type { BudgetReservationService } from '../../services/budget-reservations.js';

export interface AdminBudgetRouteOptions {
  budgetService: BudgetReservationService;
  adminAuth: preHandlerHookHandler;
}

export const adminBudgetRoutes: FastifyPluginAsync<AdminBudgetRouteOptions> = (fastify, opts) => {
  fastify.addHook('preHandler', opts.adminAuth);

  fastify.get<{ Params: { tenantId: string } }>(
    '/v1/admin/tenants/:tenantId/budgets',
    async (request, reply) => {
      const summary = await opts.budgetService.getTenantBudgetSummary(request.params.tenantId);
      return reply.code(200).send(summary);
    },
  );

  fastify.patch<{ Params: { tenantId: string } }>(
    '/v1/admin/tenants/:tenantId/budgets',
    async (request, reply) => {
      const parsed = updateTenantBudgetsRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        const details = parsed.error.issues
          .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
          .join('; ');
        throw new ValidationError(`Invalid budget payload: ${details}`);
      }

      const summary = await opts.budgetService.updateTenantBudgets(
        request.params.tenantId,
        parsed.data,
      );
      return reply.code(200).send(summary);
    },
  );

  return Promise.resolve();
};
