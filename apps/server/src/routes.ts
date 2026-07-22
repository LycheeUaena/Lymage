import type { FastifyInstance } from 'fastify';
import {
  BrowseLibraryListSchema,
  ErrorSchema,
  LibraryInputSchema,
  LibraryListSchema,
  LibraryPatchSchema,
  LibrarySchema,
  type LibraryInput,
  type LibraryPatch,
} from '@albumvault/contracts';
import type { LibraryService } from './library.js';
import type { FolderService } from './folder.js';
import { requireLocalAccess } from './local-access.js';

const LibraryIdParamsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: {
    id: { type: 'integer', minimum: 1 },
  },
} as const;

export function registerLibraryRoutes(
  fastify: FastifyInstance,
  libraryService: LibraryService,
  folderService: FolderService,
): void {
  fastify.post(
    '/libraries',
    {
      preHandler: requireLocalAccess,
      schema: {
        tags: ['Libraries'],
        body: LibraryInputSchema,
        response: { 201: LibrarySchema, 400: ErrorSchema, 403: ErrorSchema, 409: ErrorSchema },
      },
    },
    async (request, reply) => {
      const created = await libraryService.create(request.body as LibraryInput);
      return reply.status(201).send(created);
    },
  );

  fastify.get(
    '/browse/libraries',
    {
      schema: {
        tags: ['Libraries'],
        response: { 200: BrowseLibraryListSchema },
      },
    },
    () => ({ items: folderService.listBrowseLibraries() }),
  );

  fastify.get(
    '/libraries',
    {
      preHandler: requireLocalAccess,
      schema: {
        tags: ['Libraries'],
        response: { 200: LibraryListSchema, 403: ErrorSchema },
      },
    },
    async () => ({ items: await libraryService.list() }),
  );

  fastify.get(
    '/libraries/:id',
    {
      preHandler: requireLocalAccess,
      schema: {
        tags: ['Libraries'],
        params: LibraryIdParamsSchema,
        response: { 200: LibrarySchema, 403: ErrorSchema, 404: ErrorSchema },
      },
    },
    async (request) => {
      const { id } = request.params as { id: number };
      return libraryService.getById(id);
    },
  );

  fastify.patch(
    '/libraries/:id',
    {
      preHandler: requireLocalAccess,
      schema: {
        tags: ['Libraries'],
        params: LibraryIdParamsSchema,
        body: LibraryPatchSchema,
        response: {
          200: LibrarySchema,
          400: ErrorSchema,
          403: ErrorSchema,
          404: ErrorSchema,
          409: ErrorSchema,
        },
      },
    },
    async (request) => {
      const { id } = request.params as { id: number };
      return libraryService.update(id, request.body as LibraryPatch);
    },
  );

  fastify.delete(
    '/libraries/:id',
    {
      preHandler: requireLocalAccess,
      schema: {
        tags: ['Libraries'],
        params: LibraryIdParamsSchema,
        response: { 204: { type: 'null' }, 403: ErrorSchema, 404: ErrorSchema },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: number };
      await libraryService.delete(id);
      return reply.status(204).send();
    },
  );
}
