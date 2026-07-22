import type { FastifyRequest } from 'fastify';
import { ERROR_CODES } from '@albumvault/contracts';

export function isLoopbackAddress(address: string): boolean {
  const normalized = address
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (normalized === '::1' || normalized === 'localhost') return true;
  const ipv4 = normalized.startsWith('::ffff:') ? normalized.slice(7) : normalized;
  return /^127(?:\.\d{1,3}){3}$/.test(ipv4);
}

export function requireLocalAccess(request: FastifyRequest): Promise<void> {
  if (!isLoopbackAddress(request.ip)) return Promise.reject(new LocalAccessRequiredError());
  return Promise.resolve();
}

export class LocalAccessRequiredError extends Error {
  readonly code = ERROR_CODES.LOCAL_ACCESS_REQUIRED;
  readonly statusCode = 403;

  constructor() {
    super('This operation is only available from the Lymage host');
    this.name = 'LocalAccessRequiredError';
  }
}
