import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest, preHandlerHookHandler } from 'fastify';
import { PLACEHOLDER_ADMIN_SECRET } from '@modelrelay/config';
import { AdminNotConfiguredError, AdminUnauthorizedError } from '@modelrelay/core';

function sha256Buffer(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function createAdminAuthPreHandler(adminSecret: string | undefined): preHandlerHookHandler {
  return (request: FastifyRequest, _reply, done): void => {
    if (
      !adminSecret ||
      adminSecret.trim().length === 0 ||
      adminSecret === PLACEHOLDER_ADMIN_SECRET
    ) {
      done(new AdminNotConfiguredError());
      return;
    }

    const supplied = request.headers['x-admin-secret'];
    if (typeof supplied !== 'string' || supplied.trim().length === 0) {
      done(new AdminUnauthorizedError('Missing administrative credentials'));
      return;
    }

    const expectedHash = sha256Buffer(adminSecret);
    const suppliedHash = sha256Buffer(supplied);
    if (!timingSafeEqual(expectedHash, suppliedHash)) {
      done(new AdminUnauthorizedError('Invalid administrative credentials'));
      return;
    }

    done();
  };
}
