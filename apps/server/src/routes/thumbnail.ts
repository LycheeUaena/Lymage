import type { FastifyInstance } from 'fastify';
import {
  ErrorSchema,
  ThumbnailQuerySchema,
  ThumbnailParamsSchema,
  type ThumbnailQuery,
} from '@albumvault/contracts';
import type { ThumbnailService, ThumbnailResult } from '../thumbnail.js';

export function registerThumbnailRoutes(
  fastify: FastifyInstance,
  thumbnailService: ThumbnailService,
): void {
  fastify.get(
    '/images/:id/thumbnail',
    {
      schema: {
        tags: ['Thumbnails'],
        params: ThumbnailParamsSchema,
        querystring: ThumbnailQuerySchema,
        response: {
          200: {
            type: 'string',
            format: 'binary',
            description: 'Thumbnail image data',
          },
          304: {
            type: 'null',
            description: 'Not Modified (cached)',
          },
          400: ErrorSchema,
          404: ErrorSchema,
          409: ErrorSchema,
          500: ErrorSchema,
          503: ErrorSchema,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: number };
      const query = request.query as ThumbnailQuery;

      const result: ThumbnailResult = await thumbnailService.getThumbnail(id, {
        width: query.width,
        format: query.format,
      });

      // Set cache headers
      reply.header('Content-Type', result.contentType);
      reply.header('ETag', result.etag);
      reply.header('Last-Modified', result.lastModified);
      reply.header('Cache-Control', 'public, max-age=0, must-revalidate');

      // Handle conditional requests (304 Not Modified)
      const ifNoneMatch = request.headers['if-none-match'];
      if (ifNoneMatch && matchesEtag(ifNoneMatch, result.etag)) {
        return await reply.status(304).send();
      }

      const ifModifiedSince = request.headers['if-modified-since'];
      if (!ifNoneMatch && ifModifiedSince) {
        const sinceDate = Date.parse(ifModifiedSince);
        const lastModDate = Date.parse(result.lastModified);
        if (!Number.isNaN(sinceDate) && !Number.isNaN(lastModDate) && sinceDate >= lastModDate) {
          return await reply.status(304).send();
        }
      }

      return reply.send(result.buffer);
    },
  );
}

function matchesEtag(header: string, etag: string): boolean {
  if (header.trim() === '*') return true;
  const normalizedEtag = etag.replace(/^W\//, '');
  return header
    .split(',')
    .some((candidate) => candidate.trim().replace(/^W\//, '') === normalizedEtag);
}
