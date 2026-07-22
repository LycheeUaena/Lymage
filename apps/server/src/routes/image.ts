import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  DeletionResultSchema,
  ErrorSchema,
  ImageParamsSchema,
  ImageSchema,
} from '@albumvault/contracts';
import type { DeletionService } from '../deletion.js';
import type { GalleryService, ImageStreamInfo } from '../gallery.js';
import { streamMediaFile } from '../media-stream.js';

export function registerImageRoutes(
  fastify: FastifyInstance,
  gallery: GalleryService,
  deletion: DeletionService,
): void {
  fastify.get(
    '/images/:id',
    {
      schema: {
        tags: ['Images'],
        params: ImageParamsSchema,
        response: { 200: ImageSchema, 404: ErrorSchema },
      },
    },
    (request) => gallery.getImageMeta((request.params as { id: number }).id),
  );

  fastify.delete(
    '/images/:id',
    {
      schema: {
        tags: ['Images'],
        params: ImageParamsSchema,
        response: {
          200: DeletionResultSchema,
          403: ErrorSchema,
          404: ErrorSchema,
          409: ErrorSchema,
          503: ErrorSchema,
        },
      },
    },
    (request) => deletion.trashImage((request.params as { id: number }).id),
  );

  fastify.get(
    '/images/:id/original',
    {
      schema: {
        tags: ['Images'],
        params: ImageParamsSchema,
        response: {
          200: { type: 'string', format: 'binary', description: 'Original image data' },
          206: { type: 'string', format: 'binary', description: 'Partial content (Range request)' },
          304: { type: 'null', description: 'Not Modified' },
          403: ErrorSchema,
          404: ErrorSchema,
          416: ErrorSchema,
        },
      },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const file: ImageStreamInfo = await gallery.openImageForStreaming(
        (request.params as { id: number }).id,
      );
      return streamMediaFile(request, reply, file);
    },
  );
}
