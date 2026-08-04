import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve, win32 } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { createConnection, runMigrations, type DbConnection } from '@albumvault/db';
import { deletionAudit } from '@albumvault/db/schema';
import type { AppConfig } from '@albumvault/config';
import type { TrashService } from './trash.js';
import { buildServer } from './app.js';

describe('M1 end-to-end acceptance', () => {
  const cleanupPaths: string[] = [];
  let connection: DbConnection | undefined;

  afterEach(async () => {
    connection?.close();
    connection = undefined;
    await Promise.all(
      cleanupPaths.splice(0).map((path) => rm(path, { recursive: true, force: true })),
    );
  });

  it.each([
    ['sourcePath', 'C:/private/library/photo.jpg'],
    ['FILEPATH', 'D:/private/data/cache.jpg'],
    ['RoOtPaTh', 'E:/private/trash/item.jpg'],
    ['value', 'F:/other/private/item.jpg'],
    ['value', 'file:///C:/private/library/photo.jpg'],
  ])('private-path assertion rejects %s and multiple private roots', (key, leakedPath) => {
    expect(() => {
      assertNoPrivatePaths(
        { [key]: leakedPath },
        ['C:/private/library', 'D:/private/data', 'E:/private/trash'],
        'raw trash reason',
      );
    }).toThrow(/Private path/);
  });

  it('private-path assertion rejects the raw trash reason', () => {
    expect(() => {
      assertNoPrivatePaths(
        { message: 'raw trash reason: probe details' },
        ['C:/private/library'],
        'raw trash reason',
      );
    }).toThrow(/Private trash reason/);
  });

  it('private-path assertion allows public URLs and opaque cursors', () => {
    expect(() => {
      assertNoPrivatePaths(
        {
          thumbnailUrl: 'https://localhost/api/v1/media/1/thumbnail',
          cursor: 'WyJzb3J0LWtleSIsMV0',
        },
        ['C:/private/library'],
        'raw trash reason',
      );
    }).not.toThrow();
  });

  it('creates, scans, lists, thumbnails, streams, and trashes a temporary library', async () => {
    const timings: Record<string, number> = {};
    const dataDir = await trackedTempDir('albumvault-m1-data-');
    const libraryRoot = await trackedTempDir('albumvault-m1-library-');
    const trashRoot = await trackedTempDir('albumvault-m1-trash-');
    const albumPath = join(libraryRoot, 'Album-001');
    await mkdir(albumPath);
    await Promise.all([
      writeFile(join(albumPath, '1.jpg'), await imageBuffer(640, 480, '#b45309')),
      writeFile(join(albumPath, '2.jpg'), await imageBuffer(480, 640, '#1d4ed8')),
    ]);

    connection = createConnection(dataDir);
    runMigrations(connection.db, resolve('drizzle/migrations'));
    let trashSequence = 0;
    const trashService: TrashService = {
      async moveToTrash(sourcePath) {
        trashSequence += 1;
        await rename(
          sourcePath,
          join(trashRoot, `${String(trashSequence)}-${basename(sourcePath)}`),
        );
      },
    };
    const config: AppConfig = {
      port: 3000,
      host: '127.0.0.1',
      dataDir,
      logLevel: 'silent',
      scanConcurrencyPerDisk: 2,
    };
    const server = buildServer(config, connection, { trashService });

    try {
      const created = await server.inject({
        method: 'POST',
        url: '/api/v1/libraries',
        payload: { name: 'M1 Test Library', type: 'album', roots: [libraryRoot] },
      });
      expect(created.statusCode).toBe(201);
      const libraryId = created.json<{ id: number }>().id;

      const scanStartedAt = performance.now();
      const started = await server.inject({
        method: 'POST',
        url: '/api/v1/scan-jobs',
        payload: { libraryId },
      });
      expect(started.statusCode).toBe(202);
      const job = await waitForScan(server, started.json<{ id: number }>().id);
      timings.scanMs = performance.now() - scanStartedAt;
      expect(job).toMatchObject({ status: 'completed', totalFiles: 2, scannedFiles: 2 });

      const paginationStartedAt = performance.now();
      const albumsResponse = await server.inject({ method: 'GET', url: '/api/v1/albums' });
      timings.paginationMs = performance.now() - paginationStartedAt;
      expect(albumsResponse.statusCode).toBe(200);
      const albums = albumsResponse.json<{
        items: { id: number; name: string; imageCount: number; coverImageId: number }[];
      }>();
      expect(albums.items).toHaveLength(1);
      expect(albums.items[0]).toMatchObject({ name: 'Album-001', imageCount: 2 });

      const firstAlbum = albums.items[0];
      if (!firstAlbum) throw new Error('Expected one indexed album');
      const albumId = firstAlbum.id;
      const imagesResponse = await server.inject({
        method: 'GET',
        url: `/api/v1/albums/${String(albumId)}/images?limit=1`,
      });
      expect(imagesResponse.statusCode).toBe(200);
      const firstPage = imagesResponse.json<{
        items: { id: number; filename: string }[];
        nextCursor: string | null;
      }>();
      expect(firstPage.items).toHaveLength(1);
      expect(firstPage.nextCursor).toEqual(expect.any(String));
      const firstImage = firstPage.items[0];
      if (!firstImage) throw new Error('Expected one indexed image');
      const imageId = firstImage.id;

      const thumbnailStartedAt = performance.now();
      const thumbnail = await server.inject({
        method: 'GET',
        url: `/api/v1/images/${String(imageId)}/thumbnail`,
      });
      timings.thumbnailMs = performance.now() - thumbnailStartedAt;
      expect(thumbnail.statusCode).toBe(200);
      expect(thumbnail.headers['content-type']).toContain('image/jpeg');
      expect(thumbnail.rawPayload.length).toBeGreaterThan(0);

      const originalStartedAt = performance.now();
      const original = await server.inject({
        method: 'GET',
        url: `/api/v1/images/${String(imageId)}/original`,
        headers: { range: 'bytes=0-31' },
      });
      timings.originalRangeMs = performance.now() - originalStartedAt;
      expect(original.statusCode).toBe(206);
      expect(original.rawPayload).toHaveLength(32);

      const deletedImage = await server.inject({
        method: 'DELETE',
        url: `/api/v1/images/${String(imageId)}`,
      });
      expect(deletedImage.statusCode).toBe(200);
      expect(deletedImage.json()).toMatchObject({ status: 'trashed' });

      const deletedAlbum = await server.inject({
        method: 'DELETE',
        url: `/api/v1/albums/${String(albumId)}`,
      });
      expect(deletedAlbum.statusCode).toBe(200);
      expect(deletedAlbum.json()).toMatchObject({ status: 'trashed' });
      expect(connection.db.select().from(deletionAudit).all()).toHaveLength(2);
      expect(timings.scanMs).toBeLessThan(10_000);
      expect(timings.paginationMs).toBeLessThan(2_000);
      expect(timings.thumbnailMs).toBeLessThan(5_000);
      expect(timings.originalRangeMs).toBeLessThan(2_000);
      if (process.env.M1_REPORT_PERFORMANCE === '1') {
        process.stdout.write(`M1_PERFORMANCE ${JSON.stringify(timings)}\n`);
      }
    } finally {
      await server.close();
    }
  });

  it('preserves three directory levels and rejects deletion of a non-leaf folder', async () => {
    const dataDir = await trackedTempDir('albumvault-hierarchy-data-');
    const libraryRoot = await trackedTempDir('albumvault-hierarchy-library-');
    const trashRoot = await trackedTempDir('albumvault-hierarchy-trash-');
    await Promise.all([
      mkdir(join(libraryRoot, 'A', '1'), { recursive: true }),
      mkdir(join(libraryRoot, 'A', '2', 'child'), { recursive: true }),
      mkdir(join(libraryRoot, 'Empty'), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(libraryRoot, 'A', '1', '01.jpg'), await imageBuffer(80, 60, '#991b1b')),
      writeFile(join(libraryRoot, 'A', '1', '02.jpg'), await imageBuffer(60, 80, '#1d4ed8')),
      writeFile(
        join(libraryRoot, 'A', '2', 'child', '01.jpg'),
        await imageBuffer(90, 70, '#15803d'),
      ),
      writeFile(join(libraryRoot, 'A', 'direct.jpg'), await imageBuffer(70, 90, '#a16207')),
    ]);

    connection = createConnection(dataDir);
    runMigrations(connection.db, resolve('drizzle/migrations'));
    const movedPaths: string[] = [];
    const server = buildServer(
      {
        port: 3000,
        host: '127.0.0.1',
        dataDir,
        logLevel: 'silent',
        scanConcurrencyPerDisk: 2,
      },
      connection,
      {
        trashService: {
          async moveToTrash(sourcePath) {
            movedPaths.push(sourcePath);
            await rename(
              sourcePath,
              join(trashRoot, `${String(movedPaths.length)}-${basename(sourcePath)}`),
            );
          },
        },
      },
    );

    try {
      const created = await server.inject({
        method: 'POST',
        url: '/api/v1/libraries',
        payload: { name: 'Hierarchy', type: 'album', roots: [libraryRoot] },
      });
      const libraryId = created.json<{ id: number }>().id;
      const trashProbeCalls = movedPaths.length;
      const started = await server.inject({
        method: 'POST',
        url: '/api/v1/scan-jobs',
        payload: { libraryId },
      });
      expect(await waitForScan(server, started.json<{ id: number }>().id)).toMatchObject({
        status: 'completed',
        totalFiles: 4,
      });

      const roots = await server.inject({
        method: 'GET',
        url: `/api/v1/libraries/${String(libraryId)}/roots`,
      });
      const rootId = roots.json<{ items: { id: number }[] }>().items[0]?.id;
      if (!rootId) throw new Error('Expected a browse root');
      const rootFolders = await server.inject({
        method: 'GET',
        url: `/api/v1/library-roots/${String(rootId)}/folders`,
      });
      const topLevel = rootFolders.json<{ items: { id: number; name: string }[] }>().items;
      expect(topLevel.map((item) => item.name)).toEqual(['A']);
      const folderA = topLevel.find((item) => item.name === 'A');
      if (!folderA) throw new Error('Expected folder A');

      const children = await server.inject({
        method: 'GET',
        url: `/api/v1/folders/${String(folderA.id)}/children`,
      });
      const childFolders = children.json<{ items: { id: number; name: string }[] }>().items;
      expect(childFolders.map((item) => item.name)).toEqual(['1', '2']);
      const directImages = await server.inject({
        method: 'GET',
        url: `/api/v1/folders/${String(folderA.id)}/images`,
      });
      expect(directImages.json<{ items: { filename: string }[] }>().items).toEqual([
        expect.objectContaining({ filename: 'direct.jpg' }),
      ]);

      const rejected = await server.inject({
        method: 'DELETE',
        url: `/api/v1/albums/${String(folderA.id)}`,
      });
      expect(rejected.statusCode).toBe(409);
      expect(rejected.json()).toMatchObject({ code: 'FOLDER_NOT_LEAF' });
      expect(movedPaths).toHaveLength(trashProbeCalls);

      const folder1 = childFolders.find((item) => item.name === '1');
      if (!folder1) throw new Error('Expected folder 1');
      const deletedLeaf = await server.inject({
        method: 'DELETE',
        url: `/api/v1/albums/${String(folder1.id)}`,
      });
      expect(deletedLeaf.statusCode).toBe(200);
      expect(movedPaths).toHaveLength(trashProbeCalls + 1);
    } finally {
      await server.close();
    }
  });

  it('browses mixed media without exposing empty subtrees or private storage details', async () => {
    const dataDir = await trackedTempDir('albumvault-mixed-data-');
    const libraryRoot = await trackedTempDir('albumvault-mixed-library-');
    const trashRoot = await trackedTempDir('albumvault-mixed-trash-');
    const mixedPath = join(libraryRoot, 'Mixed');
    const emptyPath = join(libraryRoot, 'Empty');
    await Promise.all([
      mkdir(join(mixedPath, 'Empty-child'), { recursive: true }),
      mkdir(join(emptyPath, 'Nested-empty'), { recursive: true }),
    ]);
    const videoBytes = Buffer.from('album-vault-range-video');
    await Promise.all([
      writeFile(join(mixedPath, 'cover.jpg'), await imageBuffer(80, 60, '#0f766e')),
      writeFile(join(mixedPath, 'clip.mp4'), videoBytes),
    ]);

    connection = createConnection(dataDir);
    runMigrations(connection.db, resolve('drizzle/migrations'));
    const rawTrashReason = `probe failed at ${libraryRoot}`;
    const server = buildServer(
      {
        port: 3000,
        host: '127.0.0.1',
        dataDir,
        logLevel: 'silent',
        scanConcurrencyPerDisk: 2,
      },
      connection,
      {
        trashService: {
          moveToTrash(sourcePath) {
            return Promise.reject(new Error(`${rawTrashReason}: ${sourcePath}`));
          },
        },
      },
    );

    try {
      const created = await server.inject({
        method: 'POST',
        url: '/api/v1/libraries',
        payload: {
          name: 'Mixed Media',
          type: 'album',
          roots: [libraryRoot],
          scanVideos: true,
        },
      });
      expect(created.statusCode).toBe(201);
      const libraryId = created.json<{ id: number }>().id;

      const started = await server.inject({
        method: 'POST',
        url: '/api/v1/scan-jobs',
        payload: { libraryId },
      });
      expect(started.statusCode).toBe(202);
      expect(await waitForScan(server, started.json<{ id: number }>().id)).toMatchObject({
        status: 'completed',
        totalFiles: 2,
        imageFiles: 1,
        videoFiles: 1,
      });

      const libraries = await server.inject({
        method: 'GET',
        url: '/api/v1/browse/libraries',
      });
      expect(libraries.statusCode).toBe(200);
      expect(libraries.json()).toMatchObject({
        items: [
          {
            id: libraryId,
            name: 'Mixed Media',
            imageCount: 1,
            videoCount: 1,
            mediaCount: 2,
            coverMediaType: 'image',
          },
        ],
      });
      assertNoPrivatePaths(libraries.json(), [libraryRoot, dataDir, trashRoot], rawTrashReason);

      const topFolders = await server.inject({
        method: 'GET',
        url: `/api/v1/libraries/${String(libraryId)}/top-folders`,
      });
      expect(topFolders.statusCode).toBe(200);
      const topFolderPage = topFolders.json<{
        items: { id: number; name: string; mediaCount: number }[];
      }>();
      expect(topFolderPage.items).toEqual([
        expect.objectContaining({ name: 'Mixed', mediaCount: 2 }),
      ]);
      assertNoPrivatePaths(topFolderPage, [libraryRoot, dataDir, trashRoot], rawTrashReason);

      const mixedFolder = topFolderPage.items[0];
      if (!mixedFolder) throw new Error('Expected the mixed-media top folder');
      const children = await server.inject({
        method: 'GET',
        url: `/api/v1/folders/${String(mixedFolder.id)}/children`,
      });
      expect(children.statusCode).toBe(200);
      expect(children.json<{ items: unknown[] }>().items).toEqual([]);

      const media = await server.inject({
        method: 'GET',
        url: `/api/v1/folders/${String(mixedFolder.id)}/media`,
      });
      expect(media.statusCode).toBe(200);
      const mediaPage = media.json<{
        items: { id: number; filename: string; mediaType: 'image' | 'video' }[];
      }>();
      expect(mediaPage.items).toEqual([
        expect.objectContaining({ filename: 'cover.jpg', mediaType: 'image' }),
        expect.objectContaining({ filename: 'clip.mp4', mediaType: 'video' }),
      ]);
      assertNoPrivatePaths(mediaPage, [libraryRoot, dataDir, trashRoot], rawTrashReason);

      const video = mediaPage.items.find((item) => item.mediaType === 'video');
      if (!video) throw new Error('Expected one indexed video');
      const videoMetadata = await server.inject({
        method: 'GET',
        url: `/api/v1/media/${String(video.id)}`,
      });
      expect(videoMetadata.statusCode).toBe(200);
      expect(videoMetadata.json()).toMatchObject({
        id: video.id,
        filename: 'clip.mp4',
        mediaType: 'video',
        canTrash: false,
      });
      assertNoPrivatePaths(videoMetadata.json(), [libraryRoot, dataDir, trashRoot], rawTrashReason);

      const range = await server.inject({
        method: 'GET',
        url: `/api/v1/media/${String(video.id)}/original`,
        headers: { range: 'bytes=0-4' },
      });
      expect(range.statusCode).toBe(206);
      expect(range.headers['accept-ranges']).toBe('bytes');
      expect(range.headers['content-range']).toBe(`bytes 0-4/${String(videoBytes.length)}`);
      expect(range.rawPayload).toEqual(videoBytes.subarray(0, 5));
    } finally {
      await server.close();
    }
  });

  async function trackedTempDir(prefix: string): Promise<string> {
    const path = await mkdtemp(join(tmpdir(), prefix));
    cleanupPaths.push(path);
    return path;
  }
});

async function imageBuffer(width: number, height: number, background: string): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background } })
    .jpeg()
    .toBuffer();
}

async function waitForScan(
  server: ReturnType<typeof buildServer>,
  id: number,
): Promise<{
  status: string;
  totalFiles: number;
  scannedFiles: number;
  imageFiles: number;
  videoFiles: number;
}> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const response = await server.inject({
      method: 'GET',
      url: `/api/v1/scan-jobs/${String(id)}`,
    });
    const job = response.json<{
      status: string;
      totalFiles: number;
      scannedFiles: number;
      imageFiles: number;
      videoFiles: number;
    }>();
    if (job.status === 'completed' || job.status === 'failed') return job;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
  }
  throw new Error(`Scan job ${String(id)} did not finish`);
}

function assertNoPrivatePaths(
  value: unknown,
  privateRoots: readonly string[],
  rawTrashReason: string,
): void {
  const normalizedRoots = privateRoots.map(normalizePrivatePath);

  function visit(item: unknown): void {
    if (typeof item === 'string') {
      if (item.includes(rawTrashReason)) {
        throw new Error('Private trash reason leaked into public payload');
      }
      if (isPublicUrl(item)) return;

      const normalized = normalizePrivatePath(item);
      const belongsToPrivateRoot = normalizedRoots.some(
        (root) =>
          normalized === root || normalized.startsWith(`${root}/`) || normalized.includes(root),
      );
      if (isAbsolute(item) || win32.isAbsolute(item) || belongsToPrivateRoot) {
        throw new Error(`Private path leaked into public payload: ${item}`);
      }
      return;
    }
    if (Array.isArray(item)) {
      for (const child of item) visit(child);
      return;
    }
    if (item === null || typeof item !== 'object') return;

    for (const [key, child] of Object.entries(item)) {
      const normalizedKey = key.toLowerCase();
      if (
        normalizedKey.endsWith('path') ||
        ['root', 'roots', 'directory', 'directories'].includes(normalizedKey)
      ) {
        throw new Error(`Private path field leaked into public payload: ${key}`);
      }
      visit(child);
    }
  }

  visit(value);
}

function normalizePrivatePath(value: string): string {
  return value.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
}

function isPublicUrl(value: string): boolean {
  return /^https?:\/\//i.test(value) || value.startsWith('/api/');
}
