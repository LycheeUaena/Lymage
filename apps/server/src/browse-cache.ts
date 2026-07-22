import { createHash } from 'node:crypto';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { AlbumVaultDatabase } from '@albumvault/db';
import { browseCache } from '@albumvault/db/schema';

export interface CacheScope {
  operation: string;
  libraryId: number | null;
  folderId: number | null;
  parameters?: unknown;
}

export interface BrowseCache {
  getOrCreate<T>(scope: CacheScope, factory: () => T): T;
  invalidateFolders(libraryId: number, folderIds: readonly number[]): void;
  invalidateLibrary(libraryId: number): void;
  invalidateLibraryList(): void;
}

export function createBrowseCache(
  db: AlbumVaultDatabase,
  options: { version?: number } = {},
): BrowseCache {
  // Version 2 invalidates payloads created before direct-delete capability was
  // included in folder/media DTOs. Those cached payloads can otherwise keep
  // CloudDrive delete controls disabled after the library becomes `direct`.
  const version = options.version ?? 2;

  return {
    getOrCreate<T>(scope: CacheScope, factory: () => T): T {
      const cacheKey = createCacheKey(version, scope);
      const existing = db.select().from(browseCache).where(eq(browseCache.cacheKey, cacheKey)).get();
      if (existing?.cacheVersion === version) {
        try {
          const value = JSON.parse(existing.payload) as T;
          db.update(browseCache)
            .set({ lastAccessedAt: new Date().toISOString() })
            .where(eq(browseCache.cacheKey, cacheKey))
            .run();
          return value;
        } catch {
          db.delete(browseCache).where(eq(browseCache.cacheKey, cacheKey)).run();
        }
      } else if (existing) {
        db.delete(browseCache).where(eq(browseCache.cacheKey, cacheKey)).run();
      }

      const value = factory();
      const now = new Date().toISOString();
      db.insert(browseCache)
        .values({
          cacheKey,
          libraryId: scope.libraryId,
          folderId: scope.folderId,
          payload: JSON.stringify(value),
          cacheVersion: version,
          createdAt: now,
          lastAccessedAt: now,
        })
        .onConflictDoUpdate({
          target: browseCache.cacheKey,
          set: {
            libraryId: scope.libraryId,
            folderId: scope.folderId,
            payload: JSON.stringify(value),
            cacheVersion: version,
            createdAt: now,
            lastAccessedAt: now,
          },
        })
        .run();
      return value;
    },

    invalidateFolders(libraryId, folderIds) {
      void libraryId;
      const ids = [...new Set(folderIds)];
      if (ids.length === 0) return;
      db.delete(browseCache)
        .where(inArray(browseCache.folderId, ids))
        .run();
    },

    invalidateLibrary(libraryId) {
      db.delete(browseCache).where(eq(browseCache.libraryId, libraryId)).run();
    },

    invalidateLibraryList() {
      db.delete(browseCache)
        .where(and(isNull(browseCache.libraryId), isNull(browseCache.folderId)))
        .run();
    },
  };
}

function createCacheKey(version: number, scope: CacheScope): string {
  return createHash('sha256')
    .update(stableSerialize({ version, ...scope }))
    .digest('hex');
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}
