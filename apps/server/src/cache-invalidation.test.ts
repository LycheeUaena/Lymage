import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createConnection, runMigrations, type DbConnection } from '@albumvault/db';
import { album, browseCache, image, imageVariant, library } from '@albumvault/db/schema';
import { createBrowseCache } from './browse-cache.js';
import { createCacheInvalidator } from './cache-invalidation.js';

describe('CacheInvalidator', () => {
  let dataDir: string;
  let connection: DbConnection;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'albumvault-cache-invalidation-'));
    connection = createConnection(dataDir);
    runMigrations(connection.db, resolve('drizzle/migrations'));
  });

  afterEach(async () => {
    connection.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('invalidates one library browse scope and removes selected media variants', async () => {
    const now = new Date().toISOString();
    const libraries = connection.db
      .insert(library)
      .values([
        { name: 'One', path: 'c:/one', createdAt: now, updatedAt: now },
        { name: 'Two', path: 'd:/two', createdAt: now, updatedAt: now },
      ])
      .returning()
      .all();
    const firstLibrary = libraries[0]!;
    const secondLibrary = libraries[1]!;
    const folders = connection.db
      .insert(album)
      .values([
        {
          libraryId: firstLibrary.id,
          name: 'First',
          normalizedPath: 'c:/one/first',
          sortKey: 'first',
          createdAt: now,
          updatedAt: now,
        },
        {
          libraryId: secondLibrary.id,
          name: 'Second',
          normalizedPath: 'd:/two/second',
          sortKey: 'second',
          createdAt: now,
          updatedAt: now,
        },
      ])
      .returning()
      .all();
    const firstFolder = folders[0]!;
    const secondFolder = folders[1]!;
    const cache = createBrowseCache(connection.db);
    cache.getOrCreate(
      { operation: 'library-top-folders', libraryId: firstLibrary.id, folderId: null },
      () => ['one'],
    );
    cache.getOrCreate(
      { operation: 'folder-detail', libraryId: null, folderId: firstFolder.id },
      () => ({ id: firstFolder.id }),
    );
    cache.getOrCreate(
      { operation: 'folder-detail', libraryId: null, folderId: secondFolder.id },
      () => ({ id: secondFolder.id }),
    );
    cache.getOrCreate({ operation: 'browse-libraries', libraryId: null, folderId: null }, () => [
      firstLibrary.id,
      secondLibrary.id,
    ]);

    const media = connection.db
      .insert(image)
      .values({
        albumId: firstFolder.id,
        filename: 'photo.jpg',
        normalizedPath: 'c:/one/first/photo.jpg',
        size: 1,
        mtime: 1,
        sortKey: 'photo.jpg',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const variantPath = join(dataDir, 'cached.jpg');
    await writeFile(variantPath, 'cached');
    connection.db
      .insert(imageVariant)
      .values({
        imageId: media.id,
        variantKind: 'thumbnail',
        filePath: variantPath,
        format: 'jpeg',
        cacheKey: 'cache-key',
        transformerVersion: 1,
        lastAccessedAt: now,
        createdAt: now,
      })
      .run();

    const invalidator = createCacheInvalidator(connection.db, cache);
    invalidator.invalidateLibrary(firstLibrary.id, [firstFolder.id]);
    await invalidator.invalidateMedia([media.id]);

    expect(connection.db.select().from(browseCache).all()).toEqual([
      expect.objectContaining({ folderId: secondFolder.id }),
    ]);
    expect(connection.db.select().from(imageVariant).all()).toHaveLength(0);
    expect(existsSync(variantPath)).toBe(false);
  });
});
