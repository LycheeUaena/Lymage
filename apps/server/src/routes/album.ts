import type { FastifyInstance } from 'fastify';
import {
  ErrorSchema,
  AlbumListQuerySchema,
  AlbumListResponseSchema,
  AlbumDetailParamsSchema,
  AlbumDetailSchema,
  AlbumImagesParamsSchema,
  AlbumImagesQuerySchema,
  AlbumImagesResponseSchema,
  DeletionResultSchema,
  type AlbumListQuery,
  type AlbumImagesQuery,
} from '@albumvault/contracts';
import type { GalleryService } from '../gallery.js';
import type { DeletionService } from '../deletion.js';

export function registerAlbumRoutes(
  fastify: FastifyInstance,
  gallery: GalleryService,
  deletion: DeletionService,
): void {
  // GET /api/v1/albums — cursor-based paginated list
  fastify.get(
    '/albums',
    {
      schema: {
        tags: ['Albums'],
        querystring: AlbumListQuerySchema,
        response: {
          200: AlbumListResponseSchema,
          400: ErrorSchema,
        },
      },
    },
    async (request) => {
      const query = request.query as AlbumListQuery;
      return gallery.listAlbums({
        cursor: query.cursor,
        limit: query.limit ?? 50,
        search: query.search,
        sort: query.sort ?? 'updatedAt',
        order: query.order ?? 'desc',
      });
    },
  );

  fastify.delete(
    '/albums/:id',
    {
      schema: {
        tags: ['Albums'],
        params: AlbumDetailParamsSchema,
        response: {
          200: DeletionResultSchema,
          403: ErrorSchema,
          404: ErrorSchema,
          409: ErrorSchema,
          503: ErrorSchema,
        },
      },
    },
    async (request) => {
      const { id } = request.params as { id: number };
      return deletion.trashAlbum(id);
    },
  );

  // GET /api/v1/albums/:id — album detail
  fastify.get(
    '/albums/:id',
    {
      schema: {
        tags: ['Albums'],
        params: AlbumDetailParamsSchema,
        response: {
          200: AlbumDetailSchema,
          404: ErrorSchema,
        },
      },
    },
    async (request) => {
      const { id } = request.params as { id: number };
      return gallery.getAlbum(id);
    },
  );

  // GET /api/v1/albums/:id/images — paginated images in an album
  fastify.get(
    '/albums/:id/images',
    {
      schema: {
        tags: ['Albums'],
        params: AlbumImagesParamsSchema,
        querystring: AlbumImagesQuerySchema,
        response: {
          200: AlbumImagesResponseSchema,
          404: ErrorSchema,
        },
      },
    },
    async (request) => {
      const { id } = request.params as { id: number };
      const query = request.query as AlbumImagesQuery;
      return gallery.getAlbumImages(id, {
        cursor: query.cursor,
        limit: query.limit ?? 50,
      });
    },
  );
}
