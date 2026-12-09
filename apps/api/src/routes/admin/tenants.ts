import type { FastifyPluginAsync, preHandlerHookHandler } from 'fastify';
import { createTenantRequestSchema, updateTenantRequestSchema } from '@modelrelay/contracts';
import { ValidationError } from '@modelrelay/core';
import type { TenantService } from '../../services/tenants.js';

export interface AdminTenantRouteOptions {
  tenantService: TenantService;
  adminAuth: preHandlerHookHandler;
}

export const adminTenantRoutes: FastifyPluginAsync<AdminTenantRouteOptions> = (fastify, opts) => {
  fastify.addHook('preHandler', opts.adminAuth);

  fastify.post('/v1/admin/tenants', async (request, reply) => {
    const parsed = createTenantRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      const details = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
        .join('; ');
      throw new ValidationError(`Invalid tenant payload: ${details}`);
    }

    const tenant = await opts.tenantService.createTenant(parsed.data);
    return reply.code(201).send(tenant);
  });

  fastify.get('/v1/admin/tenants', async (_request, reply) => {
    const tenants = await opts.tenantService.listTenants();
    return reply.code(200).send(tenants);
  });

  fastify.patch<{ Params: { tenantId: string } }>(
    '/v1/admin/tenants/:tenantId',
    async (request, reply) => {
      const parsed = updateTenantRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        const details = parsed.error.issues
          .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
          .join('; ');
        throw new ValidationError(`Invalid tenant update payload: ${details}`);
      }

      const tenant = await opts.tenantService.updateTenant(request.params.tenantId, parsed.data);
      return reply.code(200).send(tenant);
    },
  );

  return Promise.resolve();
};
