import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createConnection, runMigrations, type DbConnection } from '@albumvault/db';
import { album, browseCache, library } from '@albumvault/db/schema';
import { createSortKey } from './sort.js';
import { createBrowseCache } from './browse-cache.js';

describe('BrowseCache', () => {
  let dataDir: string;
  let connection: DbConnection;
  let libraryId: number;
  let firstFolderId: number;
  let secondFolderId: number;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'albumvault-browse-cache-'));
    connection = createConnection(dataDir);
    runMigrations(connection.db, resolve('drizzle/migrations'));
    const now = new Date().toISOString();
    libraryId = connection.db
      .insert(library)
      .values({ name: 'Cached', path: 'c:/cached', createdAt: now, updatedAt: now })
      .returning()
      .get().id;
    const folders = connection.db
      .insert(album)
      .values([
        {
          libraryId,
          name: 'One',
          normalizedPath: 'c:/cached/one',
          sortKey: createSortKey('One'),
          createdAt: now,
          updatedAt: now,
        },
        {
          libraryId,
          name: 'Two',
          normalizedPath: 'c:/cached/two',
          sortKey: createSortKey('Two'),
          createdAt: now,
          updatedAt: now,
        },
      ])
      .returning()
      .all();
    firstFolderId = folders[0]!.id;
    secondFolderId = folders[1]!.id;
  });

  afterEach(async () => {
    connection.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('persists a scoped value across database connections and touches cache hits', () => {
    const scope = {
      operation: 'folder-children',
      libraryId,
      folderId: firstFolderId,
      parameters: { cursor: null, limit: 20 },
    };
    const firstFactory = vi.fn(() => ({ items: [{ id: firstFolderId }], nextCursor: null }));
    const firstCache = createBrowseCache(connection.db, { version: 1 });
    expect(firstCache.getOrCreate(scope, firstFactory)).toEqual(firstFactory.mock.results[0]?.value);
    expect(firstFactory).toHaveBeenCalledTimes(1);

    connection.raw.prepare("UPDATE browse_cache SET last_accessed_at = '2000-01-01'").run();
    connection.close();
    connection = createConnection(dataDir);
    const secondFactory = vi.fn(() => ({ items: [], nextCursor: null }));
    const secondCache = createBrowseCache(connection.db, { version: 1 });

    expect(secondCache.getOrCreate(scope, secondFactory)).toEqual({
      items: [{ id: firstFolderId }],
      nextCursor: null,
    });
    expect(secondFactory).not.toHaveBeenCalled();
    expect(connection.db.select().from(browseCache).get()?.lastAccessedAt).not.toBe('2000-01-01');
  });

  it('regenerates malformed payloads and entries from an older cache version', () => {
    const scope = {
      operation: 'folder-detail',
      libraryId,
      folderId: firstFolderId,
    };
    const firstCache = createBrowseCache(connection.db, { version: 1 });
    firstCache.getOrCreate(scope, () => ({ name: 'old' }));
    connection.raw.prepare("UPDATE browse_cache SET payload = '{broken'").run();

    const malformedFactory = vi.fn(() => ({ name: 'recovered' }));
    expect(firstCache.getOrCreate(scope, malformedFactory)).toEqual({ name: 'recovered' });
    expect(malformedFactory).toHaveBeenCalledTimes(1);

    const versionFactory = vi.fn(() => ({ name: 'version-two' }));
    expect(createBrowseCache(connection.db, { version: 2 }).getOrCreate(scope, versionFactory)).toEqual(
      { name: 'version-two' },
    );
    expect(versionFactory).toHaveBeenCalledTimes(1);

    const defaultVersionFactory = vi.fn(() => ({ name: 'version-three' }));
    expect(createBrowseCache(connection.db).getOrCreate(scope, defaultVersionFactory)).toEqual({
      name: 'version-three',
    });
    expect(defaultVersionFactory).toHaveBeenCalledTimes(1);
  });

  it('invalidates only requested folder scopes, then library and global scopes', () => {
    const cache = createBrowseCache(connection.db, { version: 1 });
    const firstScope = { operation: 'folder-detail', libraryId, folderId: firstFolderId };
    const secondScope = { operation: 'folder-detail', libraryId, folderId: secondFolderId };
    const globalScope = { operation: 'browse-libraries', libraryId: null, folderId: null };
    cache.getOrCreate(firstScope, () => ({ id: firstFolderId }));
    cache.getOrCreate(secondScope, () => ({ id: secondFolderId }));
    cache.getOrCreate(globalScope, () => [{ id: libraryId }]);

    cache.invalidateFolders(libraryId, [firstFolderId]);
    expect(connection.db.select().from(browseCache).all()).toHaveLength(2);
    cache.invalidateLibrary(libraryId);
    expect(connection.db.select().from(browseCache).all()).toHaveLength(1);
    cache.invalidateLibraryList();
    expect(connection.db.select().from(browseCache).all()).toHaveLength(0);
  });
});
