/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/restrict-template-expressions, @typescript-eslint/dot-notation, @typescript-eslint/no-non-null-assertion */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import {
  realpath as fsRealpath,
  rm,
  stat as fsStat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { eq, type DbConnection, createConnection, runMigrations } from '@albumvault/db';
import { library, libraryRoot, album, image } from '@albumvault/db/schema';
import type { AppConfig } from '@albumvault/config';
import { buildServer } from './app.js';
import {
  createGalleryService,
  AlbumNotFoundError,
  ImageNotFoundError,
  ImageNotAccessibleError,
  ImagePathEscapeError,
  ImageSourceMissingError,
} from './gallery.js';
import { encodeCursor, decodeCursor } from '@albumvault/contracts';
import { normalizePath } from './path.js';
import { createSortKey } from './sort.js';
import { loginRemoteTestClient } from './test-auth.js';

const testConfig: AppConfig = {
  port: 0,
  host: '127.0.0.1',
  dataDir: '.',
  logLevel: 'silent',
  scanConcurrencyPerDisk: 2,
};

// ── Cursor utilities (pure functions, no DB needed) ─────────────

describe('cursor utilities', () => {
  it('encodes and decodes a cursor with id only', () => {
    const encoded = encodeCursor(42);
    const decoded = decodeCursor(encoded);
    expect(decoded.lastId).toBe(42);
    expect(decoded.lastSortKey).toBeUndefined();
  });

  it('encodes and decodes a cursor with id and sortKey', () => {
    const encoded = encodeCursor(42, 'photo 0000000010.jpg');
    const decoded = decodeCursor(encoded);
    expect(decoded.lastId).toBe(42);
    expect(decoded.lastSortKey).toBe('photo 0000000010.jpg');
  });

  it('produces URL-safe base64', () => {
    const encoded = encodeCursor(1, 'hello+world /test?query=1');
    expect(encoded).not.toContain('+');
    expect(encoded).not.toContain('/');
    expect(encoded).not.toContain('=');
  });

  it('rejects invalid cursor format', () => {
    const badJson = Buffer.from('not-json', 'utf8').toString('base64url');
    expect(() => decodeCursor(badJson)).toThrow();
  });

  it('rejects cursor with non-positive id', () => {
    const bad = Buffer.from(JSON.stringify([0]), 'utf8').toString('base64url');
    expect(() => decodeCursor(bad)).toThrow();
  });

  it.each([{ data: [1, null] }, { data: [1, {}] }, { data: [1, []] }, { data: ['1'] }])(
    'rejects non-typed cursor payload $data',
    ({ data }) => {
      const bad = Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
      expect(() => decodeCursor(bad)).toThrow();
    },
  );
});

// ── Gallery service (DB-backed integration tests) ───────────────

describe('GalleryService', () => {
  let connection: DbConnection;
  let dataDir: string;
  let libraryPath: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'albumvault-gallery-db-'));
    libraryPath = mkdtempSync(join(tmpdir(), 'albumvault-gallery-root-'));
    connection = createConnection(dataDir);
    runMigrations(connection.db, resolve('drizzle/migrations'));
  });

  afterEach(() => {
    try {
      connection.close();
    } catch {
      /* ok */
    }
    rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
    rm(libraryPath, { recursive: true, force: true }).catch(() => undefined);
  });

  function createTestData() {
    const now = new Date().toISOString();
    const normalizedLibPath = normalizePath(libraryPath);

    // Create library
    connection.db
      .insert(library)
      .values({
        name: 'Test Gallery',
        path: normalizedLibPath,
        type: 'album',
        recursive: 1,
        enabled: 1,
        trashCapability: 'unknown',
        trashReason: `probe failed at ${normalizedLibPath}`,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    const libId = connection.db.select({ id: library.id }).from(library).get()!.id;

    connection.db
      .insert(libraryRoot)
      .values({ libraryId: libId, normalizedPath: normalizedLibPath })
      .run();

    // Create albums
    const albumNames = ['Alpha', 'Beta', 'Gamma', 'Delta'];
    const albumIds: number[] = [];
    for (const name of albumNames) {
      const albumPath = join(libraryPath, name);
      mkdirSync(albumPath, { recursive: true });

      connection.db
        .insert(album)
        .values({
          libraryId: libId,
          name,
          normalizedPath: normalizePath(albumPath),
          sortKey: createSortKey(name),
          imageCount: 0,
          coverImageId: null,
          status: 'active',
          createdAt: now,
          updatedAt: now,
        })
        .run();

      const albumId = connection.db
        .select({ id: album.id })
        .from(album)
        .where(eq(album.normalizedPath, normalizePath(albumPath)))
        .get()!.id;
      albumIds.push(albumId);
    }

    return { libId, albumIds, normalizedLibPath };
  }

  it('lists all albums without cursor', async () => {
    createTestData();
    const service = createGalleryService(connection.db);
    const result = await service.listAlbums({ limit: 20, sort: 'updatedAt', order: 'desc' });
    expect(result.items.length).toBe(4);
    expect(result.nextCursor).toBeNull();
  });

  it('respects limit and returns nextCursor', async () => {
    createTestData();
    const service = createGalleryService(connection.db);
    const result = await service.listAlbums({ limit: 2, sort: 'updatedAt', order: 'desc' });
    expect(result.items.length).toBe(2);
    expect(result.nextCursor).toBeTruthy();
  });

  it('paginates using cursor', async () => {
    createTestData();
    const service = createGalleryService(connection.db);

    const page1 = await service.listAlbums({ limit: 2, sort: 'name', order: 'asc' });
    expect(page1.items.length).toBe(2);
    expect(page1.items[0]!.name).toBe('Alpha');
    expect(page1.items[1]!.name).toBe('Beta');
    expect(page1.nextCursor).toBeTruthy();

    const page2 = await service.listAlbums({
      limit: 2,
      sort: 'name',
      order: 'asc',
      cursor: page1.nextCursor!,
    });
    expect(page2.items.length).toBe(2);
    expect(page2.items[0]!.name).toBe('Delta');
    expect(page2.items[1]!.name).toBe('Gamma');
    expect(page2.nextCursor).toBeNull();
  });

  it('continues album pagination when the cursor row was deleted', async () => {
    createTestData();
    const service = createGalleryService(connection.db);
    const page1 = await service.listAlbums({ limit: 2, sort: 'name', order: 'asc' });

    connection.db.delete(album).where(eq(album.id, page1.items[1]!.id)).run();

    const page2 = await service.listAlbums({
      limit: 2,
      sort: 'name',
      order: 'asc',
      cursor: page1.nextCursor!,
    });
    expect(page2.items.map((item) => item.name)).toEqual(['Delta', 'Gamma']);
  });

  it('searches albums by name', async () => {
    createTestData();
    const service = createGalleryService(connection.db);

    const result = await service.listAlbums({
      limit: 20,
      sort: 'name',
      order: 'asc',
      search: 'mm',
    });
    expect(result.items.map((item) => item.name)).toEqual(['Gamma']);
  });

  it('returns empty list when search matches nothing', async () => {
    createTestData();
    const service = createGalleryService(connection.db);

    const result = await service.listAlbums({
      limit: 20,
      sort: 'name',
      order: 'asc',
      search: 'xyz',
    });
    expect(result.items.length).toBe(0);
    expect(result.nextCursor).toBeNull();
  });

  it('sorts by imageCount', async () => {
    const { albumIds } = createTestData();

    // Give albums different image counts
    const now = new Date().toISOString();
    for (let i = 0; i < albumIds.length; i++) {
      connection.db
        .update(album)
        .set({ imageCount: (albumIds.length - i) * 2, updatedAt: now })
        .where(eq(album.id, albumIds[i]!))
        .run();
    }

    const service = createGalleryService(connection.db);
    const result = await service.listAlbums({
      limit: 20,
      sort: 'imageCount',
      order: 'desc',
    });
    expect(result.items.length).toBe(4);
    // Image counts: 8, 6, 4, 2
    expect(result.items[0]!.imageCount).toBe(8);
    expect(result.items[3]!.imageCount).toBe(2);
  });

  it('returns album detail by id', async () => {
    createTestData();
    const service = createGalleryService(connection.db);

    const albums = await service.listAlbums({ limit: 1, sort: 'name', order: 'asc' });
    const detail = await service.getAlbum(albums.items[0]!.id);

    expect(detail.id).toBe(albums.items[0]!.id);
    expect(detail.name).toBeTruthy();
    expect(detail.imageCount).toBeTypeOf('number');
    expect(detail.libraryId).toBeGreaterThan(0);
    expect(detail.status).toBe('active');
    expect(detail.sortKey).toBeTruthy();
  });

  it('keeps videos out of legacy image pages and hides video covers for mixed albums', async () => {
    const { albumIds } = createTestData();
    const albumId = albumIds[0]!;
    const now = new Date().toISOString();
    const rows = connection.db
      .insert(image)
      .values([
        {
          albumId,
          filename: 'photo.jpg',
          normalizedPath: normalizePath(join(libraryPath, 'Alpha', 'photo.jpg')),
          size: 1,
          mtime: Date.now(),
          mediaType: 'image',
          sortKey: createSortKey('photo.jpg'),
          createdAt: now,
          updatedAt: now,
        },
        {
          albumId,
          filename: 'clip.mp4',
          normalizedPath: normalizePath(join(libraryPath, 'Alpha', 'clip.mp4')),
          size: 1,
          mtime: Date.now(),
          mediaType: 'video',
          sortKey: createSortKey('clip.mp4'),
          createdAt: now,
          updatedAt: now,
        },
      ])
      .returning()
      .all();
    const video = rows.find((row) => row.mediaType === 'video')!;
    connection.db
      .update(album)
      .set({
        imageCount: 1,
        videoCount: 1,
        mediaCount: 2,
        coverImageId: video.id,
        coverMediaType: 'video',
      })
      .where(eq(album.id, albumId))
      .run();

    const service = createGalleryService(connection.db);
    const page = await service.getAlbumImages(albumId, { limit: 20 });
    const listItem = (
      await service.listAlbums({ limit: 20, sort: 'name', order: 'asc' })
    ).items.find((item) => item.id === albumId);

    expect(page.items.map((item) => item.filename)).toEqual(['photo.jpg']);
    expect(listItem?.coverImageId).toBeNull();
    await expect(service.getAlbum(albumId)).resolves.toMatchObject({ coverImageId: null });
  });

  it('returns an empty legacy image page and no legacy cover for a video-only album', async () => {
    const { albumIds } = createTestData();
    const albumId = albumIds[0]!;
    const now = new Date().toISOString();
    const video = connection.db
      .insert(image)
      .values({
        albumId,
        filename: 'only.mp4',
        normalizedPath: normalizePath(join(libraryPath, 'Alpha', 'only.mp4')),
        size: 1,
        mtime: Date.now(),
        mediaType: 'video',
        sortKey: createSortKey('only.mp4'),
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    connection.db
      .update(album)
      .set({
        imageCount: 0,
        videoCount: 1,
        mediaCount: 1,
        coverImageId: video.id,
        coverMediaType: 'video',
      })
      .where(eq(album.id, albumId))
      .run();

    const service = createGalleryService(connection.db);

    await expect(service.getAlbumImages(albumId, { limit: 20 })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    await expect(service.getAlbum(albumId)).resolves.toMatchObject({ coverImageId: null });
  });

  it('throws AlbumNotFoundError for non-existent album', async () => {
    const service = createGalleryService(connection.db);
    await expect(service.getAlbum(999)).rejects.toThrow(AlbumNotFoundError);
  });

  it('returns album images paginated by natural sort', async () => {
    const { albumIds } = createTestData();
    const albumId = albumIds[0]!;
    const albumPath = join(libraryPath, 'Alpha');
    const now = new Date().toISOString();

    // Create test images with non-natural filenames to test sort
    const filenames = ['2.jpg', '10.jpg', '1.jpg'];
    for (const fname of filenames) {
      const imgPath = join(albumPath, fname);
      await writeFile(imgPath, Buffer.from('fake-image'));
      const stat = await import('node:fs/promises').then((m) => m.stat(imgPath));
      connection.db
        .insert(image)
        .values({
          albumId,
          filename: fname,
          normalizedPath: normalizePath(imgPath),
          size: stat.size,
          mtime: Math.floor(stat.mtimeMs),
          sortKey: createSortKey(fname),
          status: 'active',
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }

    // Update album image count
    connection.db
      .update(album)
      .set({
        imageCount: 3,
        coverImageId:
          connection.db
            .select({ id: image.id })
            .from(image)
            .where(eq(image.albumId, albumId))
            .orderBy(image.sortKey)
            .get()?.id ?? null,
        updatedAt: now,
      })
      .where(eq(album.id, albumId))
      .run();

    const service = createGalleryService(connection.db);
    const result = await service.getAlbumImages(albumId, { limit: 10 });

    expect(result.items.length).toBe(3);
    // Should be in natural sort order: 1.jpg, 2.jpg, 10.jpg
    expect(result.items[0]!.filename).toBe('1.jpg');
    expect(result.items[1]!.filename).toBe('2.jpg');
    expect(result.items[2]!.filename).toBe('10.jpg');
    expect(result.nextCursor).toBeNull();
  });

  it('paginates album images with cursor', async () => {
    const { albumIds } = createTestData();
    const albumId = albumIds[0]!;
    const albumPath = join(libraryPath, 'Alpha');
    const now = new Date().toISOString();

    // Create 5 images
    for (let i = 1; i <= 5; i++) {
      const fname = `${i}.jpg`;
      const imgPath = join(albumPath, fname);
      await writeFile(imgPath, Buffer.from('fake'));
      const stat = await import('node:fs/promises').then((m) => m.stat(imgPath));
      connection.db
        .insert(image)
        .values({
          albumId,
          filename: fname,
          normalizedPath: normalizePath(imgPath),
          size: stat.size,
          mtime: Math.floor(stat.mtimeMs),
          sortKey: createSortKey(fname),
          status: 'active',
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }

    const service = createGalleryService(connection.db);

    const page1 = await service.getAlbumImages(albumId, { limit: 2 });
    expect(page1.items.length).toBe(2);
    expect(page1.nextCursor).toBeTruthy();

    connection.db.delete(image).where(eq(image.id, page1.items[1]!.id)).run();

    const page2 = await service.getAlbumImages(albumId, { limit: 2, cursor: page1.nextCursor! });
    expect(page2.items.length).toBe(2);
    expect(page2.nextCursor).toBeTruthy();

    const page3 = await service.getAlbumImages(albumId, { limit: 2, cursor: page2.nextCursor! });
    expect(page3.items.length).toBe(1); // Only 1 left
    expect(page3.nextCursor).toBeNull();
  });

  it('returns image metadata', async () => {
    const { albumIds } = createTestData();
    const albumId = albumIds[0]!;
    const albumPath = join(libraryPath, 'Alpha');
    const now = new Date().toISOString();

    const imgPath = join(albumPath, 'test.jpg');
    await writeFile(imgPath, Buffer.from('test'));
    const stat = await import('node:fs/promises').then((m) => m.stat(imgPath));

    connection.db
      .insert(image)
      .values({
        albumId,
        filename: 'test.jpg',
        normalizedPath: normalizePath(imgPath),
        size: stat.size,
        mtime: Math.floor(stat.mtimeMs),
        sortKey: createSortKey('test.jpg'),
        width: 1920,
        height: 1080,
        format: 'jpeg',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const imgId = connection.db.select({ id: image.id }).from(image).get()!.id;
    const service = createGalleryService(connection.db);
    const meta = await service.getImageMeta(imgId);

    expect(meta.id).toBe(imgId);
    expect(meta.filename).toBe('test.jpg');
    expect(meta.width).toBe(1920);
    expect(meta.height).toBe(1080);
    expect(meta.format).toBe('jpeg');
    expect(meta.status).toBe('active');

    const selectSpy = vi.spyOn(connection.db, 'select');
    const stream = await service.openImageForStreaming(imgId);
    expect(selectSpy).toHaveBeenCalledTimes(1);
    await stream.handle.close();
    selectSpy.mockClear();
    await service.getImageForReading(imgId);
    expect(selectSpy).toHaveBeenCalledTimes(1);
  });

  it('throws ImageNotFoundError for non-existent image', async () => {
    const service = createGalleryService(connection.db);
    await expect(service.getImageMeta(999)).rejects.toThrow(ImageNotFoundError);
  });

  it('returns video metadata through media APIs and rejects it through legacy image APIs', async () => {
    const { albumIds } = createTestData();
    const now = new Date().toISOString();
    const videoPath = join(libraryPath, 'Alpha', 'clip.mp4');
    await writeFile(videoPath, 'video-data');
    const row = connection.db
      .insert(image)
      .values({
        albumId: albumIds[0]!,
        filename: 'clip.mp4',
        normalizedPath: normalizePath(videoPath),
        size: 10,
        mtime: Date.now(),
        mediaType: 'video',
        durationMs: 4321,
        sortKey: createSortKey('clip.mp4'),
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const service = createGalleryService(connection.db);

    await expect(service.getMediaMeta(row.id)).resolves.toMatchObject({
      id: row.id,
      filename: 'clip.mp4',
      mediaType: 'video',
      durationMs: 4321,
      canTrash: false,
      trashUnavailableReason: '当前媒体库暂时无法使用系统回收站。',
    });
    expect(JSON.stringify(await service.getMediaMeta(row.id))).not.toContain(
      normalizePath(libraryPath),
    );
    await expect(service.getMediaForReading(row.id)).resolves.toMatchObject({
      meta: { id: row.id, mediaType: 'video' },
      size: 10,
    });
    await unlink(videoPath);
    await expect(service.getImageMeta(row.id)).rejects.toThrow(ImageNotFoundError);
    await expect(service.getImageForReading(row.id)).rejects.toThrow(ImageNotFoundError);

    const realpathSpy = vi.fn(() => Promise.reject(new Error('must not touch filesystem')));
    const statSpy = vi.fn(() => Promise.reject(new Error('must not touch filesystem')));
    const openSpy = vi.fn(() => Promise.reject(new Error('must not touch filesystem')));
    const guarded = createGalleryService(connection.db, {
      realpath: realpathSpy,
      stat: statSpy,
      open: openSpy,
    });
    const selectSpy = vi.spyOn(connection.db, 'select');
    await expect(guarded.openImageForStreaming(row.id)).rejects.toThrow(ImageNotFoundError);
    expect(selectSpy).toHaveBeenCalledTimes(1);
    expect(realpathSpy).not.toHaveBeenCalled();
    expect(statSpy).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('throws ImageNotAccessibleError for non-active image', async () => {
    const { albumIds } = createTestData();
    const now = new Date().toISOString();
    const imgPath = join(libraryPath, 'Alpha', 'missing.jpg');
    mkdirSync(join(libraryPath, 'Alpha'), { recursive: true });

    const stat = await import('node:fs/promises').then((m) => m.stat(libraryPath));
    connection.db
      .insert(image)
      .values({
        albumId: albumIds[0]!,
        filename: 'missing.jpg',
        normalizedPath: normalizePath(imgPath),
        size: stat.size,
        mtime: Math.floor(stat.mtimeMs),
        sortKey: createSortKey('missing.jpg'),
        status: 'trashed',
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const imgId = connection.db.select({ id: image.id }).from(image).get()!.id;
    const service = createGalleryService(connection.db);
    await expect(service.getImageForReading(imgId)).rejects.toThrow(ImageNotAccessibleError);
  });

  it.each([
    { code: 'ENOENT', error: ImageSourceMissingError, expectedCode: 'SOURCE_MISSING' },
    { code: 'EACCES', error: ImageNotAccessibleError, expectedCode: 'PERMISSION_DENIED' },
  ])('maps open $code errors and never returns a handle', async ({ code, error, expectedCode }) => {
    const { albumIds } = createTestData();
    const sourcePath = join(libraryPath, 'Alpha', `open-${code}.jpg`);
    await writeFile(sourcePath, 'image');
    const row = connection.db
      .insert(image)
      .values({
        albumId: albumIds[0]!,
        filename: `open-${code}.jpg`,
        normalizedPath: normalizePath(sourcePath),
        size: 5,
        mtime: Date.now(),
        sortKey: createSortKey(`open-${code}.jpg`),
      })
      .returning()
      .get();
    const openError = Object.assign(new Error(code), { code });
    const service = createGalleryService(connection.db, {
      realpath: fsRealpath,
      stat: fsStat,
      open: vi.fn(() => Promise.reject(openError)),
    });

    await expect(service.openImageForStreaming(row.id)).rejects.toMatchObject({
      code: expectedCode,
    });
    await expect(service.openImageForStreaming(row.id)).rejects.toThrow(error);
  });

  it('opens a case-sensitive mounted file using its preserved source path', async () => {
    const { albumIds } = createTestData();
    const sourcePath = join(libraryPath, 'Alpha', 'MixedCase.JPG');
    const normalizedPath = normalizePath(sourcePath);
    const row = connection.db
      .insert(image)
      .values({
        albumId: albumIds[0]!,
        filename: 'MixedCase.JPG',
        normalizedPath,
        sourcePath,
        size: 5,
        mtime: Date.now(),
        sortKey: createSortKey('MixedCase.JPG'),
      } as typeof image.$inferInsert)
      .returning()
      .get();
    const realpathSpy = vi.fn((path: string) =>
      Promise.resolve(path === sourcePath ? sourcePath : libraryPath),
    );
    const service = createGalleryService(connection.db, {
      realpath: realpathSpy as unknown as typeof fsRealpath,
      stat: vi.fn(() =>
        Promise.resolve({ isFile: () => true, size: 5, mtimeMs: 1 }),
      ) as unknown as typeof fsStat,
      open: vi.fn(),
    });

    await expect(service.getMediaForReading(row.id)).resolves.toMatchObject({ size: 5 });
    expect(realpathSpy).toHaveBeenCalledWith(sourcePath);
    expect(realpathSpy).not.toHaveBeenCalledWith(normalizedPath);
  });

  it('throws ImagePathEscapeError for path outside library', async () => {
    const { albumIds } = createTestData();
    const now = new Date().toISOString();

    // Create an image with a path OUTSIDE the library root
    const outsidePath = join(tmpdir(), 'outside-test', 'escape.jpg');
    mkdirSync(join(tmpdir(), 'outside-test'), { recursive: true });
    await writeFile(outsidePath, Buffer.from('outside'));

    connection.db
      .insert(image)
      .values({
        albumId: albumIds[0]!,
        filename: 'escape.jpg',
        normalizedPath: normalizePath(outsidePath),
        size: 7,
        mtime: Math.floor(Date.now() / 1000),
        sortKey: createSortKey('escape.jpg'),
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const imgId = connection.db.select({ id: image.id }).from(image).get()!.id;
    const service = createGalleryService(connection.db);
    await expect(service.getImageForReading(imgId)).rejects.toThrow(ImagePathEscapeError);

    // Cleanup
    rm(join(tmpdir(), 'outside-test'), { recursive: true, force: true }).catch(() => undefined);
  });

  it('rejects a symlink that resolves outside the library', async () => {
    const { albumIds } = createTestData();
    const outsideDir = mkdtempSync(join(tmpdir(), 'albumvault-gallery-outside-'));
    const outsidePath = join(outsideDir, 'outside.jpg');
    const linkedDir = join(libraryPath, 'Alpha', 'linked-dir');
    const linkedPath = join(linkedDir, 'outside.jpg');
    await writeFile(outsidePath, 'outside');
    await symlink(outsideDir, linkedDir, 'junction');

    connection.db
      .insert(image)
      .values({
        albumId: albumIds[0]!,
        filename: 'linked-dir/outside.jpg',
        normalizedPath: normalizePath(linkedPath),
        size: 7,
        mtime: Date.now(),
        sortKey: createSortKey('linked.jpg'),
        status: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      .run();

    const imgId = connection.db.select({ id: image.id }).from(image).get()!.id;
    await expect(createGalleryService(connection.db).getImageForReading(imgId)).rejects.toThrow(
      ImagePathEscapeError,
    );
    await rm(outsideDir, { recursive: true, force: true });
  });
});

// ── API Integration Tests ───────────────────────────────────────

describe('Album & Image API', () => {
  let connection: DbConnection;
  let dataDir: string;
  let libraryPath: string;
  let albumId: number;
  let imageId: number;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'albumvault-api-gallery-db-'));
    libraryPath = mkdtempSync(join(tmpdir(), 'albumvault-api-gallery-root-'));
    connection = createConnection(dataDir);
    runMigrations(connection.db, resolve('drizzle/migrations'));

    // Setup library
    const normalizedLibPath = normalizePath(libraryPath);
    connection.db
      .insert(library)
      .values({
        name: 'API Test',
        path: normalizedLibPath,
        type: 'album',
        recursive: 1,
        enabled: 1,
        trashCapability: 'unknown',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      .run();

    const libId = connection.db.select({ id: library.id }).from(library).get()!.id;
    connection.db
      .insert(libraryRoot)
      .values({ libraryId: libId, normalizedPath: normalizedLibPath })
      .run();

    // Setup album
    const albumPath = join(libraryPath, 'TestAlbum');
    mkdirSync(albumPath, { recursive: true });

    connection.db
      .insert(album)
      .values({
        libraryId: libId,
        name: 'TestAlbum',
        normalizedPath: normalizePath(albumPath),
        sortKey: createSortKey('TestAlbum'),
        status: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      .run();

    albumId = connection.db.select({ id: album.id }).from(album).get()!.id;

    // Setup image
    const imgPath = join(albumPath, 'api-photo.jpg');
    writeFileSync(imgPath, Buffer.from('fake-image-data'));
    const imgStat = statSync(imgPath);

    connection.db
      .insert(image)
      .values({
        albumId,
        filename: 'api-photo.jpg',
        normalizedPath: normalizePath(imgPath),
        size: imgStat.size,
        mtime: Math.floor(imgStat.mtimeMs),
        sortKey: createSortKey('api-photo.jpg'),
        width: 800,
        height: 600,
        format: 'jpeg',
        status: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      .run();

    imageId = connection.db.select({ id: image.id }).from(image).get()!.id;

    // Update album count
    connection.db
      .update(album)
      .set({ imageCount: 1, coverImageId: imageId, updatedAt: new Date().toISOString() })
      .where(eq(album.id, albumId))
      .run();
  });

  afterEach(() => {
    try {
      connection.close();
    } catch {
      /* ok */
    }
    rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
    rm(libraryPath, { recursive: true, force: true }).catch(() => undefined);
  });

  it('GET /albums returns paginated list', async () => {
    const server = buildServer(testConfig, connection);
    const response = await server.inject({ method: 'GET', url: '/api/v1/albums' });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.items).toBeInstanceOf(Array);
    expect(body.items.length).toBe(1);
    expect(body.items[0]!.name).toBe('TestAlbum');
    expect(body.items[0]!.imageCount).toBe(1);
  });

  it('GET /albums rejects an invalid cursor as a validation error', async () => {
    const server = buildServer(testConfig, connection);
    const response = await server.inject({
      method: 'GET',
      url: '/api/v1/albums?cursor=invalid',
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('VALIDATION_ERROR');

    const coercedCursor = Buffer.from(JSON.stringify([1, null]), 'utf8').toString('base64url');
    const coerced = await server.inject({
      method: 'GET',
      url: `/api/v1/albums?cursor=${coercedCursor}`,
    });
    expect(coerced.statusCode).toBe(400);
  });

  it('GET /albums/:id returns album detail', async () => {
    const server = buildServer(testConfig, connection);
    const response = await server.inject({ method: 'GET', url: `/api/v1/albums/${albumId}` });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.name).toBe('TestAlbum');
    expect(body.imageCount).toBe(1);
    expect(body.libraryId).toBeGreaterThan(0);
    expect(body.status).toBe('active');
  });

  it('GET /albums/:id returns 404 for non-existent album', async () => {
    const server = buildServer(testConfig, connection);
    const response = await server.inject({ method: 'GET', url: '/api/v1/albums/999' });
    expect(response.statusCode).toBe(404);
  });

  it('GET /albums/:id/images returns paginated images', async () => {
    const server = buildServer(testConfig, connection);
    const response = await server.inject({
      method: 'GET',
      url: `/api/v1/albums/${albumId}/images`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.items).toBeInstanceOf(Array);
    expect(body.items.length).toBe(1);
    expect(body.items[0]!.filename).toBe('api-photo.jpg');
  });

  it('GET /images/:id returns image metadata', async () => {
    const server = buildServer(testConfig, connection);
    const response = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${imageId}`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.filename).toBe('api-photo.jpg');
    expect(body.width).toBe(800);
    expect(body.height).toBe(600);
    expect(body.format).toBe('jpeg');
    // Absolute path should not be exposed
    expect(body).not.toHaveProperty('normalizedPath');
  });

  it('favorites images, lists active favorites, and removes them when unfavorited', async () => {
    const server = buildServer(testConfig, connection);
    const sessionCookie = await loginRemoteTestClient(server);
    const token = sessionCookie.slice('albumvault_session='.length);
    const mobileHeaders = { authorization: `Bearer ${token}` };

    const initial = await server.inject({ method: 'GET', url: '/api/v1/favorites' });
    expect(initial.statusCode).toBe(200);
    expect(initial.json<{ items: unknown[] }>().items).toEqual([]);

    const favored = await server.inject({
      method: 'POST',
      url: `/api/v1/media/${imageId}/favorite`,
      remoteAddress: '192.168.1.20',
      headers: mobileHeaders,
      payload: { isFavorite: true },
    });
    expect(favored.statusCode).toBe(200);
    expect(favored.json()).toMatchObject({ id: imageId, mediaType: 'image', isFavorite: true });

    const favorites = await server.inject({ method: 'GET', url: '/api/v1/favorites?limit=20' });
    expect(favorites.statusCode).toBe(200);
    expect(favorites.json<{ items: { id: number; isFavorite: boolean }[] }>().items).toEqual([
      expect.objectContaining({ id: imageId, isFavorite: true }),
    ]);

    const unfavored = await server.inject({
      method: 'PATCH',
      url: `/api/v1/media/${imageId}/favorite`,
      remoteAddress: '192.168.1.20',
      headers: mobileHeaders,
      payload: { isFavorite: false },
    });
    expect(unfavored.statusCode).toBe(200);
    expect(unfavored.json()).toMatchObject({ id: imageId, isFavorite: false });
    expect((await server.inject({ method: 'GET', url: '/api/v1/favorites' })).json()).toEqual({
      items: [],
      nextCursor: null,
    });

    connection.db
      .update(image)
      .set({ isFavorite: 1, status: 'trashed', updatedAt: new Date().toISOString() })
      .where(eq(image.id, imageId))
      .run();
    expect((await server.inject({ method: 'GET', url: '/api/v1/favorites' })).json()).toEqual({
      items: [],
      nextCursor: null,
    });
    await server.close();
  });

  it('favorites an entire folder while preserving partial per-image favorites', async () => {
    const second = connection.db
      .insert(image)
      .values({
        albumId,
        filename: 'api-photo-2.jpg',
        normalizedPath: normalizePath(join(libraryPath, 'TestAlbum', 'api-photo-2.jpg')),
        size: 1,
        mtime: Date.now(),
        mediaType: 'image',
        sortKey: createSortKey('api-photo-2.jpg'),
        status: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      .returning()
      .get();
    const server = buildServer(testConfig, connection);
    const sessionCookie = await loginRemoteTestClient(server);
    const token = sessionCookie.slice('albumvault_session='.length);
    const mobile = {
      remoteAddress: '192.168.1.20',
      headers: { authorization: `Bearer ${token}` },
    };

    const favored = await server.inject({
      ...mobile,
      method: 'POST',
      url: `/api/v1/folders/${String(albumId)}/favorite`,
      payload: { isFavorite: true },
    });
    expect(favored.statusCode).toBe(200);
    expect(favored.json()).toEqual({
      folderId: albumId,
      totalImages: 2,
      favoriteImages: 2,
      allFavorited: true,
    });

    const grouped = await server.inject({
      ...mobile,
      method: 'GET',
      url: `/api/v1/favorites?folderId=${String(albumId)}&limit=20`,
    });
    expect(grouped.statusCode).toBe(200);
    expect(
      grouped
        .json<{ items: { id: number }[] }>()
        .items.map(({ id }) => id)
        .sort((left, right) => left - right),
    ).toEqual([imageId, second.id].sort((left, right) => left - right));

    const partial = await server.inject({
      ...mobile,
      method: 'PATCH',
      url: `/api/v1/media/${String(second.id)}/favorite`,
      payload: { isFavorite: false },
    });
    expect(partial.statusCode).toBe(200);
    expect(
      (
        await server.inject({
          ...mobile,
          method: 'GET',
          url: `/api/v1/folders/${String(albumId)}/favorite`,
        })
      ).json(),
    ).toEqual({
      folderId: albumId,
      totalImages: 2,
      favoriteImages: 1,
      allFavorited: false,
    });
    expect(
      (
        await server.inject({
          ...mobile,
          method: 'GET',
          url: `/api/v1/favorites?folderId=${String(albumId)}&limit=20`,
        })
      ).json<{ items: { id: number }[] }>().items.map(({ id }) => id),
    ).toEqual([imageId]);
    await server.close();
  });

  it('rejects favorite updates for videos', async () => {
    const video = connection.db
      .insert(image)
      .values({
        albumId,
        filename: 'favorite-not-allowed.mp4',
        normalizedPath: normalizePath(join(libraryPath, 'TestAlbum', 'favorite-not-allowed.mp4')),
        size: 1,
        mtime: Date.now(),
        mediaType: 'video',
        sortKey: createSortKey('favorite-not-allowed.mp4'),
        status: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      .returning()
      .get();
    const server = buildServer(testConfig, connection);
    const response = await server.inject({
      method: 'PATCH',
      url: `/api/v1/media/${video.id}/favorite`,
      payload: { isFavorite: true },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(connection.db.select().from(image).where(eq(image.id, video.id)).get()?.isFavorite).toBe(0);
    await server.close();
  });

  it('serves video metadata and byte ranges without exposing paths', async () => {
    const videoPath = join(libraryPath, 'TestAlbum', 'clip.mp4');
    writeFileSync(videoPath, Buffer.from('0123456789'));
    const video = connection.db
      .insert(image)
      .values({
        albumId,
        filename: 'clip.mp4',
        normalizedPath: normalizePath(videoPath),
        size: 10,
        mtime: Date.now(),
        mediaType: 'video',
        durationMs: 8765,
        sortKey: createSortKey('clip.mp4'),
        status: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      .returning()
      .get();
    const server = buildServer(testConfig, connection);

    const meta = await server.inject({ method: 'GET', url: `/api/v1/media/${video.id}` });
    expect(meta.statusCode).toBe(200);
    expect(meta.json()).toMatchObject({
      id: video.id,
      filename: 'clip.mp4',
      mediaType: 'video',
      durationMs: 8765,
    });
    expect(meta.body).not.toContain(normalizePath(videoPath));

    const legacyImages = await server.inject({
      method: 'GET',
      url: `/api/v1/albums/${albumId}/images`,
    });
    expect(legacyImages.statusCode).toBe(200);
    const legacyImageBody = legacyImages.json<{ items: { filename: string }[] }>();
    expect(legacyImageBody.items.map((item) => item.filename)).toEqual(['api-photo.jpg']);

    const partial = await server.inject({
      method: 'GET',
      url: `/api/v1/media/${video.id}/original`,
      headers: { range: 'bytes=2-5' },
    });
    expect(partial.statusCode).toBe(206);
    expect(partial.headers['content-type']).toBe('video/mp4');
    expect(partial.headers['content-range']).toBe('bytes 2-5/10');
    expect(partial.rawPayload.toString()).toBe('2345');

    const invalid = await server.inject({
      method: 'GET',
      url: `/api/v1/media/${video.id}/original`,
      headers: { range: 'bytes=10-' },
    });
    expect(invalid.statusCode).toBe(416);
    expect(invalid.headers['content-range']).toBe('bytes */10');

    const legacyMeta = await server.inject({ method: 'GET', url: `/api/v1/images/${video.id}` });
    expect(legacyMeta.statusCode).toBe(404);
    const legacyOriginal = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${video.id}/original`,
    });
    expect(legacyOriginal.statusCode).toBe(404);
    await server.close();
  });

  it('GET /images/:id/original streams the file', async () => {
    const server = buildServer(testConfig, connection);
    const response = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${imageId}/original`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('image/jpeg');
    expect(response.headers['accept-ranges']).toBe('bytes');
    expect(response.headers['etag']).toBeTruthy();
    expect(response.headers['last-modified']).toBeTruthy();
    expect(response.rawPayload.length).toBeGreaterThan(0);
  });

  it('GET /images/:id/original returns 304 with matching ETag', async () => {
    const server = buildServer(testConfig, connection);
    const first = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${imageId}/original`,
    });
    const etag = first.headers['etag'];

    const second = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${imageId}/original`,
      headers: { 'if-none-match': String(etag) },
    });
    expect(second.statusCode).toBe(304);
    expect(second.headers['etag']).toBe(etag);
    expect(second.headers['last-modified']).toBeTruthy();
  });

  it('gives If-None-Match precedence over If-Modified-Since', async () => {
    const server = buildServer(testConfig, connection);
    const response = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${imageId}/original`,
      headers: {
        'if-none-match': '"not-the-current-etag"',
        'if-modified-since': new Date(Date.now() + 60_000).toUTCString(),
      },
    });
    expect(response.statusCode).toBe(200);
  });

  it('GET /images/:id/original returns 206 for Range request', async () => {
    const server = buildServer(testConfig, connection);
    const response = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${imageId}/original`,
      headers: { range: 'bytes=0-4' },
    });
    expect(response.statusCode).toBe(206);
    expect(response.headers['content-range']).toContain('bytes 0-4/');
    expect(response.rawPayload.length).toBe(5);
  });

  it('supports suffix ranges and rejects empty ranges', async () => {
    const server = buildServer(testConfig, connection);
    const suffix = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${imageId}/original`,
      headers: { range: 'bytes=-4' },
    });
    expect(suffix.statusCode).toBe(206);
    expect(suffix.rawPayload.toString()).toBe('data');

    const empty = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${imageId}/original`,
      headers: { range: 'bytes=-' },
    });
    expect(empty.statusCode).toBe(416);
  });

  it('uses live source metadata for validators and ranges', async () => {
    const server = buildServer(testConfig, connection);
    const first = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${imageId}/original`,
    });
    const sourcePath = join(libraryPath, 'TestAlbum', 'api-photo.jpg');
    await writeFile(sourcePath, 'updated-image-content');

    const second = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${imageId}/original`,
      headers: { range: 'bytes=0-6' },
    });
    expect(second.statusCode).toBe(206);
    expect(second.headers.etag).not.toBe(first.headers.etag);
    expect(second.headers['content-range']).toBe('bytes 0-6/21');
    expect(second.rawPayload.toString()).toBe('updated');
  });

  it('GET /images/:id/original returns 403 for trashed image', async () => {
    // Set image to trashed
    connection.db
      .update(image)
      .set({ status: 'trashed', updatedAt: new Date().toISOString() })
      .where(eq(image.id, imageId))
      .run();

    const server = buildServer(testConfig, connection);
    const response = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${imageId}/original`,
    });
    expect(response.statusCode).toBe(403);

    const thumbnailResponse = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${imageId}/thumbnail`,
    });
    expect(thumbnailResponse.statusCode).toBe(403);
  });

  it('GET /images/:id/original returns 404 for missing image', async () => {
    const server = buildServer(testConfig, connection);
    const response = await server.inject({
      method: 'GET',
      url: '/api/v1/images/999/original',
    });
    expect(response.statusCode).toBe(404);
  });

  it('returns SOURCE_MISSING when the indexed source file disappeared', async () => {
    await unlink(join(libraryPath, 'TestAlbum', 'api-photo.jpg'));
    const server = buildServer(testConfig, connection);
    const response = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${imageId}/original`,
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('SOURCE_MISSING');
  });

  it('rejects path escape without exposing the absolute path', async () => {
    const outsideDir = mkdtempSync(join(tmpdir(), 'albumvault-api-outside-'));
    const outsidePath = join(outsideDir, 'escape.jpg');
    await writeFile(outsidePath, 'escape');
    connection.db
      .update(image)
      .set({ normalizedPath: normalizePath(outsidePath) })
      .where(eq(image.id, imageId))
      .run();

    const server = buildServer(testConfig, connection);
    const response = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${imageId}/original`,
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().code).toBe('PATH_OUTSIDE_LIBRARY');
    expect(response.body).not.toContain(outsidePath);

    const thumbnailResponse = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${imageId}/thumbnail`,
    });
    expect(thumbnailResponse.statusCode).toBe(403);
    expect(thumbnailResponse.json().code).toBe('PATH_OUTSIDE_LIBRARY');
    expect(thumbnailResponse.body).not.toContain(outsidePath);
    await rm(outsideDir, { recursive: true, force: true });
  });
});
