import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Redis } from 'ioredis';
import { PLACEHOLDER_ADMIN_SECRET } from '@modelrelay/config';
import {
  AdminNotConfiguredError,
  AdminUnauthorizedError,
  RateLimitExceededError,
  ResilienceStateUnavailableError,
} from '@modelrelay/core';

export const ADMIN_SESSION_COOKIE_NAME = 'mr_admin_session';

export interface StoredAdminSession {
  readonly csrfTokenHash: string;
  readonly expiresAtMs: number;
}

export interface CreatedAdminSession {
  readonly rawSessionToken: string;
  readonly csrfToken: string;
  readonly expiresAt: string;
}

export interface AdminSessionStore {
  saveSession(tokenHash: string, session: StoredAdminSession, ttlSeconds: number): Promise<void>;
  getSession(tokenHash: string): Promise<StoredAdminSession | null>;
  deleteSession(tokenHash: string): Promise<void>;
  consumeLoginAttempt(key: string, maxPerMinute: number): Promise<boolean>;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function sha256Buf(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export class RedisAdminSessionStore implements AdminSessionStore {
  constructor(private readonly redis: Redis) {}

  public async saveSession(
    tokenHash: string,
    session: StoredAdminSession,
    ttlSeconds: number,
  ): Promise<void> {
    try {
      await this.redis.set(
        `mr:admin_session:${tokenHash}`,
        JSON.stringify(session),
        'EX',
        ttlSeconds,
      );
    } catch {
      throw new ResilienceStateUnavailableError('Admin session store unavailable');
    }
  }

  public async getSession(tokenHash: string): Promise<StoredAdminSession | null> {
    try {
      const raw = await this.redis.get(`mr:admin_session:${tokenHash}`);
      if (!raw) {
        return null;
      }
      const parsed = JSON.parse(raw) as Partial<StoredAdminSession>;
      if (typeof parsed.csrfTokenHash !== 'string' || typeof parsed.expiresAtMs !== 'number') {
        return null;
      }
      if (parsed.expiresAtMs <= Date.now()) {
        await this.redis.del(`mr:admin_session:${tokenHash}`);
        return null;
      }
      return {
        csrfTokenHash: parsed.csrfTokenHash,
        expiresAtMs: parsed.expiresAtMs,
      };
    } catch {
      throw new ResilienceStateUnavailableError('Admin session store unavailable');
    }
  }

  public async deleteSession(tokenHash: string): Promise<void> {
    try {
      await this.redis.del(`mr:admin_session:${tokenHash}`);
    } catch {
      throw new ResilienceStateUnavailableError('Admin session store unavailable');
    }
  }

  public async consumeLoginAttempt(key: string, maxPerMinute: number): Promise<boolean> {
    const windowKey = `mr:admin_login_rl:${sha256Hex(key)}:${String(Math.floor(Date.now() / 60_000))}`;
    try {
      const count = await this.redis.incr(windowKey);
      if (count === 1) {
        await this.redis.expire(windowKey, 65);
      }
      return count <= maxPerMinute;
    } catch {
      throw new ResilienceStateUnavailableError('Admin login rate-limit store unavailable');
    }
  }
}

export class InMemoryAdminSessionStore implements AdminSessionStore {
  public readonly sessions = new Map<string, StoredAdminSession>();
  public readonly loginAttempts = new Map<string, number>();

  public saveSession(
    tokenHash: string,
    session: StoredAdminSession,
    _ttlSeconds: number,
  ): Promise<void> {
    this.sessions.set(tokenHash, session);
    return Promise.resolve();
  }

  public getSession(tokenHash: string): Promise<StoredAdminSession | null> {
    const entry = this.sessions.get(tokenHash);
    if (!entry) {
      return Promise.resolve(null);
    }
    if (entry.expiresAtMs <= Date.now()) {
      this.sessions.delete(tokenHash);
      return Promise.resolve(null);
    }
    return Promise.resolve(entry);
  }

  public deleteSession(tokenHash: string): Promise<void> {
    this.sessions.delete(tokenHash);
    return Promise.resolve();
  }

  public consumeLoginAttempt(key: string, maxPerMinute: number): Promise<boolean> {
    const bucket = `${sha256Hex(key)}:${String(Math.floor(Date.now() / 60_000))}`;
    const next = (this.loginAttempts.get(bucket) ?? 0) + 1;
    this.loginAttempts.set(bucket, next);
    return Promise.resolve(next <= maxPerMinute);
  }
}

export class AdminSessionService {
  constructor(
    private readonly store: AdminSessionStore,
    private readonly adminSecret: string | undefined,
    private readonly sessionTtlSeconds: number,
    private readonly loginRpm: number,
  ) {}

  public assertAdminConfigured(): string {
    if (
      !this.adminSecret ||
      this.adminSecret.trim().length === 0 ||
      this.adminSecret === PLACEHOLDER_ADMIN_SECRET
    ) {
      throw new AdminNotConfiguredError();
    }
    return this.adminSecret;
  }

  public verifyAdminSecret(suppliedSecret: string): void {
    const expected = this.assertAdminConfigured();
    if (!suppliedSecret || suppliedSecret.trim().length === 0) {
      throw new AdminUnauthorizedError('Missing administrative credentials');
    }
    const ok = timingSafeEqual(sha256Buf(expected), sha256Buf(suppliedSecret));
    if (!ok) {
      throw new AdminUnauthorizedError('Invalid administrative credentials');
    }
  }

  public async enforceLoginRateLimit(clientIdentifier: string): Promise<void> {
    const allowed = await this.store.consumeLoginAttempt(clientIdentifier, this.loginRpm);
    if (!allowed) {
      throw new RateLimitExceededError('Too many admin login attempts; retry later', {
        'retry-after': '60',
      });
    }
  }

  public async createSession(): Promise<CreatedAdminSession> {
    this.assertAdminConfigured();
    const rawSessionToken = randomBytes(32).toString('base64url');
    const csrfToken = randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(rawSessionToken);
    const csrfTokenHash = sha256Hex(csrfToken);
    const expiresAtMs = Date.now() + this.sessionTtlSeconds * 1000;

    await this.store.saveSession(tokenHash, { csrfTokenHash, expiresAtMs }, this.sessionTtlSeconds);

    return {
      rawSessionToken,
      csrfToken,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  public async validateSession(rawSessionToken: string): Promise<StoredAdminSession | null> {
    this.assertAdminConfigured();
    if (!rawSessionToken || rawSessionToken.trim().length === 0) {
      return null;
    }
    const tokenHash = sha256Hex(rawSessionToken);
    return this.store.getSession(tokenHash);
  }

  public validateCsrfToken(session: StoredAdminSession, suppliedCsrf: string): boolean {
    if (!suppliedCsrf || suppliedCsrf.trim().length === 0) {
      return false;
    }
    return timingSafeEqual(Buffer.from(session.csrfTokenHash, 'hex'), sha256Buf(suppliedCsrf));
  }

  public async revokeSession(rawSessionToken: string): Promise<void> {
    if (!rawSessionToken || rawSessionToken.trim().length === 0) {
      return;
    }
    const tokenHash = sha256Hex(rawSessionToken);
    await this.store.deleteSession(tokenHash);
  }
}
