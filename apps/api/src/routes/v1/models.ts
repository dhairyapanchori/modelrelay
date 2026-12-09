import type { FastifyPluginAsync } from 'fastify';
import type { GatewayRouteOptions } from './chat.js';

export const v1ModelsRoutes: FastifyPluginAsync<GatewayRouteOptions> = (fastify, opts) => {
  fastify.addHook('preHandler', opts.gatewayAuth);

  fastify.get('/v1/models', async (_request, reply) => {
    const models = opts.gateway.listModels();
    return reply.code(200).send(models);
  });

  return Promise.resolve();
};
