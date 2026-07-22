import type { FastifyInstance } from 'fastify';
import {
  DirectoryListQuerySchema,
  DirectoryListSchema,
  DirectoryRootListSchema,
  ErrorSchema,
  SystemCapabilitiesSchema,
} from '@albumvault/contracts';
import type { DirectoryBrowser } from '../directory-browser.js';
import { isLoopbackAddress, requireLocalAccess } from '../local-access.js';

export function registerSystemRoutes(
  fastify: FastifyInstance,
  directories: DirectoryBrowser,
): void {
  fastify.get(
    '/system/capabilities',
    {
      schema: { tags: ['System'], response: { 200: SystemCapabilitiesSchema } },
    },
    (request) => ({ canRevealMedia: process.platform === 'win32' && isLoopbackAddress(request.ip) }),
  );

  fastify.get(
    '/system/directories/roots',
    {
      preHandler: requireLocalAccess,
      schema: {
        tags: ['System'],
        response: { 200: DirectoryRootListSchema, 403: ErrorSchema },
      },
    },
    async () => ({ items: await directories.listRoots() }),
  );

  fastify.get(
    '/system/directories',
    {
      preHandler: requireLocalAccess,
      schema: {
        tags: ['System'],
        querystring: DirectoryListQuerySchema,
        response: {
          200: DirectoryListSchema,
          400: ErrorSchema,
          403: ErrorSchema,
          404: ErrorSchema,
        },
      },
    },
    async (request) => directories.listDirectories((request.query as { path: string }).path),
  );
}
