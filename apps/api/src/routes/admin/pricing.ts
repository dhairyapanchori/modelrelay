import type { FastifyPluginAsync, preHandlerHookHandler } from 'fastify';
import { createPricingRequestSchema } from '@modelrelay/contracts';
import { ValidationError } from '@modelrelay/core';
import type { PricingService } from '../../services/pricing.js';

export interface AdminPricingRouteOptions {
  pricingService: PricingService;
  adminAuth: preHandlerHookHandler;
}

export const adminPricingRoutes: FastifyPluginAsync<AdminPricingRouteOptions> = (fastify, opts) => {
  fastify.addHook('preHandler', opts.adminAuth);

  fastify.get('/v1/admin/pricing', async (_request, reply) => {
    const items = await opts.pricingService.listPricing();
    return reply.code(200).send(items);
  });

  fastify.post('/v1/admin/pricing', async (request, reply) => {
    const parsed = createPricingRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      const details = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
        .join('; ');
      throw new ValidationError(`Invalid pricing payload: ${details}`);
    }

    const created = await opts.pricingService.createPricingVersion(parsed.data);
    return reply.code(201).send(created);
  });

  return Promise.resolve();
};
