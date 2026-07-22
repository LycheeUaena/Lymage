import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { createConnection, runMigrations, type DbConnection } from '@albumvault/db';
import { album, deletionAudit, image, library, libraryRoot } from '@albumvault/db/schema';
import { createDeletionService } from '../../src/deletion.js';
import { normalizePath } from '../../src/path.js';
import { createSortKey } from '../../src/sort.js';
import { createTrashService } from '../../src/trash.js';
import { expectInRecycleBin } from './windows-recycle-bin.js';

describe('M1-H02: NTFS deletion service integration', () => {
  let connection: DbConnection;
  let dataDir: string;
  let libraryPath: string;
  let libraryId: number;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'albumvault-h02-db-'));
    libraryPath = mkdtempSync(join(tmpdir(), 'albumvault-h02-library-'));
    connection = createConnection(dataDir);
    runMigrations(connection.db, resolve('drizzle/migrations'));

    const now = new Date().toISOString();
    connection.db
      .insert(library)
      .values({
        name: 'H02 NTFS Test',
        path: normalizePath(libraryPath),
        type: 'album',
        enabled: 1,
        trashCapability: 'available',
        createdAt: now,
        updatedAt: now,
      })
      .run();
    libraryId = connection.db.select({ id: library.id }).from(library).get()!.id;
    connection.db
      .insert(libraryRoot)
      .values({ libraryId, normalizedPath: normalizePath(libraryPath) })
      .run();
  });

  afterEach(() => {
    connection.close();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(libraryPath, { recursive: true, force: true });
  });

  function createAlbum(name: string, filenames: string[]) {
    const now = new Date().toISOString();
    const albumPath = join(libraryPath, name);
    mkdirSync(albumPath);
    connection.db
      .insert(album)
      .values({
        libraryId,
        name,
        normalizedPath: normalizePath(albumPath),
        sortKey: createSortKey(name),
        imageCount: filenames.length,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .run();
    const albumId = connection.db.select({ id: album.id }).from(album).get()!.id;

    for (const filename of filenames) {
      const imagePath = join(albumPath, filename);
      writeFileSync(imagePath, filename);
      const stats = statSync(imagePath);
      connection.db
        .insert(image)
        .values({
          albumId,
          filename,
          normalizedPath: normalizePath(imagePath),
          size: stats.size,
          mtime: Math.floor(stats.mtimeMs),
          sortKey: createSortKey(filename),
          status: 'active',
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }

    const imageIds = connection.db
      .select({ id: image.id })
      .from(image)
      .where(eq(image.albumId, albumId))
      .orderBy(asc(image.sortKey), asc(image.id))
      .all()
      .map(({ id }) => id);
    connection.db
      .update(album)
      .set({ coverImageId: imageIds[0] ?? null })
      .where(eq(album.id, albumId))
      .run();
    return { albumId, albumPath, imageIds };
  }

  it('moves an image through TrashService and updates database state', async () => {
    const { albumId, albumPath, imageIds } = createAlbum('H02-Single', ['cover.jpg', 'next.jpg']);
    const sourcePath = join(albumPath, 'cover.jpg');

    await createDeletionService(connection.db, createTrashService()).trashImage(imageIds[0]!);

    expect(existsSync(sourcePath)).toBe(false);
    expectInRecycleBin(sourcePath);
    expect(
      connection.db.select().from(image).where(eq(image.id, imageIds[0]!)).get(),
    ).toMatchObject({
      status: 'trashed',
    });
    expect(connection.db.select().from(album).where(eq(album.id, albumId)).get()).toMatchObject({
      imageCount: 1,
      coverImageId: imageIds[1],
    });
    expect(connection.db.select().from(deletionAudit).get()).toMatchObject({ status: 'success' });
  }, 30_000);

  it('moves a whole album directory and transactionally trashes its records', async () => {
    const { albumId, albumPath } = createAlbum('H02-Directory', ['01.jpg', '02.png']);

    await createDeletionService(connection.db, createTrashService()).trashAlbum(albumId);

    expect(existsSync(albumPath)).toBe(false);
    expectInRecycleBin(albumPath);
    expect(connection.db.select().from(album).where(eq(album.id, albumId)).get()).toMatchObject({
      status: 'trashed',
      imageCount: 0,
      coverImageId: null,
    });
    expect(
      connection.db
        .select({ status: image.status })
        .from(image)
        .where(eq(image.albumId, albumId))
        .all()
        .every(({ status }) => status === 'trashed'),
    ).toBe(true);
    expect(connection.db.select().from(deletionAudit).get()).toMatchObject({ status: 'success' });
  }, 30_000);
});
