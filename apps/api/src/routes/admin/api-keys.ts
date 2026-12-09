import type { FastifyPluginAsync, preHandlerHookHandler } from 'fastify';
import { createApiKeyRequestSchema } from '@modelrelay/contracts';
import { ValidationError } from '@modelrelay/core';
import type { ApiKeyService } from '../../services/api-keys.js';

export interface AdminApiKeyRouteOptions {
  apiKeyService: ApiKeyService;
  adminAuth: preHandlerHookHandler;
}

export const adminApiKeyRoutes: FastifyPluginAsync<AdminApiKeyRouteOptions> = (fastify, opts) => {
  fastify.addHook('preHandler', opts.adminAuth);

  fastify.post<{ Params: { tenantId: string } }>(
    '/v1/admin/tenants/:tenantId/api-keys',
    async (request, reply) => {
      const parsed = createApiKeyRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        const details = parsed.error.issues
          .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
          .join('; ');
        throw new ValidationError(`Invalid API key payload: ${details}`);
      }

      const created = await opts.apiKeyService.createApiKey(request.params.tenantId, parsed.data);
      return reply.code(201).send(created);
    },
  );

  fastify.get<{ Params: { tenantId: string } }>(
    '/v1/admin/tenants/:tenantId/api-keys',
    async (request, reply) => {
      const keys = await opts.apiKeyService.listApiKeys(request.params.tenantId);
      return reply.code(200).send(keys);
    },
  );

  fastify.delete<{ Params: { apiKeyId: string } }>(
    '/v1/admin/api-keys/:apiKeyId',
    async (request, reply) => {
      const revoked = await opts.apiKeyService.revokeApiKey(request.params.apiKeyId);
      return reply.code(200).send(revoked);
    },
  );

  return Promise.resolve();
};
