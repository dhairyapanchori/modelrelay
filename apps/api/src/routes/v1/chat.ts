import type { FastifyPluginAsync, preHandlerAsyncHookHandler } from 'fastify';
import { chatCompletionRequestSchema } from '@modelrelay/contracts';
import { ValidationError } from '@modelrelay/core';
import type { GatewayService } from '../../services/gateway.js';

export interface GatewayRouteOptions {
  gateway: GatewayService;
  gatewayAuth: preHandlerAsyncHookHandler;
}

export const v1ChatRoutes: FastifyPluginAsync<GatewayRouteOptions> = (fastify, opts) => {
  fastify.addHook('preHandler', opts.gatewayAuth);

  fastify.post('/v1/chat/completions', async (request, reply) => {
    const parsed = chatCompletionRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      const details = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
        .join('; ');
      throw new ValidationError(`Invalid chat completion request: ${details}`);
    }

    const completion = await opts.gateway.createChatCompletion(parsed.data);
    return reply.code(200).send(completion);
  });

  return Promise.resolve();
};
