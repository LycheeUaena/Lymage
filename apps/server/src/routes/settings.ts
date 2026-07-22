import type { FastifyInstance } from 'fastify';
import {
  AppSettingsPatchSchema,
  AppSettingsSchema,
  ErrorSchema,
  SmartCoverProgressSchema,
  type AppSettingsPatch,
} from '@albumvault/contracts';
import { requireLocalAccess } from '../local-access.js';
import type { SettingsService } from '../settings.js';
import type { SmartCoverService } from '../smart-cover.js';

export function registerSettingsRoutes(
  fastify: FastifyInstance,
  settings: SettingsService,
  smartCovers: SmartCoverService,
): void {
  fastify.get(
    '/settings',
    {
      schema: { tags: ['Settings'], response: { 200: AppSettingsSchema } },
    },
    () => settings.get(),
  );

  fastify.get(
    '/settings/smart-cover-progress',
    {
      schema: { tags: ['Settings'], response: { 200: SmartCoverProgressSchema } },
    },
    () => smartCovers.getProgress(),
  );

  fastify.patch(
    '/settings',
    {
      preHandler: requireLocalAccess,
      schema: {
        tags: ['Settings'],
        body: AppSettingsPatchSchema,
        response: { 200: AppSettingsSchema, 400: ErrorSchema, 403: ErrorSchema },
      },
    },
    (request) => settings.update(request.body as AppSettingsPatch),
  );
}
