import { and, asc, eq } from 'drizzle-orm';
import type { AlbumVaultDatabase } from '@albumvault/db';
import { album, deletionAudit, image, library, libraryRoot } from '@albumvault/db/schema';
import { ERROR_CODES, type DeletionResult } from '@albumvault/contracts';
import { lstat, realpath, rm, stat } from 'node:fs/promises';
import { isPathUnderRoot, normalizePath } from './path.js';
import { TrashUnavailableError, type TrashService } from './trash.js';
import { calculateFolderAggregate } from './folder-aggregate.js';
import type { CacheInvalidator } from './cache-invalidation.js';

type ResourceType = 'image' | 'album';
type DeletionSubject = ResourceType | 'media';
type AlbumVaultTransaction = Parameters<Parameters<AlbumVaultDatabase['transaction']>[0]>[0];

class DeletionError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'DeletionError';
  }
}

export class DeletionNotFoundError extends DeletionError {
  constructor(resourceType: DeletionSubject, id: number) {
    super(
      `${resourceType === 'album' ? 'Album' : resourceType === 'media' ? 'Media' : 'Image'} ${String(id)} not found`,
      ERROR_CODES.NOT_FOUND,
      404,
    );
    this.name = 'DeletionNotFoundError';
  }
}

export class DeletionPathEscapeError extends DeletionError {
  constructor() {
    super(
      'Source path is outside its configured library roots',
      ERROR_CODES.PATH_OUTSIDE_LIBRARY,
      403,
    );
    this.name = 'DeletionPathEscapeError';
  }
}

export class DeletionSourceMissingError extends DeletionError {
  constructor(resourceType: DeletionSubject, id: number) {
    super(`Source for ${resourceType} ${String(id)} is missing`, ERROR_CODES.SOURCE_MISSING, 404);
    this.name = 'DeletionSourceMissingError';
  }
}

export class DeletionStateConflictError extends DeletionError {
  constructor(resourceType: DeletionSubject, id: number, status: string) {
    super(
      `${resourceType === 'album' ? 'Album' : resourceType === 'media' ? 'Media' : 'Image'} ${String(id)} cannot be deleted while its status is '${status}'`,
      ERROR_CODES.CONFLICT,
      409,
    );
    this.name = 'DeletionStateConflictError';
  }
}

export class FolderNotLeafError extends DeletionError {
  constructor(id: number) {
    super(`Folder ${String(id)} has active child folders`, ERROR_CODES.FOLDER_NOT_LEAF, 409);
    this.name = 'FolderNotLeafError';
  }
}

export class DeletionPermissionDeniedError extends DeletionError {
  constructor() {
    super('Permission denied while accessing the source', ERROR_CODES.PERMISSION_DENIED, 403);
    this.name = 'DeletionPermissionDeniedError';
  }
}

export interface DeletionService {
  trashMedia(id: number): Promise<DeletionResult>;
  trashImage(id: number): Promise<DeletionResult>;
  trashAlbum(id: number): Promise<DeletionResult>;
}

export type DirectDelete = (path: string) => Promise<void>;

interface SourceContext {
  normalizedPath: string;
  sourcePath?: string | null;
  libraryId: number;
  libraryEnabled: number;
  trashCapability: string;
}

interface MediaIdentity extends SourceContext {
  albumId: number;
  mediaType: 'image' | 'video';
  status: string;
}

interface AlbumIdentity extends SourceContext {
  parentId: number | null;
  status: string;
}

function sourceError(error: unknown, resourceType: DeletionSubject, id: number): Error {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return new DeletionSourceMissingError(resourceType, id);
  }
  if (code === 'EACCES' || code === 'EPERM') return new DeletionPermissionDeniedError();
  return error instanceof Error ? error : new Error(String(error));
}

export function createDeletionService(
  db: AlbumVaultDatabase,
  trashService: TrashService,
  cacheInvalidator?: CacheInvalidator,
  directDelete: DirectDelete = (path) => rm(path, { recursive: true, force: false }),
): DeletionService {
  const inFlight = new Map<string, Promise<DeletionResult>>();

  function recalculateFolderChain(
    tx: AlbumVaultTransaction,
    startId: number | null,
    updatedAt: string,
  ): void {
    let currentId = startId;
    while (currentId !== null) {
      const current = tx
        .select({ parentId: album.parentId, status: album.status })
        .from(album)
        .where(eq(album.id, currentId))
        .get();
      if (!current) return;

      const directMedia = tx
        .select({ id: image.id, mediaType: image.mediaType, normalizedPath: image.normalizedPath })
        .from(image)
        .where(and(eq(image.albumId, currentId), eq(image.status, 'active')))
        .orderBy(asc(image.sortKey), asc(image.normalizedPath), asc(image.id))
        .all();
      const children = tx
        .select({
          imageCount: album.imageCount,
          videoCount: album.videoCount,
          mediaCount: album.mediaCount,
          coverMediaId: album.coverImageId,
          coverMediaType: album.coverMediaType,
          normalizedPath: album.normalizedPath,
          id: album.id,
        })
        .from(album)
        .where(and(eq(album.parentId, currentId), eq(album.status, 'active')))
        .orderBy(asc(album.sortKey), asc(album.normalizedPath), asc(album.id))
        .all();
      const aggregate = calculateFolderAggregate(
        current.status === 'active',
        directMedia,
        children,
      );
      const { coverMediaId, ...counts } = aggregate;

      tx.update(album)
        .set({
          ...counts,
          coverImageId: coverMediaId,
          updatedAt,
        })
        .where(eq(album.id, currentId))
        .run();
      currentId = current.parentId;
    }
  }

  function recordAudit(
    resourceType: ResourceType,
    resourceId: number,
    originalPath: string | null,
    status: 'success' | 'failed',
    errorMessage: string | null,
    createdAt = new Date().toISOString(),
  ): void {
    db.insert(deletionAudit)
      .values({ resourceType, resourceId, originalPath, status, errorMessage, createdAt })
      .run();
  }

  function recordFailure(
    resourceType: ResourceType,
    resourceId: number,
    originalPath: string | null,
    error: unknown,
  ): void {
    try {
      const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      recordAudit(resourceType, resourceId, originalPath, 'failed', message);
    } catch {
      // Preserve the deletion error if the audit database is also unavailable.
    }
  }

  function runSingleFlight(key: string, operation: () => Promise<DeletionResult>) {
    const existing = inFlight.get(key);
    if (existing) return existing;
    const pending = operation().finally(() => inFlight.delete(key));
    inFlight.set(key, pending);
    return pending;
  }

  async function resolveSource(
    context: SourceContext,
    resourceType: DeletionSubject,
    resourceId: number,
    expectedType: 'file' | 'directory',
  ): Promise<string> {
    if (context.libraryEnabled !== 1) {
      throw new DeletionStateConflictError(resourceType, resourceId, 'library-disabled');
    }
    if (context.trashCapability !== 'available' && context.trashCapability !== 'direct') {
      throw new TrashUnavailableError();
    }

    const roots = db
      .select({ path: libraryRoot.normalizedPath })
      .from(libraryRoot)
      .where(eq(libraryRoot.libraryId, context.libraryId))
      .all();
    if (roots.length === 0) throw new DeletionPathEscapeError();

    let sourcePath: string;
    try {
      const storedSourcePath = context.sourcePath ?? context.normalizedPath;
      const sourceLstat = await lstat(storedSourcePath);
      if (sourceLstat.isSymbolicLink()) throw new DeletionPathEscapeError();
      sourcePath = await realpath(storedSourcePath);
    } catch (error: unknown) {
      if (error instanceof DeletionPathEscapeError) throw error;
      throw sourceError(error, resourceType, resourceId);
    }

    const realRoots = await Promise.all(
      roots.map(async ({ path }) => {
        try {
          return await realpath(path);
        } catch {
          return null;
        }
      }),
    );
    const sourceNormalized = normalizePath(sourcePath);
    const withinRoot = realRoots.some(
      (root) =>
        root !== null &&
        sourceNormalized !== normalizePath(root) &&
        isPathUnderRoot(sourceNormalized, root),
    );
    if (!withinRoot) throw new DeletionPathEscapeError();

    try {
      const sourceStat = await stat(sourcePath);
      const typeMatches = expectedType === 'file' ? sourceStat.isFile() : sourceStat.isDirectory();
      if (!typeMatches) throw new DeletionSourceMissingError(resourceType, resourceId);
    } catch (error: unknown) {
      if (error instanceof DeletionSourceMissingError) throw error;
      throw sourceError(error, resourceType, resourceId);
    }

    return sourcePath;
  }

  function getMediaRow(id: number, queryDb: AlbumVaultDatabase | AlbumVaultTransaction = db) {
    return queryDb
      .select({
        id: image.id,
        albumId: image.albumId,
        mediaType: image.mediaType,
        status: image.status,
        normalizedPath: image.normalizedPath,
        sourcePath: image.sourcePath,
        updatedAt: image.updatedAt,
        libraryId: album.libraryId,
        libraryEnabled: library.enabled,
        trashCapability: library.trashCapability,
      })
      .from(image)
      .innerJoin(album, eq(image.albumId, album.id))
      .innerJoin(library, eq(album.libraryId, library.id))
      .where(eq(image.id, id))
      .get();
  }

  function assertMediaIdentity(
    current: MediaIdentity | undefined,
    baseline: MediaIdentity,
    subject: 'image' | 'media',
    id: number,
  ): void {
    if (!current) throw new DeletionNotFoundError(subject, id);
    const identityChanged =
      current.status !== 'active' ||
      current.mediaType !== baseline.mediaType ||
      current.albumId !== baseline.albumId ||
      current.normalizedPath !== baseline.normalizedPath ||
      current.sourcePath !== baseline.sourcePath ||
      current.libraryId !== baseline.libraryId ||
      current.libraryEnabled !== baseline.libraryEnabled ||
      current.trashCapability !== baseline.trashCapability;
    if (identityChanged) {
      throw new DeletionStateConflictError(subject, id, 'source-changed');
    }
  }

  function getAlbumRow(id: number, queryDb: AlbumVaultDatabase | AlbumVaultTransaction = db) {
    return queryDb
      .select({
        id: album.id,
        status: album.status,
        normalizedPath: album.normalizedPath,
        updatedAt: album.updatedAt,
        parentId: album.parentId,
        libraryId: album.libraryId,
        libraryEnabled: library.enabled,
        trashCapability: library.trashCapability,
      })
      .from(album)
      .innerJoin(library, eq(album.libraryId, library.id))
      .where(eq(album.id, id))
      .get();
  }

  function assertAlbumIdentity(
    current: AlbumIdentity | undefined,
    baseline: AlbumIdentity,
    id: number,
  ): void {
    if (!current) throw new DeletionNotFoundError('album', id);
    const identityChanged =
      current.status !== 'active' ||
      current.normalizedPath !== baseline.normalizedPath ||
      current.parentId !== baseline.parentId ||
      current.libraryId !== baseline.libraryId ||
      current.libraryEnabled !== baseline.libraryEnabled ||
      current.trashCapability !== baseline.trashCapability;
    if (identityChanged) {
      throw new DeletionStateConflictError('album', id, 'source-changed');
    }
  }

  function assertLeaf(queryDb: AlbumVaultDatabase | AlbumVaultTransaction, id: number): void {
    const activeChild = queryDb
      .select({ id: album.id })
      .from(album)
      .where(and(eq(album.parentId, id), eq(album.status, 'active')))
      .get();
    if (activeChild) throw new FolderNotLeafError(id);
  }

  function trashMediaRecord(
    id: number,
    expectedMediaType?: 'image' | 'video',
  ): Promise<DeletionResult> {
    return runSingleFlight(`media:${String(id)}`, async () => {
      const row = getMediaRow(id);
      const subject = expectedMediaType === 'image' ? 'image' : 'media';
      if (!row || (expectedMediaType !== undefined && row.mediaType !== expectedMediaType)) {
        const error = new DeletionNotFoundError(subject, id);
        recordFailure('image', id, row?.normalizedPath ?? null, error);
        throw error;
      }
      if (row.status === 'trashed') {
        recordAudit('image', id, row.normalizedPath, 'success', null);
        return {
          resourceId: id,
          status: 'trashed',
          alreadyTrashed: true,
          trashedAt: row.updatedAt,
        };
      }
      if (row.status !== 'active') {
        const error = new DeletionStateConflictError(subject, id, row.status);
        recordFailure('image', id, row.normalizedPath, error);
        throw error;
      }

      let sourcePath: string;
      try {
        sourcePath = await resolveSource(row, subject, id, 'file');
      } catch (error: unknown) {
        recordFailure('image', id, row.normalizedPath, error);
        throw error;
      }

      try {
        db.transaction((tx) => {
          assertMediaIdentity(getMediaRow(id, tx), row, subject, id);
        });
      } catch (error: unknown) {
        recordFailure('image', id, row.normalizedPath, error);
        throw error;
      }

      const result = await moveAndUpdate(
        'image',
        id,
        row.normalizedPath,
        sourcePath,
        row.trashCapability,
        (trashedAt) => {
          db.transaction((tx) => {
            assertMediaIdentity(getMediaRow(id, tx), row, subject, id);

            tx.update(image)
              .set({ status: 'trashed', updatedAt: trashedAt })
              .where(eq(image.id, id))
              .run();
            recalculateFolderChain(tx, row.albumId, trashedAt);
            tx.insert(deletionAudit)
              .values({
                resourceType: 'image',
                resourceId: id,
                originalPath: row.normalizedPath,
                status: 'success',
                errorMessage: null,
                createdAt: trashedAt,
              })
              .run();
          });
        },
      );
      cacheInvalidator?.invalidateLibrary(row.libraryId);
      await cacheInvalidator?.invalidateMedia([id]);
      return result;
    });
  }

  async function moveAndUpdate(
    resourceType: ResourceType,
    resourceId: number,
    originalPath: string,
    sourcePath: string,
    trashCapability: string,
    update: (trashedAt: string) => void,
  ): Promise<DeletionResult> {
    try {
      if (trashCapability === 'direct') await directDelete(sourcePath);
      else await trashService.moveToTrash(sourcePath);
    } catch (error: unknown) {
      const mapped =
        trashCapability === 'direct'
          ? sourceError(error, resourceType, resourceId)
          : error;
      recordFailure(resourceType, resourceId, originalPath, mapped);
      throw mapped;
    }

    const trashedAt = new Date().toISOString();
    try {
      update(trashedAt);
    } catch (error: unknown) {
      recordFailure(resourceType, resourceId, originalPath, error);
      throw error;
    }
    return { resourceId, status: 'trashed', alreadyTrashed: false, trashedAt };
  }

  return {
    trashMedia(id) {
      return trashMediaRecord(id);
    },

    trashImage(id) {
      return trashMediaRecord(id, 'image');
    },

    trashAlbum(id) {
      return runSingleFlight(`album:${String(id)}`, async () => {
        const row = getAlbumRow(id);
        if (!row) {
          const error = new DeletionNotFoundError('album', id);
          recordFailure('album', id, null, error);
          throw error;
        }
        if (row.status === 'trashed') {
          recordAudit('album', id, row.normalizedPath, 'success', null);
          return {
            resourceId: id,
            status: 'trashed',
            alreadyTrashed: true,
            trashedAt: row.updatedAt,
          };
        }
        if (row.status !== 'active') {
          const error = new DeletionStateConflictError('album', id, row.status);
          recordFailure('album', id, row.normalizedPath, error);
          throw error;
        }

        try {
          assertLeaf(db, id);
        } catch (error: unknown) {
          recordFailure('album', id, row.normalizedPath, error);
          throw error;
        }

        let sourcePath: string;
        try {
          sourcePath = await resolveSource(row, 'album', id, 'directory');
        } catch (error: unknown) {
          recordFailure('album', id, row.normalizedPath, error);
          throw error;
        }

        try {
          db.transaction((tx) => {
            assertAlbumIdentity(getAlbumRow(id, tx), row, id);
            assertLeaf(tx, id);
          });
        } catch (error: unknown) {
          recordFailure('album', id, row.normalizedPath, error);
          throw error;
        }

        const mediaIds = db
          .select({ id: image.id })
          .from(image)
          .where(and(eq(image.albumId, id), eq(image.status, 'active')))
          .all()
          .map(({ id: mediaId }) => mediaId);
        const result = await moveAndUpdate(
          'album',
          id,
          row.normalizedPath,
          sourcePath,
          row.trashCapability,
          (trashedAt) => {
            db.transaction((tx) => {
              assertAlbumIdentity(getAlbumRow(id, tx), row, id);
              assertLeaf(tx, id);

              tx.update(image)
                .set({ status: 'trashed', updatedAt: trashedAt })
                .where(eq(image.albumId, id))
                .run();
              tx.update(album)
                .set({
                  status: 'trashed',
                  directImageCount: 0,
                  directVideoCount: 0,
                  directMediaCount: 0,
                  imageCount: 0,
                  videoCount: 0,
                  mediaCount: 0,
                  childFolderCount: 0,
                  coverImageId: null,
                  coverMediaType: null,
                  updatedAt: trashedAt,
                })
                .where(eq(album.id, id))
                .run();
              recalculateFolderChain(tx, row.parentId, trashedAt);
              tx.insert(deletionAudit)
                .values({
                  resourceType: 'album',
                  resourceId: id,
                  originalPath: row.normalizedPath,
                  status: 'success',
                  errorMessage: null,
                  createdAt: trashedAt,
                })
                .run();
            });
          },
        );
        cacheInvalidator?.invalidateLibrary(row.libraryId);
        await cacheInvalidator?.invalidateMedia(mediaIds);
        return result;
      });
    },
  };
}
