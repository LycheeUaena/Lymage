import Fastify, { type FastifyError } from 'fastify';
import swagger from '@fastify/swagger';
import { loadConfig, VERSION, type AppConfig } from '@albumvault/config';
import { ERROR_CODES, type ErrorCode } from '@albumvault/contracts';
import type { DbConnection } from '@albumvault/db';
import { createLibraryService, type LibraryServiceOptions } from './library.js';
import { createTrashService } from './trash.js';
import { createThumbnailService, createDbStore } from './thumbnail.js';
import { createGalleryService } from './gallery.js';
import { createDeletionService } from './deletion.js';
import { registerLibraryRoutes } from './routes.js';
import { createScanService, recoverInterruptedScanJobs } from './scan.js';
import { registerScanRoutes } from './routes/scan.js';
import { registerThumbnailRoutes } from './routes/thumbnail.js';
import { registerAlbumRoutes } from './routes/album.js';
import { registerImageRoutes } from './routes/image.js';
import { registerMediaRoutes } from './routes/media.js';
import { createFolderService } from './folder.js';
import { createBrowseCache } from './browse-cache.js';
import { createCacheInvalidator } from './cache-invalidation.js';
import { registerFolderRoutes } from './routes/folder.js';
import { createDirectoryBrowser, type DirectoryBrowser } from './directory-browser.js';
import { registerSystemRoutes } from './routes/system.js';
import {
  createMediaPreviewService,
  createMediaPreviewStore,
  type MediaToolRunner,
} from './media-preview.js';
import { join } from 'node:path';
import { tryServeWebApp } from './web-static.js';
import { createSmartCoverService, type FaceDetector } from './smart-cover.js';
import { createSettingsService } from './settings.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerSmartCoverRoutes } from './routes/smart-cover.js';
import { createAuthService } from './auth.js';
import { registerAuthRoutes, requireLanAuthentication } from './routes/auth.js';

import { createUpdateService, loadRuntimeUpdateConfig, type UpdateService } from './update.js';
import { registerUpdateRoutes } from './routes/update.js';
export interface ServerDependencies {
  trashService?: ReturnType<typeof createTrashService>;
  libraryServiceOptions?: LibraryServiceOptions;
  directoryBrowser?: DirectoryBrowser;
  mediaToolRunner?: MediaToolRunner;
  faceDetector?: FaceDetector;
  updateService?: UpdateService;
  onUpdateApply?: (update: { archivePath: string; version: string }) => void;
}

export interface ServerOptions {
  webRoot?: string;
  mediaToolsRoot?: string;
}

export function buildServer(
  config: AppConfig = loadConfig(),
  connection?: DbConnection,
  dependencies: ServerDependencies = {},
  options: ServerOptions = {},
) {
  const server = Fastify({
    logger: {
      level: config.logLevel,
    },
  });

  server.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Lymage API',
        version: VERSION,
        description: 'Local album indexing, image streaming, thumbnail, and recycle-bin API.',
      },
    },
  });

  server.register(
    function apiRoutes(instance) {
      instance.get('/health', async (request, _reply) => {
        return {
          status: 'ok',
          version: VERSION,
          requestId: request.id,
        };
      });

      // Register library routes if database connection is available
      if (connection) {
        const authService = createAuthService(connection.db);
        registerAuthRoutes(instance, authService);
        instance.addHook('preHandler', requireLanAuthentication(authService));
        registerSystemRoutes(instance, dependencies.directoryBrowser ?? createDirectoryBrowser());

        recoverInterruptedScanJobs(connection.db);
        const trashService = dependencies.trashService ?? createTrashService();
        const browseCache = createBrowseCache(connection.db);
        const cacheInvalidator = createCacheInvalidator(connection.db, browseCache);
        const libraryService = createLibraryService(connection.db, trashService, {
          ...dependencies.libraryServiceOptions,
          cacheInvalidator,
        });
        const folderService = createFolderService(connection.db, browseCache);
        registerLibraryRoutes(instance, libraryService, folderService);

        const smartCoverService = createSmartCoverService(connection.db, dependencies.faceDetector);
        const settingsService = createSettingsService(connection.db, (enabled) => {
          if (enabled) smartCoverService.refreshAll();
          else smartCoverService.cancel();
        });
        registerSettingsRoutes(instance, settingsService, smartCoverService);
        const runtimeUpdateConfig = loadRuntimeUpdateConfig();
        const updateService = dependencies.updateService ?? createUpdateService({
          dataDir: config.dataDir,
          feedUrl: runtimeUpdateConfig.feedUrl,
          publicKey: runtimeUpdateConfig.publicKey,
          onApply: dependencies.onUpdateApply,
        });
        registerUpdateRoutes(instance, updateService);
        void updateService.check();

        // Register scan routes
        const scanService = createScanService(connection.db, {
          concurrencyPerDisk: config.scanConcurrencyPerDisk,
          logger: instance.log,
          cacheInvalidator,
          onCompleted: (libraryId) => smartCoverService.refreshLibrary(libraryId),
        });
        registerScanRoutes(instance, scanService);

        const galleryService = createGalleryService(connection.db);
        const deletionService = createDeletionService(
          connection.db,
          trashService,
          cacheInvalidator,
        );

        // Register thumbnail service and routes
        const thumbnailService = createThumbnailService(
          createDbStore(connection.db),
          config.dataDir,
          undefined,
          undefined,
          async (imageId) => {
            const source = await galleryService.getImageForReading(imageId);
            return {
              normalizedPath: source.normalizedPath,
              size: source.size,
              mtimeMs: source.mtimeMs,
            };
          },
        );
        registerThumbnailRoutes(instance, thumbnailService);
        const mediaToolsRoot = options.mediaToolsRoot ?? process.env.LYMAGE_MEDIA_TOOLS_ROOT;
        const previewService = createMediaPreviewService(
          createMediaPreviewStore(connection.db),
          config.dataDir,
          async (id) => {
            const source = await galleryService.getMediaForReading(id);
            return {
              normalizedPath: source.normalizedPath,
              size: source.size,
              mtimeMs: source.mtimeMs,
            };
          },
          dependencies.mediaToolRunner,
          {
            ffmpegPath: mediaToolsRoot ? join(mediaToolsRoot, 'ffmpeg.exe') : undefined,
            ffprobePath: mediaToolsRoot ? join(mediaToolsRoot, 'ffprobe.exe') : undefined,
          },
        );

        // Register gallery (album + image read) service and routes
        registerAlbumRoutes(instance, galleryService, deletionService);
        registerImageRoutes(instance, galleryService, deletionService);
        registerMediaRoutes(
          instance,
          galleryService,
          thumbnailService,
          previewService,
          deletionService,
        );
        registerFolderRoutes(instance, folderService);
        registerSmartCoverRoutes(instance, smartCoverService, folderService, thumbnailService);
        smartCoverService.refreshAll();
      } else {
        registerSystemRoutes(instance, dependencies.directoryBrowser ?? createDirectoryBrowser());
      }
    },
    { prefix: '/api/v1' },
  );

  server.setNotFoundHandler(async (request, reply) => {
    if (options.webRoot && (await tryServeWebApp(request, reply, options.webRoot))) {
      return reply;
    }
    reply.status(404).send({
      code: ERROR_CODES.NOT_FOUND,
      message: 'Route not found',
      requestId: request.id,
    });
  });

  server.setErrorHandler((error: FastifyError | Error, request, reply) => {
    const reportedStatus = 'statusCode' in error ? error.statusCode : undefined;
    const statusCode =
      reportedStatus && reportedStatus >= 400 && reportedStatus < 600 ? reportedStatus : 500;
    const isValidationError = 'validation' in error && Array.isArray(error.validation);
    const reportedCode = 'code' in error ? error.code : undefined;
    const stableCode = Object.values(ERROR_CODES).find((value) => value === reportedCode);

    let code: ErrorCode = stableCode ?? ERROR_CODES.INTERNAL_ERROR;
    if (!stableCode && isValidationError) {
      code = ERROR_CODES.VALIDATION_ERROR;
    } else if (!stableCode && statusCode === 404) {
      code = ERROR_CODES.NOT_FOUND;
    } else if (!stableCode && statusCode === 409) {
      code = ERROR_CODES.CONFLICT;
    }

    request.log.error({ err: error }, 'Request error');

    reply.status(statusCode).send({
      code,
      message: statusCode >= 500 ? 'An internal server error occurred' : error.message,
      requestId: request.id,
      details: isValidationError ? error.validation : undefined,
    });
  });

  return server;
}
