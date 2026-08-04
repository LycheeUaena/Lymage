import type { FastifyInstance } from 'fastify';
import { ErrorSchema, UpdateStatusSchema } from '@albumvault/contracts';
import { requireLocalAccess } from '../local-access.js';
import type { UpdateService } from '../update.js';

export function registerUpdateRoutes(fastify: FastifyInstance, updates: UpdateService): void {
  fastify.get(
    '/updates',
    {
      preHandler: requireLocalAccess,
      schema: { tags: ['Updates'], response: { 200: UpdateStatusSchema, 403: ErrorSchema } },
    },
    () => updates.getStatus(),
  );

  fastify.post(
    '/updates/check',
    {
      preHandler: requireLocalAccess,
      schema: { tags: ['Updates'], response: { 200: UpdateStatusSchema, 403: ErrorSchema } },
    },
    () => updates.check(),
  );

  fastify.post(
    '/updates/download',
    {
      preHandler: requireLocalAccess,
      schema: { tags: ['Updates'], response: { 200: UpdateStatusSchema, 403: ErrorSchema } },
    },
    () => updates.download(),
  );

  fastify.post(
    '/updates/apply',
    {
      preHandler: requireLocalAccess,
      schema: { tags: ['Updates'], response: { 202: UpdateStatusSchema, 403: ErrorSchema } },
    },
    async (_request, reply) => reply.status(202).send(await updates.apply()),
  );
}
