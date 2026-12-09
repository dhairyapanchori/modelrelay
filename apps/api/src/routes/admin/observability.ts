import type { FastifyPluginAsync, preHandlerHookHandler } from 'fastify';
import {
  observabilityRangeQuerySchema,
  observabilityRequestsQuerySchema,
} from '@modelrelay/contracts';
import { ValidationError } from '@modelrelay/core';
import type { ObservabilityService } from '../../services/observability.js';

export interface AdminObservabilityRouteOptions {
  observabilityService: ObservabilityService;
  adminAuth: preHandlerHookHandler;
}

export const adminObservabilityRoutes: FastifyPluginAsync<AdminObservabilityRouteOptions> = (
  fastify,
  opts,
) => {
  fastify.addHook('preHandler', opts.adminAuth);

  fastify.get('/v1/admin/observability/overview', async (request, reply) => {
    const parsed = observabilityRangeQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      const details = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'query'}: ${issue.message}`)
        .join('; ');
      throw new ValidationError(`Invalid overview query: ${details}`);
    }
    const overview = await opts.observabilityService.getOverview(parsed.data.range);
    return reply.code(200).send(overview);
  });

  fastify.get('/v1/admin/observability/timeseries', async (request, reply) => {
    const parsed = observabilityRangeQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      const details = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'query'}: ${issue.message}`)
        .join('; ');
      throw new ValidationError(`Invalid timeseries query: ${details}`);
    }
    const timeseries = await opts.observabilityService.getTimeseries(parsed.data.range);
    return reply.code(200).send(timeseries);
  });

  fastify.get('/v1/admin/observability/providers', async (request, reply) => {
    const parsed = observabilityRangeQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      const details = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'query'}: ${issue.message}`)
        .join('; ');
      throw new ValidationError(`Invalid providers query: ${details}`);
    }
    const providers = await opts.observabilityService.getProviders(parsed.data.range);
    return reply.code(200).send(providers);
  });

  fastify.get('/v1/admin/observability/requests', async (request, reply) => {
    const parsed = observabilityRequestsQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      const details = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'query'}: ${issue.message}`)
        .join('; ');
      throw new ValidationError(`Invalid requests query: ${details}`);
    }
    const requests = await opts.observabilityService.listRequests(parsed.data);
    return reply.code(200).send(requests);
  });

  return Promise.resolve();
};
