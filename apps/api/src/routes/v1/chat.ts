import type { FastifyPluginAsync, preHandlerAsyncHookHandler } from 'fastify';
import { chatCompletionRequestSchema } from '@modelrelay/contracts';
import { UnauthorizedError, ValidationError } from '@modelrelay/core';
import type { GatewayService } from '../../services/gateway.js';
import type { UsageAccountingService } from '../../services/usage-accounting.js';

export interface GatewayRouteOptions {
  gateway: GatewayService;
  gatewayAuth: preHandlerAsyncHookHandler;
  usageAccounting?: UsageAccountingService;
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

    if (!opts.usageAccounting) {
      const completion = await opts.gateway.createChatCompletion(parsed.data);
      return reply.code(200).send(completion);
    }

    if (!request.auth) {
      throw new UnauthorizedError('API key authentication context missing');
    }

    const completion = await opts.usageAccounting.executeMeteredChatCompletion({
      requestId: request.id,
      tenantId: request.auth.tenantId,
      apiKeyId: request.auth.apiKeyId,
      request: parsed.data,
      gateway: opts.gateway,
    });
    return reply.code(200).send(completion);
  });

  return Promise.resolve();
};
