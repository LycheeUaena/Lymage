import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  AuthStatusSchema,
  CredentialInputSchema,
  ErrorSchema,
  LoginInputSchema,
  type CredentialInput,
  type LoginInput,
} from '@albumvault/contracts';
import { AuthRequiredError, TooManyAttemptsError, type AuthService } from '../auth.js';
import { requireLocalAccess } from '../local-access.js';

const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 8;
const PUBLIC_ROUTES = new Set([
  '/health',
  '/auth/status',
  '/auth/login',
  '/auth/logout',
  '/api/v1/health',
  '/api/v1/auth/status',
  '/api/v1/auth/login',
  '/api/v1/auth/logout',
]);

export function registerAuthRoutes(fastify: FastifyInstance, auth: AuthService): void {
  const attempts = new Map<string, { count: number; resetAt: number }>();
  const limitLogin = (request: FastifyRequest): void => {
    const now = Date.now();
    const current = attempts.get(request.ip);
    if (!current || current.resetAt <= now) {
      attempts.set(request.ip, { count: 1, resetAt: now + WINDOW_MS });
      return;
    }
    current.count++;
    if (current.count > MAX_ATTEMPTS) throw new TooManyAttemptsError();
  };

  fastify.get('/auth/status', { schema: { tags: ['Authentication'], response: { 200: AuthStatusSchema } } }, (request) => auth.status(request));
  fastify.post('/auth/login', {
    schema: { tags: ['Authentication'], body: LoginInputSchema, response: { 200: AuthStatusSchema, 401: ErrorSchema, 429: ErrorSchema, 503: ErrorSchema } },
  }, async (request, reply) => {
    limitLogin(request);
    const result = await auth.login(request, request.body as LoginInput);
    attempts.delete(request.ip);
    reply.header('Set-Cookie', auth.sessionCookie(result.token, request.protocol === 'https'));
    return result.status;
  });
  fastify.post('/auth/logout', { schema: { tags: ['Authentication'], response: { 204: { type: 'null' } } } }, (request, reply) => {
    auth.logout(request);
    reply.header('Set-Cookie', auth.clearSessionCookie(request.protocol === 'https'));
    return reply.status(204).send();
  });
  fastify.put('/auth/credentials', {
    preHandler: requireLocalAccess,
    schema: { tags: ['Authentication'], body: CredentialInputSchema, response: { 200: AuthStatusSchema, 400: ErrorSchema, 403: ErrorSchema } },
  }, (request) => auth.setCredentials(request.body as CredentialInput));
}

export function requireLanAuthentication(auth: AuthService) {
  return (request: FastifyRequest): Promise<void> => {
    const path = request.routeOptions.url ?? request.url.split('?')[0] ?? '';
    if (PUBLIC_ROUTES.has(path)) return Promise.resolve();
    if (!auth.authenticate(request)) return Promise.reject(new AuthRequiredError());
    return Promise.resolve();
  };
}
