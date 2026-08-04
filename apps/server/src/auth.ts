import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { AlbumVaultDatabase } from '@albumvault/db';
import { authCredential, authSession } from '@albumvault/db/schema';
import { ERROR_CODES, type AuthStatus, type CredentialInput, type LoginInput } from '@albumvault/contracts';
import { eq, lt } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { isLoopbackAddress } from './local-access.js';

const scryptAsync = promisify(scrypt);
const SESSION_COOKIE = 'albumvault_session';
const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export interface LoginResult { token: string; status: AuthStatus }

export interface AuthService {
  status(request: FastifyRequest): AuthStatus;
  authenticate(request: FastifyRequest): boolean;
  login(request: FastifyRequest, input: LoginInput): Promise<LoginResult>;
  logout(request: FastifyRequest): void;
  setCredentials(input: CredentialInput): Promise<AuthStatus>;
  sessionCookie(token: string, secure: boolean): string;
  clearSessionCookie(secure: boolean): string;
}

export function createAuthService(db: AlbumVaultDatabase): AuthService {
  const configured = () => db.select().from(authCredential).where(eq(authCredential.id, 1)).get();

  const sessionFor = (request: FastifyRequest) => {
    const token = readAuthToken(request);
    if (!token) return undefined;
    const tokenHash = hashToken(token);
    const now = new Date();
    const session = db.select().from(authSession).where(eq(authSession.tokenHash, tokenHash)).get();
    if (!session) return undefined;
    if (Date.parse(session.expiresAt) <= now.getTime()) {
      db.delete(authSession).where(eq(authSession.tokenHash, tokenHash)).run();
      return undefined;
    }
    if (now.getTime() - Date.parse(session.lastSeenAt) >= SESSION_TOUCH_INTERVAL_MS) {
      db.update(authSession).set({ lastSeenAt: now.toISOString() }).where(eq(authSession.tokenHash, tokenHash)).run();
    }
    return session;
  };

  const status = (request: FastifyRequest): AuthStatus => {
    const localAccess = isLoopbackAddress(request.ip);
    const credential = configured();
    const authenticated = localAccess || Boolean(sessionFor(request));
    return {
      localAccess,
      requiresLogin: !localAccess,
      authenticated,
      configured: Boolean(credential),
      username: localAccess || authenticated ? credential?.username ?? null : null,
    };
  };

  return {
    status,
    authenticate(request) { return status(request).authenticated; },
    async login(request, input) {
      const credential = configured();
      if (!credential) throw new AuthNotConfiguredError();
      const actual = (await scryptAsync(input.password, Buffer.from(credential.passwordSalt, 'base64'), 32)) as Buffer;
      const expected = Buffer.from(credential.passwordHash, 'base64');
      const validPassword = actual.length === expected.length && timingSafeEqual(actual, expected);
      const validUsername = safeTextEqual(input.username, credential.username);
      if (!validUsername || !validPassword) throw new InvalidCredentialsError();
      const token = randomBytes(32).toString('hex');
      const now = new Date();
      db.delete(authSession).where(lt(authSession.expiresAt, now.toISOString())).run();
      db.insert(authSession).values({
        tokenHash: hashToken(token),
        createdAt: now.toISOString(),
        lastSeenAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + SESSION_DURATION_MS).toISOString(),
      }).run();
      return {
        token,
        status: { ...status(request), authenticated: true, username: credential.username },
      };
    },
    logout(request) {
      const token = readAuthToken(request);
      if (token) db.delete(authSession).where(eq(authSession.tokenHash, hashToken(token))).run();
    },
    async setCredentials(input) {
      const username = input.username.trim();
      if (!username) throw new InvalidCredentialsError('Username must not be blank');
      const salt = randomBytes(16);
      const passwordHash = (await scryptAsync(input.password, salt, 32)) as Buffer;
      db.transaction((tx) => {
        tx.insert(authCredential).values({
          id: 1,
          username,
          passwordHash: passwordHash.toString('base64'),
          passwordSalt: salt.toString('base64'),
          updatedAt: new Date().toISOString(),
        }).onConflictDoUpdate({
          target: authCredential.id,
          set: {
            username,
            passwordHash: passwordHash.toString('base64'),
            passwordSalt: salt.toString('base64'),
            updatedAt: new Date().toISOString(),
          },
        }).run();
        tx.delete(authSession).run();
      });
      return { localAccess: true, requiresLogin: false, authenticated: true, configured: true, username };
    },
    sessionCookie(token, secure) {
      return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${String(SESSION_DURATION_MS / 1000)}${secure ? '; Secure' : ''}`;
    },
    clearSessionCookie(secure) {
      return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
    },
  };
}

function hashToken(token: string): string { return createHash('sha256').update(token).digest('hex'); }

function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of header?.split(';') ?? []) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    return /^[a-f0-9]{64}$/i.test(value) ? value : undefined;
  }
  return undefined;
}

function readAuthToken(request: FastifyRequest): string | undefined {
  const authorization = request.headers.authorization;
  if (authorization?.startsWith('Bearer ')) {
    const bearer = authorization.slice('Bearer '.length).trim();
    if (/^[a-f0-9]{64}$/i.test(bearer)) return bearer;
  }
  return readCookie(request.headers.cookie, SESSION_COOKIE);
}

function safeTextEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export class AuthRequiredError extends Error {
  readonly code = ERROR_CODES.AUTH_REQUIRED;
  readonly statusCode = 401;
  constructor() { super('Authentication is required'); this.name = 'AuthRequiredError'; }
}
export class InvalidCredentialsError extends Error {
  readonly code = ERROR_CODES.INVALID_CREDENTIALS;
  readonly statusCode = 401;
  constructor(message = 'Invalid username or password') { super(message); this.name = 'InvalidCredentialsError'; }
}
export class AuthNotConfiguredError extends Error {
  readonly code = ERROR_CODES.AUTH_NOT_CONFIGURED;
  readonly statusCode = 503;
  constructor() { super('LAN access credentials have not been configured'); this.name = 'AuthNotConfiguredError'; }
}
export class TooManyAttemptsError extends Error {
  readonly code = ERROR_CODES.TOO_MANY_ATTEMPTS;
  readonly statusCode = 429;
  constructor() { super('Too many login attempts'); this.name = 'TooManyAttemptsError'; }
}
