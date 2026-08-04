import type { FastifyInstance } from 'fastify';
import {
  AlbumImagesResponseSchema,
  ErrorSchema,
  FolderDetailSchema,
  FolderFavoriteStatusSchema,
  FolderPageQuerySchema,
  FolderPageSchema,
  FolderParamsSchema,
  FolderSearchQuerySchema,
  FolderSearchResponseSchema,
  FolderSiblingListSchema,
  LibraryRootListSchema,
  MediaFavoriteBodySchema,
  MediaPageSchema,
  type FolderPageQuery,
  type FolderSearchQuery,
} from '@albumvault/contracts';
import type { FolderService } from '../folder.js';

const LibraryIdParamsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: { id: { type: 'integer', minimum: 1 } },
} as const;

export function registerFolderRoutes(fastify: FastifyInstance, folders: FolderService): void {
  fastify.get(
    '/folders/search',
    {
      schema: {
        tags: ['Folders'],
        querystring: FolderSearchQuerySchema,
        response: { 200: FolderSearchResponseSchema, 400: ErrorSchema },
      },
    },
    (request) => {
      const query = request.query as FolderSearchQuery;
      return folders.searchFolders(query.query, query.limit ?? 10);
    },
  );

  fastify.get(
    '/libraries/:id/top-folders',
    {
      schema: {
        tags: ['Folders'],
        params: LibraryIdParamsSchema,
        querystring: FolderPageQuerySchema,
        response: { 200: FolderPageSchema, 400: ErrorSchema, 404: ErrorSchema },
      },
    },
    (request) => {
      const { id } = request.params as { id: number };
      const query = request.query as FolderPageQuery;
      return folders.listTopFolders(id, {
        cursor: query.cursor,
        limit: query.limit ?? 100,
      });
    },
  );

  fastify.get(
    '/libraries/:id/roots',
    {
      schema: {
        tags: ['Folders'],
        params: LibraryIdParamsSchema,
        response: { 200: LibraryRootListSchema, 404: ErrorSchema },
      },
    },
    (request) => {
      const { id } = request.params as { id: number };
      return { items: folders.listRoots(id) };
    },
  );

  fastify.get(
    '/library-roots/:id/folders',
    {
      schema: {
        tags: ['Folders'],
        params: FolderParamsSchema,
        querystring: FolderPageQuerySchema,
        response: { 200: FolderPageSchema, 400: ErrorSchema, 404: ErrorSchema },
      },
    },
    (request) => {
      const { id } = request.params as { id: number };
      const query = request.query as FolderPageQuery;
      return folders.listRootFolders(id, {
        cursor: query.cursor,
        limit: query.limit ?? 100,
      });
    },
  );

  fastify.get(
    '/folders/:id',
    {
      schema: {
        tags: ['Folders'],
        params: FolderParamsSchema,
        response: { 200: FolderDetailSchema, 404: ErrorSchema },
      },
    },
    (request) => folders.getFolder((request.params as { id: number }).id),
  );

  fastify.get(
    '/folders/:id/favorite',
    {
      schema: {
        tags: ['Folders'],
        params: FolderParamsSchema,
        response: { 200: FolderFavoriteStatusSchema, 404: ErrorSchema },
      },
    },
    (request) => folders.getFavoriteStatus((request.params as { id: number }).id),
  );

  for (const method of ['PATCH', 'POST'] as const) {
    fastify.route({
      method,
      url: '/folders/:id/favorite',
      schema: {
        tags: ['Folders'],
        params: FolderParamsSchema,
        body: MediaFavoriteBodySchema,
        response: {
          200: FolderFavoriteStatusSchema,
          400: ErrorSchema,
          404: ErrorSchema,
        },
      },
      handler: (request) =>
        folders.setFavorite(
          (request.params as { id: number }).id,
          (request.body as { isFavorite: boolean }).isFavorite,
        ),
    });
  }

  fastify.get(
    '/folders/:id/siblings',
    {
      schema: {
        tags: ['Folders'],
        params: FolderParamsSchema,
        response: { 200: FolderSiblingListSchema, 404: ErrorSchema },
      },
    },
    (request) => folders.listSiblings((request.params as { id: number }).id),
  );

  fastify.get(
    '/folders/:id/children',
    {
      schema: {
        tags: ['Folders'],
        params: FolderParamsSchema,
        querystring: FolderPageQuerySchema,
        response: { 200: FolderPageSchema, 400: ErrorSchema, 404: ErrorSchema },
      },
    },
    (request) => {
      const query = request.query as FolderPageQuery;
      return folders.listChildren((request.params as { id: number }).id, {
        cursor: query.cursor,
        limit: query.limit ?? 100,
      });
    },
  );

  fastify.get(
    '/folders/:id/media',
    {
      schema: {
        tags: ['Folders'],
        params: FolderParamsSchema,
        querystring: FolderPageQuerySchema,
        response: { 200: MediaPageSchema, 400: ErrorSchema, 404: ErrorSchema },
      },
    },
    (request) => {
      const query = request.query as FolderPageQuery;
      return folders.listDirectMedia((request.params as { id: number }).id, {
        cursor: query.cursor,
        limit: query.limit ?? 50,
      });
    },
  );

  fastify.get(
    '/folders/:id/images',
    {
      schema: {
        tags: ['Folders'],
        params: FolderParamsSchema,
        querystring: FolderPageQuerySchema,
        response: { 200: AlbumImagesResponseSchema, 400: ErrorSchema, 404: ErrorSchema },
      },
    },
    (request) => {
      const query = request.query as FolderPageQuery;
      return folders.listDirectImages((request.params as { id: number }).id, {
        cursor: query.cursor,
        limit: query.limit ?? 50,
      });
    },
  );
}
