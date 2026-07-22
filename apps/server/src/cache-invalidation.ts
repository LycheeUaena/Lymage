import { unlink } from 'node:fs/promises';
import { eq, inArray } from 'drizzle-orm';
import type { AlbumVaultDatabase } from '@albumvault/db';
import { album, imageVariant } from '@albumvault/db/schema';
import type { BrowseCache } from './browse-cache.js';

export interface CacheInvalidator {
  invalidateLibrary(libraryId: number, folderIds?: readonly number[]): void;
  invalidateMedia(mediaIds: readonly number[]): Promise<void>;
}

export function createCacheInvalidator(
  db: AlbumVaultDatabase,
  browseCache: BrowseCache,
  removeFile: (path: string) => Promise<void> = unlink,
): CacheInvalidator {
  return {
    invalidateLibrary(libraryId, knownFolderIds) {
      const folderIds =
        knownFolderIds ??
        db
          .select({ id: album.id })
          .from(album)
          .where(eq(album.libraryId, libraryId))
          .all()
          .map(({ id }) => id);
      browseCache.invalidateFolders(libraryId, [...folderIds]);
      browseCache.invalidateLibrary(libraryId);
      browseCache.invalidateLibraryList();
    },

    async invalidateMedia(mediaIds) {
      const ids = [...new Set(mediaIds)];
      if (ids.length === 0) return;
      const variants = db
        .select({ id: imageVariant.id, filePath: imageVariant.filePath })
        .from(imageVariant)
        .where(inArray(imageVariant.imageId, ids))
        .all();
      if (variants.length === 0) return;
      db.delete(imageVariant)
        .where(
          inArray(
            imageVariant.id,
            variants.map(({ id }) => id),
          ),
        )
        .run();
      await Promise.all(
        variants.map(({ filePath }) => removeFile(filePath).catch(() => undefined)),
      );
    },
  };
}
