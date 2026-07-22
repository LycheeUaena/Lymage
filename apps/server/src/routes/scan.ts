import type { FastifyInstance } from 'fastify';
import {
  CreateScanJobSchema,
  ErrorSchema,
  ScanErrorListSchema,
  ScanJobListSchema,
  ScanJobSchema,
  type CreateScanJob,
} from '@albumvault/contracts';
import type { ScanService } from '../scan.js';
import { requireLocalAccess } from '../local-access.js';

const ScanJobIdParamsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: {
    id: { type: 'integer', minimum: 1 },
  },
} as const;

export function registerScanRoutes(fastify: FastifyInstance, scanService: ScanService): void {
  fastify.post(
    '/scan-jobs',
    {
      preHandler: requireLocalAccess,
      schema: {
        tags: ['ScanJobs'],
        body: CreateScanJobSchema,
        response: {
          202: ScanJobSchema,
          403: ErrorSchema,
          404: ErrorSchema,
          409: ErrorSchema,
        },
      },
    },
    async (request, reply) => {
      const { libraryId } = request.body as CreateScanJob;
      const job = await scanService.createScanJob(libraryId);
      return reply.status(202).send(job);
    },
  );

  fastify.get(
    '/scan-jobs',
    {
      preHandler: requireLocalAccess,
      schema: {
        tags: ['ScanJobs'],
        response: { 200: ScanJobListSchema, 403: ErrorSchema },
      },
    },
    async () => scanService.listScanJobs(),
  );

  fastify.get(
    '/scan-jobs/:id',
    {
      preHandler: requireLocalAccess,
      schema: {
        tags: ['ScanJobs'],
        params: ScanJobIdParamsSchema,
        response: { 200: ScanJobSchema, 403: ErrorSchema, 404: ErrorSchema },
      },
    },
    async (request) => {
      const { id } = request.params as { id: number };
      return scanService.getScanJob(id);
    },
  );

  fastify.get(
    '/scan-jobs/:id/errors',
    {
      preHandler: requireLocalAccess,
      schema: {
        tags: ['ScanJobs'],
        params: ScanJobIdParamsSchema,
        response: { 200: ScanErrorListSchema, 403: ErrorSchema, 404: ErrorSchema },
      },
    },
    async (request) => {
      const { id } = request.params as { id: number };
      return { items: await scanService.listScanErrors(id) };
    },
  );
}
