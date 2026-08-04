import type { FastifyInstance } from 'fastify';
import { ErrorSchema, FolderParamsSchema } from '@albumvault/contracts';
import type { FolderService } from '../folder.js';
import type { SmartCoverService } from '../smart-cover.js';
import type { ThumbnailService } from '../thumbnail.js';

const CoverQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    width: { type: 'integer', minimum: 160, maximum: 1920, default: 480 },
    height: { type: 'integer', minimum: 100, maximum: 1200, default: 300 },
  },
} as const;

export function registerSmartCoverRoutes(
  fastify: FastifyInstance,
  smartCovers: SmartCoverService,
  folders: FolderService,
  thumbnails: ThumbnailService,
): void {
  fastify.get(
    '/folders/:id/cover',
    {
      schema: {
        tags: ['Folders'],
        params: FolderParamsSchema,
        querystring: CoverQuerySchema,
        response: {
          200: { type: 'string', format: 'binary' },
          304: { type: 'null' },
          404: ErrorSchema,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: number };
      const { width = 480, height = 300 } = request.query as { width?: number; height?: number };
      const smart = await smartCovers.getCover(id, width, height);
      const folder = folders.getFolder(id);
      const result =
        smart ??
        (folder.coverImageId
          ? await thumbnails.getThumbnail(folder.coverImageId, {
              width: Math.max(width, height),
              format: 'webp',
            })
          : null);
      if (!result)
        return reply
          .status(404)
          .send({ code: 'NOT_FOUND', message: 'Folder cover not found', requestId: request.id });
      reply.header('Content-Type', result.contentType);
      reply.header('ETag', result.etag);
      reply.header('Last-Modified', result.lastModified);
      reply.header('Cache-Control', 'public, max-age=300, stale-while-revalidate=86400');
      if (request.headers['if-none-match'] === result.etag) return reply.status(304).send();
      return reply.send(result.buffer);
    },
  );

  fastify.get(
    '/libraries/:id/cover',
    {
      schema: {
        tags: ['Libraries'],
        params: FolderParamsSchema,
        querystring: CoverQuerySchema,
        response: {
          200: { type: 'string', format: 'binary' },
          304: { type: 'null' },
          404: ErrorSchema,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: number };
      const { width = 720, height = 450 } = request.query as { width?: number; height?: number };
      const smart = await smartCovers.getLibraryCover(id, width, height);
      const library = folders.listBrowseLibraries().find((item) => item.id === id);
      const result =
        smart ??
        (library?.coverMediaType === 'image' && library.coverMediaId
          ? await thumbnails.getThumbnail(library.coverMediaId, {
              width: Math.max(width, height),
              format: 'webp',
            })
          : null);
      if (!result)
        return reply
          .status(404)
          .send({ code: 'NOT_FOUND', message: 'Library cover not found', requestId: request.id });
      reply.header('Content-Type', result.contentType);
      reply.header('ETag', result.etag);
      reply.header('Last-Modified', result.lastModified);
      reply.header('Cache-Control', 'public, max-age=300, stale-while-revalidate=86400');
      if (request.headers['if-none-match'] === result.etag) return reply.status(304).send();
      return reply.send(result.buffer);
    },
  );
}
