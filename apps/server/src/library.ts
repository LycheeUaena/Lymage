import {
  ERROR_CODES,
  type ErrorCode,
  type Library,
  type LibraryInput,
  type LibraryPatch,
} from '@albumvault/contracts';
import { desc } from 'drizzle-orm';
import { eq, ne, type AlbumVaultDatabase } from '@albumvault/db';
import { album, library, libraryRoot } from '@albumvault/db/schema';
import { isPathUnderRoot, normalizePath, validateRootPath, type PathFs } from './path.js';
import {
  isCloudDrivePath,
  probeTrashCapability,
  type TrashProbeFs,
  type TrashService,
} from './trash.js';
import { trashCapabilityDto } from './trash-capability.js';
import type { CacheInvalidator } from './cache-invalidation.js';

export interface LibraryService {
  create(input: LibraryInput): Promise<Library>;
  list(): Promise<Library[]>;
  getById(id: number): Promise<Library>;
  update(id: number, input: LibraryPatch): Promise<Library>;
  delete(id: number): Promise<void>;
}

export interface LibraryServiceOptions {
  pathFs?: PathFs;
  trashProbeFs?: TrashProbeFs;
  cacheInvalidator?: CacheInvalidator;
}

class LibraryServiceError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly statusCode: number,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'LibraryServiceError';
  }
}

export class LibraryNotFoundError extends LibraryServiceError {
  constructor(id: number) {
    super(`Library ${String(id)} not found`, ERROR_CODES.NOT_FOUND, 404);
    this.name = 'LibraryNotFoundError';
  }
}

export class LibraryRootConflictError extends LibraryServiceError {
  constructor(root: string, conflictingRoot: string) {
    super(
      `Library root "${root}" overlaps configured root "${conflictingRoot}"`,
      ERROR_CODES.CONFLICT,
      409,
      { root, conflictingRoot },
    );
    this.name = 'LibraryRootConflictError';
  }
}

export class InvalidLibraryPathError extends LibraryServiceError {
  constructor(root: string, reason: string, code: ErrorCode = ERROR_CODES.VALIDATION_ERROR) {
    super(reason, code, code === ERROR_CODES.DIRECTORY_NOT_ACCESSIBLE ? 403 : 400, { root });
    this.name = 'InvalidLibraryPathError';
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === 'string');
}

function parseExcludePatterns(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return isStringArray(parsed) ? parsed : [value];
  } catch {
    return [value];
  }
}

function toLibrary(row: typeof library.$inferSelect, roots: string[]): Library {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    roots,
    recursive: Boolean(row.recursive),
    scanVideos: Boolean(row.scanVideos),
    excludePatterns: parseExcludePatterns(row.excludePatterns),
    enabled: Boolean(row.enabled),
    trashCapability: row.trashCapability,
    trashUnavailableReason: trashCapabilityDto(row.trashCapability).trashUnavailableReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function rootsFor(db: AlbumVaultDatabase, libraryId: number): string[] {
  return db
    .select({ path: libraryRoot.normalizedPath })
    .from(libraryRoot)
    .where(eq(libraryRoot.libraryId, libraryId))
    .all()
    .map((row) => row.path);
}

function rootsOverlap(first: string, second: string): boolean {
  return isPathUnderRoot(first, second) || isPathUnderRoot(second, first);
}

export function createLibraryService(
  db: AlbumVaultDatabase,
  trashService: TrashService,
  options: LibraryServiceOptions = {},
): LibraryService {
  async function prepareRoots(rawRoots: string[], excludeLibraryId?: number) {
    const inputRoots = rawRoots.map(normalizePath);
    if (inputRoots.length === 0) {
      throw new InvalidLibraryPathError('', 'At least one library root is required');
    }

    const normalizedRoots: string[] = [];
    for (const root of inputRoots) {
      const validation = await validateRootPath(root, options.pathFs);
      if (!validation.valid || !validation.normalizedPath) {
        throw new InvalidLibraryPathError(
          root,
          validation.error ?? 'Invalid library root',
          validation.code,
        );
      }
      const canonicalRoot = validation.normalizedPath;
      const index = normalizedRoots.length;
      for (const otherRoot of normalizedRoots.slice(0, index)) {
        if (rootsOverlap(canonicalRoot, otherRoot)) {
          throw new LibraryRootConflictError(canonicalRoot, otherRoot);
        }
      }
      normalizedRoots.push(canonicalRoot);
    }

    const existingRoots = db
      .select({ path: libraryRoot.normalizedPath })
      .from(libraryRoot)
      .where(
        excludeLibraryId === undefined ? undefined : ne(libraryRoot.libraryId, excludeLibraryId),
      )
      .all();
    for (const root of normalizedRoots) {
      const conflict = existingRoots.find((existing) => rootsOverlap(root, existing.path));
      if (conflict) throw new LibraryRootConflictError(root, conflict.path);
    }

    return normalizedRoots;
  }

  async function probeRoots(roots: string[]) {
    const resultsWithRoots = await Promise.all(
      roots.map(async (root) => ({
        ...(await probeTrashCapability(trashService, root, options.trashProbeFs)),
        root,
      })),
    );
    const unavailable = resultsWithRoots.filter((result) => result.capability === 'unavailable');

    if (unavailable.length > 0) {
      if (unavailable.every(({ root }) => isCloudDrivePath(root))) {
        return {
          capability: 'direct' as const,
          reason: 'CloudDrive direct deletion is enabled; provider-side recycle bin applies',
        };
      }
      return {
        capability: 'unavailable' as const,
        reason: unavailable
          .map(({ root, reason }) => `${root}: ${reason ?? 'unavailable'}`)
          .join('; '),
      };
    }
    if (resultsWithRoots.some((result) => result.capability === 'unknown')) {
      return { capability: 'unknown' as const, reason: null };
    }
    return { capability: 'available' as const, reason: null };
  }

  function findRow(id: number) {
    const row = db.select().from(library).where(eq(library.id, id)).get();
    if (!row) throw new LibraryNotFoundError(id);
    return row;
  }

  function primaryRoot(roots: string[]): string {
    const root = roots[0];
    if (!root) throw new InvalidLibraryPathError('', 'At least one library root is required');
    return root;
  }

  return {
    async create(input) {
      const roots = await prepareRoots(input.roots);
      const trash = await probeRoots(roots);
      const now = new Date().toISOString();

      const row = db.transaction((tx) => {
        const inserted = tx
          .insert(library)
          .values({
            name: input.name,
            path: primaryRoot(roots),
            type: input.type,
            recursive: input.recursive === false ? 0 : 1,
            scanVideos: input.scanVideos === true ? 1 : 0,
            enabled: input.enabled === false ? 0 : 1,
            excludePatterns: JSON.stringify(input.excludePatterns ?? []),
            trashCapability: trash.capability,
            trashReason: trash.reason,
            createdAt: now,
            updatedAt: now,
          })
          .returning()
          .get();
        tx.insert(libraryRoot)
          .values(roots.map((root) => ({ libraryId: inserted.id, normalizedPath: root })))
          .run();
        return inserted;
      });

      options.cacheInvalidator?.invalidateLibrary(row.id, []);
      return toLibrary(row, roots);
    },

    list() {
      return Promise.resolve(
        db
          .select()
          .from(library)
          .all()
          .map((row) => toLibrary(row, rootsFor(db, row.id))),
      );
    },

    getById(id) {
      return Promise.resolve().then(() => toLibrary(findRow(id), rootsFor(db, id)));
    },

    async update(id, input) {
      const existing = findRow(id);
      const folderIds = db
        .select({ id: album.id })
        .from(album)
        .where(eq(album.libraryId, id))
        .all()
        .map(({ id: folderId }) => folderId);
      const roots = input.roots ? await prepareRoots(input.roots, id) : rootsFor(db, id);
      const trash = input.roots
        ? await probeRoots(roots)
        : { capability: existing.trashCapability, reason: existing.trashReason };

      const row = db.transaction((tx) => {
        const updated = tx
          .update(library)
          .set({
            name: input.name ?? existing.name,
            path: primaryRoot(roots),
            type: input.type ?? existing.type,
            recursive: input.recursive === undefined ? existing.recursive : input.recursive ? 1 : 0,
            scanVideos:
              input.scanVideos === undefined ? existing.scanVideos : input.scanVideos ? 1 : 0,
            enabled: input.enabled === undefined ? existing.enabled : input.enabled ? 1 : 0,
            excludePatterns:
              input.excludePatterns === undefined
                ? existing.excludePatterns
                : JSON.stringify(input.excludePatterns),
            trashCapability: trash.capability,
            trashReason: trash.reason,
            updatedAt: new Date().toISOString(),
          })
          .where(eq(library.id, id))
          .returning()
          .get();

        if (input.roots) {
          tx.delete(libraryRoot).where(eq(libraryRoot.libraryId, id)).run();
          tx.insert(libraryRoot)
            .values(roots.map((root) => ({ libraryId: id, normalizedPath: root })))
            .run();
        }
        return updated;
      });

      options.cacheInvalidator?.invalidateLibrary(id, folderIds);
      return toLibrary(row, roots);
    },

    delete(id) {
      return Promise.resolve().then(() => {
        findRow(id);
        const folderIds = db.transaction((tx) => {
          // album.parent_id is RESTRICT, so remove descendants before their
          // parents instead of relying on the library-level cascade order.
          const ids = tx
            .select({ id: album.id })
            .from(album)
            .where(eq(album.libraryId, id))
            .orderBy(desc(album.depth), desc(album.id))
            .all()
            .map(({ id: folderId }) => folderId);
          for (const folderId of ids) {
            tx.delete(album).where(eq(album.id, folderId)).run();
          }
          tx.delete(library).where(eq(library.id, id)).run();
          return ids;
        });
        options.cacheInvalidator?.invalidateLibrary(id, folderIds);
      });
    },
  };
}
