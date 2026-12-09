import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { InvalidApiKeyError, RateLimitExceededError, UnauthorizedError } from '@modelrelay/core';
import type { TelemetryService } from '../observability/telemetry.js';
import type { ApiKeyService, AuthenticatedKeyContext } from '../services/api-keys.js';
import type { RateLimiter } from '../services/rate-limiter.js';

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthenticatedKeyContext;
  }
}

function extractSingleHeader(value: string | string[] | undefined): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

export function extractApiKeyFromRequest(request: FastifyRequest): string {
  const authHeader = extractSingleHeader(request.headers.authorization);
  const apiKeyHeader = extractSingleHeader(request.headers['x-api-key']);

  let bearerToken: string | null = null;
  if (authHeader !== null) {
    const match = /^Bearer\s+(\S+)$/i.exec(authHeader);
    if (!match?.[1]) {
      throw new UnauthorizedError('Invalid Authorization header format');
    }
    bearerToken = match[1];
  }

  if (bearerToken !== null && apiKeyHeader !== null && bearerToken !== apiKeyHeader) {
    throw new InvalidApiKeyError('Conflicting API key credentials provided');
  }

  const token = bearerToken ?? apiKeyHeader;
  if (!token) {
    throw new UnauthorizedError('API key credentials are required');
  }

  return token;
}

export function createGatewayAuthPreHandler(
  apiKeyService: ApiKeyService,
  rateLimiter: RateLimiter,
  telemetry?: TelemetryService,
): preHandlerAsyncHookHandler {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const token = extractApiKeyFromRequest(request);
    const context = await apiKeyService.authenticate(token);
    request.auth = context;

    const decision = await rateLimiter.checkAndConsume({
      tenantId: context.tenantId,
      apiKeyId: context.apiKeyId,
      tenantLimit: context.effectiveTenantRpm,
      apiKeyLimit: context.effectiveApiKeyRpm,
    });

    for (const [headerName, headerValue] of Object.entries(decision.headers)) {
      void reply.header(headerName, headerValue);
    }

    if (!decision.allowed) {
      telemetry?.recordRateLimitDenial(decision.exceededDimension === 'tenant' ? 'tenant' : 'key');
      throw new RateLimitExceededError(
        `Rate limit exceeded for ${decision.exceededDimension === 'tenant' ? 'tenant' : 'API key'}`,
        decision.headers,
      );
    }
  };
}
