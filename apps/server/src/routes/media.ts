import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  DeletionResultSchema,
  BatchDeleteMediaBodySchema,
  BatchDeleteMediaResultSchema,
  ErrorSchema,
  MediaFavoriteBodySchema,
  MediaItemSchema,
  MediaPageQuerySchema,
  MediaPageSchema,
  MediaParamsSchema,
  type MediaPageQuery,
} from '@albumvault/contracts';
import type { GalleryService, MediaStreamInfo } from '../gallery.js';
import type { DeletionService } from '../deletion.js';
import { requireLocalAccess } from '../local-access.js';
import { streamMediaFile } from '../media-stream.js';
import type { ThumbnailService } from '../thumbnail.js';
import type { PosterResult } from '../media-preview.js';
import { ThumbnailQuerySchema } from '@albumvault/contracts';
import type { ExplorerLauncher } from '../windows-reveal.js';
import { revealInWindowsExplorer } from '../windows-reveal.js';

export function registerMediaRoutes(
  fastify: FastifyInstance,
  gallery: GalleryService,
  thumbnailService: ThumbnailService,
  previewService: { getPoster(id: number, width?: number): Promise<PosterResult> },
  deletion?: DeletionService,
  explorerLauncher?: ExplorerLauncher,
): void {
  fastify.get(
    '/favorites',
    {
      schema: {
        tags: ['Media'],
        querystring: MediaPageQuerySchema,
        response: { 200: MediaPageSchema, 400: ErrorSchema },
      },
    },
    (request) => {
      const query = request.query as MediaPageQuery;
      return gallery.listFavoriteMedia({
        cursor: query.cursor,
        limit: query.limit ?? 40,
        folderId: query.folderId,
      });
    },
  );

  fastify.get(
    '/media/:id',
    {
      schema: {
        tags: ['Media'],
        params: MediaParamsSchema,
        response: { 200: MediaItemSchema, 404: ErrorSchema },
      },
    },
    (request) => gallery.getMediaMeta((request.params as { id: number }).id),
  );

  fastify.patch(
    '/media/:id/favorite',
    {
      schema: {
        tags: ['Media'],
        params: MediaParamsSchema,
        body: MediaFavoriteBodySchema,
        response: { 200: MediaItemSchema, 400: ErrorSchema, 403: ErrorSchema, 404: ErrorSchema },
      },
    },
    (request) => {
      const { id } = request.params as { id: number };
      const { isFavorite } = request.body as { isFavorite: boolean };
      return gallery.setMediaFavorite(id, isFavorite);
    },
  );

  fastify.post(
    '/media/:id/favorite',
    {
      schema: {
        tags: ['Media'],
        params: MediaParamsSchema,
        body: MediaFavoriteBodySchema,
        response: { 200: MediaItemSchema, 400: ErrorSchema, 403: ErrorSchema, 404: ErrorSchema },
      },
    },
    (request) => {
      const { id } = request.params as { id: number };
      const { isFavorite } = request.body as { isFavorite: boolean };
      return gallery.setMediaFavorite(id, isFavorite);
    },
  );

  if (deletion) {
    fastify.post(
      '/media/batch-delete',
      {
        schema: {
          tags: ['Media'],
          body: BatchDeleteMediaBodySchema,
          response: { 200: BatchDeleteMediaResultSchema, 400: ErrorSchema, 403: ErrorSchema },
        },
      },
      async (request) => {
        const ids = [...new Set((request.body as { ids: number[] }).ids)];
        const succeeded: number[] = [];
        const failed: { id: number; code: string; message: string }[] = [];
        for (const id of ids) {
          try {
            await deletion.trashMedia(id);
            succeeded.push(id);
          } catch (reason) {
            const error = reason as Error & { code?: string };
            failed.push({ id, code: error.code ?? 'INTERNAL_ERROR', message: error.message });
          }
        }
        return { succeeded, failed };
      },
    );

    fastify.delete(
      '/media/:id',
      {
        schema: {
          tags: ['Media'],
          params: MediaParamsSchema,
          response: {
            200: DeletionResultSchema,
            400: ErrorSchema,
            403: ErrorSchema,
            404: ErrorSchema,
            409: ErrorSchema,
            503: ErrorSchema,
          },
        },
      },
      (request) => deletion.trashMedia((request.params as { id: number }).id),
    );
  }

  fastify.post(
    '/media/:id/reveal',
    {
      preHandler: requireLocalAccess,
      schema: {
        tags: ['Media'],
        params: MediaParamsSchema,
        response: { 204: { type: 'null' }, 403: ErrorSchema, 404: ErrorSchema },
      },
    },
    async (request, reply) => {
      const media = await gallery.getMediaForReading((request.params as { id: number }).id);
      revealInWindowsExplorer(media.normalizedPath, explorerLauncher);
      return reply.status(204).send();
    },
  );

  fastify.get(
    '/media/:id/thumbnail',
    {
      schema: {
        tags: ['Media'],
        params: MediaParamsSchema,
        querystring: ThumbnailQuerySchema,
        response: {
          200: { type: 'string', format: 'binary' },
          304: { type: 'null' },
          400: ErrorSchema,
          404: ErrorSchema,
          500: ErrorSchema,
          503: ErrorSchema,
        },
      },
    },
    async (request, reply) => {
      const id = (request.params as { id: number }).id;
      const query = request.query as { width?: number; format?: 'jpeg' | 'webp' | 'png' };
      const meta = await gallery.getMediaMeta(id);
      const result =
        meta.mediaType === 'image'
          ? await thumbnailService.getThumbnail(id, {
              width: query.width,
              format: query.format,
            })
          : await previewService.getPoster(id, query.width);

      reply
        .header('Content-Type', result.contentType)
        .header('ETag', result.etag)
        .header('Last-Modified', result.lastModified)
        .header('Cache-Control', 'public, max-age=0, must-revalidate');

      const ifNoneMatch = request.headers['if-none-match'];
      if (ifNoneMatch && matchesEtag(ifNoneMatch, result.etag)) {
        return await reply.status(304).send();
      }
      const ifModifiedSince = request.headers['if-modified-since'];
      if (!ifNoneMatch && ifModifiedSince) {
        const sinceDate = Date.parse(ifModifiedSince);
        const lastModifiedDate = Date.parse(result.lastModified);
        if (
          !Number.isNaN(sinceDate) &&
          !Number.isNaN(lastModifiedDate) &&
          sinceDate >= lastModifiedDate
        ) {
          return await reply.status(304).send();
        }
      }
      return reply.send(result.buffer);
    },
  );

  fastify.get(
    '/media/:id/original',
    {
      schema: {
        tags: ['Media'],
        params: MediaParamsSchema,
        response: {
          200: { type: 'string', format: 'binary', description: 'Original media data' },
          206: { type: 'string', format: 'binary', description: 'Partial media content' },
          304: { type: 'null', description: 'Not Modified' },
          403: ErrorSchema,
          404: ErrorSchema,
          416: ErrorSchema,
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const file: MediaStreamInfo = await gallery.openMediaForStreaming(
        (request.params as { id: number }).id,
      );
      return streamMediaFile(request, reply, file);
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
