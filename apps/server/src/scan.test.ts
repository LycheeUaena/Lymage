import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import type { Dirent } from 'node:fs';
import { mkdir, open, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { eq, type DbConnection, createConnection, runMigrations } from '@albumvault/db';
import { album, image, library, libraryRoot, scanJob } from '@albumvault/db/schema';
import type { AppConfig } from '@albumvault/config';
import type { ScanJob } from '@albumvault/contracts';
import { buildServer } from './app.js';
import { normalizePath } from './path.js';
import {
  createScanService,
  DiskScheduler,
  readStableDirectoryEntries,
  ScanJobNotFoundError,
} from './scan.js';
import { createSortKey, isImageFile, shouldSkipPath } from './sort.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open), stat: vi.fn(actual.stat) };
});

const actualFsPromises =
  await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

describe('scan utilities', () => {
  it('creates natural keys that put 2 before 10', () => {
    expect(['10.jpg', '2.jpg'].map(createSortKey).sort()).toEqual([
      '0000000002.jpg',
      '0000000010.jpg',
    ]);
    expect(createSortKey('page 1 of 3.png')).toBe('page 0000000001 of 0000000003.png');
  });

  it('matches image extensions without case sensitivity', () => {
    expect(isImageFile('photo.JPG')).toBe(true);
    expect(isImageFile('photo.WebP')).toBe(true);
    expect(isImageFile('notes.txt')).toBe(false);
  });

  it('skips hidden, temporary, and operating-system paths', () => {
    expect(shouldSkipPath('.hidden.jpg')).toBe(true);
    expect(shouldSkipPath('cache.TMP')).toBe(true);
    expect(shouldSkipPath('$RECYCLE.BIN')).toBe(true);
    expect(shouldSkipPath('System Volume Information')).toBe(true);
    expect(shouldSkipPath('Album')).toBe(false);
  });

  it('limits work sharing a physical disk key', async () => {
    const scheduler = new DiskScheduler(1);
    const releaseFirst = await scheduler.acquire(['disk-a']);
    let secondAcquired = false;
    const second = scheduler.acquire(['disk-a']).then((release) => {
      secondAcquired = true;
      return release;
    });

    await Promise.resolve();
    expect(secondAcquired).toBe(false);
    releaseFirst();
    const releaseSecond = await second;
    expect(secondAcquired).toBe(true);
    releaseSecond();
  });

  it('reads normal directories once and merges unstable duplicate CloudDrive batches', async () => {
    const entry = (name: string) => ({ name }) as Dirent;
    const stableRead = vi.fn(() => Promise.resolve([entry('a.jpg'), entry('b.jpg')]));
    await expect(readStableDirectoryEntries('stable', stableRead)).resolves.toHaveLength(2);
    expect(stableRead).toHaveBeenCalledTimes(1);

    const batches = [
      [entry('a.jpg')],
      [entry('a.jpg'), entry('b.jpg')],
      [entry('b.jpg'), entry('c.jpg')],
      [entry('a.jpg'), entry('b.jpg'), entry('c.jpg')],
      [entry('a.jpg'), entry('b.jpg'), entry('c.jpg')],
    ];
    const unstableRead = vi.fn(() => Promise.resolve(batches.shift() ?? []));

    const entries = await readStableDirectoryEntries('//clouddrive/115open/photos', unstableRead);

    expect(entries.map(({ name }) => name).sort()).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
    expect(unstableRead).toHaveBeenCalledTimes(5);
  });
});

describe('ScanService', () => {
  let connection: DbConnection;
  let dataDir: string;
  let libraryPath: string;
  let additionalPaths: string[];

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'albumvault-scan-db-'));
    libraryPath = mkdtempSync(join(tmpdir(), 'albumvault-scan-root-'));
    additionalPaths = [];
    vi.mocked(open).mockClear();
    vi.mocked(stat).mockRestore();
    connection = createConnection(dataDir);
    runMigrations(connection.db, resolve('drizzle/migrations'));
  });

  afterEach(async () => {
    connection.close();
    await Promise.all([
      rm(dataDir, { recursive: true, force: true }),
      rm(libraryPath, { recursive: true, force: true }),
      ...additionalPaths.map((path) => rm(path, { recursive: true, force: true })),
    ]);
  });

  function createTestLibrary(excludePatterns: string[] = [], scanVideos = false): number {
    const now = new Date().toISOString();
    const created = connection.db
      .insert(library)
      .values({
        name: 'Test library',
        path: libraryPath,
        type: 'album',
        scanVideos: scanVideos ? 1 : 0,
        excludePatterns: JSON.stringify(excludePatterns),
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    connection.db
      .insert(libraryRoot)
      .values({ libraryId: created.id, normalizedPath: libraryPath })
      .run();
    return created.id;
  }

  async function waitForTerminal(service: ReturnType<typeof createScanService>, id: number) {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const job = await service.getScanJob(id);
      if (job.status === 'completed' || job.status === 'failed') return job;
      await new Promise((resolveWait) => setTimeout(resolveWait, 10));
    }
    throw new Error(`Scan job ${String(id)} did not finish`);
  }

  async function scan(service: ReturnType<typeof createScanService>, libraryId: number) {
    return waitForTerminal(service, (await service.createScanJob(libraryId)).id);
  }

  it('indexes direct albums, recursive images, natural cover, and exclusion rules', async () => {
    const albumPath = join(libraryPath, 'Album 1');
    const nestedPath = join(albumPath, 'nested');
    await mkdir(nestedPath, { recursive: true });
    await writeFile(join(albumPath, '10.jpg'), 'ten');
    await writeFile(join(albumPath, '2.JPG'), 'two');
    await writeFile(join(nestedPath, '3.png'), 'three');
    await writeFile(join(nestedPath, 'excluded.jpg'), 'excluded');
    await writeFile(join(albumPath, '.hidden.jpg'), 'hidden');
    await writeFile(join(albumPath, 'notes.txt'), 'notes');

    const libraryId = createTestLibrary(['**/excluded.jpg']);
    const service = createScanService(connection.db, { batchSize: 2 });
    const job = await scan(service, libraryId);

    expect(job).toMatchObject({
      status: 'completed',
      totalFiles: 3,
      scannedFiles: 3,
      errorCount: 0,
    });
    const indexedAlbum = connection.db
      .select()
      .from(album)
      .where(eq(album.libraryId, libraryId))
      .get();
    expect(indexedAlbum).toMatchObject({
      name: 'Album 1',
      directImageCount: 2,
      imageCount: 3,
      childFolderCount: 1,
      status: 'active',
    });
    if (!indexedAlbum) throw new Error('Expected indexed album');

    const indexedImages = connection.db
      .select()
      .from(image)
      .where(eq(image.albumId, indexedAlbum.id))
      .all();
    expect(indexedImages.map((item) => item.filename).sort()).toEqual(['10.jpg', '2.JPG']);
    expect(indexedAlbum.coverImageId).toBe(
      indexedImages.find((item) => item.filename === '2.JPG')?.id,
    );
    const nestedAlbum = connection.db
      .select()
      .from(album)
      .where(eq(album.normalizedPath, normalizePath(nestedPath)))
      .get();
    expect(nestedAlbum).toMatchObject({
      parentId: indexedAlbum.id,
      directImageCount: 1,
      imageCount: 1,
    });
  });

  it('preserves the source path casing used by case-sensitive mounted filesystems', async () => {
    const albumPath = join(libraryPath, 'MixedCaseAlbum');
    const sourcePath = join(albumPath, 'Photo.JPG');
    await mkdir(albumPath);
    await writeFile(sourcePath, 'image');

    const libraryId = createTestLibrary();
    await scan(createScanService(connection.db), libraryId);

    const indexed = connection.db.select().from(image).get();
    expect(indexed).toMatchObject({
      filename: 'Photo.JPG',
      normalizedPath: normalizePath(sourcePath),
      sourcePath,
    });
  });

  it('preserves every directory level and assigns images to their real parent', async () => {
    const folderA = join(libraryPath, 'A');
    const folder1 = join(folderA, '1');
    const folder2 = join(folderA, '2');
    const child = join(folder2, 'child');
    const empty = join(libraryPath, 'Empty');
    await Promise.all([
      mkdir(folder1, { recursive: true }),
      mkdir(child, { recursive: true }),
      mkdir(empty, { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(folder1, '01.jpg'), 'one'),
      writeFile(join(folder1, '02.jpg'), 'two'),
      writeFile(join(child, '01.jpg'), 'child'),
      writeFile(join(folderA, 'direct.jpg'), 'direct'),
    ]);

    const libraryId = createTestLibrary();
    const service = createScanService(connection.db);
    const job = await scan(service, libraryId);
    expect(job).toMatchObject({ status: 'completed', totalFiles: 4, scannedFiles: 4 });

    const root = connection.db
      .select()
      .from(libraryRoot)
      .where(eq(libraryRoot.libraryId, libraryId))
      .get();
    if (!root) throw new Error('Expected library root');
    const folders = connection.db.select().from(album).where(eq(album.libraryId, libraryId)).all();
    const byPath = new Map(folders.map((folder) => [folder.normalizedPath, folder]));
    expect(folders).toHaveLength(5);

    const indexedA = byPath.get(normalizePath(folderA));
    const indexed1 = byPath.get(normalizePath(folder1));
    const indexed2 = byPath.get(normalizePath(folder2));
    const indexedChild = byPath.get(normalizePath(child));
    const indexedEmpty = byPath.get(normalizePath(empty));
    expect(indexedA).toMatchObject({
      libraryRootId: root.id,
      parentId: null,
      depth: 1,
      directImageCount: 1,
      imageCount: 4,
      childFolderCount: 2,
    });
    expect(indexed1).toMatchObject({
      parentId: indexedA?.id,
      depth: 2,
      directImageCount: 2,
      imageCount: 2,
      childFolderCount: 0,
    });
    expect(indexed2).toMatchObject({
      parentId: indexedA?.id,
      depth: 2,
      directImageCount: 0,
      imageCount: 1,
      childFolderCount: 1,
    });
    expect(indexedChild).toMatchObject({
      parentId: indexed2?.id,
      depth: 3,
      directImageCount: 1,
      imageCount: 1,
    });
    expect(indexedEmpty).toMatchObject({ directImageCount: 0, imageCount: 0 });

    const indexedImages = connection.db.select().from(image).all();
    const imageOwners = new Map(indexedImages.map((item) => [item.normalizedPath, item.albumId]));
    expect(imageOwners.get(normalizePath(join(folder1, '01.jpg')))).toBe(indexed1?.id);
    expect(imageOwners.get(normalizePath(join(child, '01.jpg')))).toBe(indexedChild?.id);
    expect(imageOwners.get(normalizePath(join(folderA, 'direct.jpg')))).toBe(indexedA?.id);
  });

  it('does not duplicate or update unchanged records on a repeated scan', async () => {
    const albumPath = join(libraryPath, 'Album');
    await mkdir(albumPath);
    await writeFile(join(albumPath, 'one.jpg'), 'one');
    const libraryId = createTestLibrary();
    const service = createScanService(connection.db);

    await scan(service, libraryId);
    const before = connection.db.select().from(image).get();
    if (!before) throw new Error('Expected indexed image');
    await scan(service, libraryId);
    const after = connection.db.select().from(image).all();

    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: before.id, updatedAt: before.updatedAt });
  });

  it('indexes enabled videos, counts each media type, and restores videos after re-enabling', async () => {
    const albumPath = join(libraryPath, 'Mixed');
    const imagePath = join(albumPath, 'cover.JPG');
    const videoPath = join(albumPath, 'clip.MP4');
    await mkdir(albumPath);
    await writeFile(imagePath, 'not actually an image');
    await writeFile(videoPath, 'not actually a video');

    const libraryId = createTestLibrary([], true);
    const service = createScanService(connection.db);
    const enabledJob = await scan(service, libraryId);

    expect(open).not.toHaveBeenCalled();

    expect(enabledJob).toMatchObject({
      status: 'completed',
      totalFiles: 2,
      scannedFiles: 2,
      imageFiles: 1,
      videoFiles: 1,
      errorCount: 0,
    });
    expect(
      connection.db.select().from(scanJob).where(eq(scanJob.id, enabledJob.id)).get(),
    ).toMatchObject({ imageFiles: 1, videoFiles: 1 });

    const initiallyIndexed = connection.db.select().from(image).orderBy(image.filename).all();
    expect(initiallyIndexed).toHaveLength(2);
    expect(initiallyIndexed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filename: 'cover.JPG',
          mediaType: 'image',
          durationMs: null,
          status: 'active',
        }),
        expect.objectContaining({
          filename: 'clip.MP4',
          mediaType: 'video',
          durationMs: null,
          status: 'active',
        }),
      ]),
    );
    expect(
      connection.db.select().from(album).where(eq(album.libraryId, libraryId)).get(),
    ).toMatchObject({
      directImageCount: 1,
      directVideoCount: 1,
      directMediaCount: 2,
      imageCount: 1,
      videoCount: 1,
      mediaCount: 2,
      coverImageId: initiallyIndexed.find((item) => item.mediaType === 'image')?.id,
      coverMediaType: 'image',
    });

    connection.db.update(library).set({ scanVideos: 0 }).where(eq(library.id, libraryId)).run();
    const disabledJob = await scan(service, libraryId);
    expect(disabledJob).toMatchObject({
      totalFiles: 1,
      scannedFiles: 1,
      imageFiles: 1,
      videoFiles: 0,
    });
    expect(
      connection.db.select().from(image).where(eq(image.filename, 'clip.MP4')).get(),
    ).toMatchObject({ status: 'missing', mediaType: 'video' });
    expect(
      connection.db.select().from(album).where(eq(album.libraryId, libraryId)).get(),
    ).toMatchObject({
      directImageCount: 1,
      directVideoCount: 0,
      directMediaCount: 1,
      imageCount: 1,
      videoCount: 0,
      mediaCount: 1,
      coverMediaType: 'image',
    });
    await expect(stat(videoPath)).resolves.toMatchObject({ size: 20 });

    connection.db
      .update(image)
      .set({ mediaType: 'image' })
      .where(eq(image.filename, 'clip.MP4'))
      .run();
    connection.db.update(library).set({ scanVideos: 1 }).where(eq(library.id, libraryId)).run();
    const restoredJob = await scan(service, libraryId);
    expect(restoredJob).toMatchObject({ imageFiles: 1, videoFiles: 1 });
    expect(
      connection.db.select().from(image).where(eq(image.filename, 'clip.MP4')).get(),
    ).toMatchObject({ status: 'active', mediaType: 'video', durationMs: null });
  });

  it('prefers descendant images over direct videos when choosing a folder cover', async () => {
    const ancestorPath = join(libraryPath, 'Ancestor');
    const parentPath = join(ancestorPath, 'Parent');
    const childPath = join(parentPath, 'Child');
    await mkdir(childPath, { recursive: true });
    await writeFile(join(parentPath, '1.mp4'), 'video');
    await writeFile(join(childPath, '10.jpg'), 'image');

    const libraryId = createTestLibrary([], true);
    await scan(createScanService(connection.db), libraryId);

    const parent = connection.db
      .select()
      .from(album)
      .where(eq(album.normalizedPath, normalizePath(parentPath)))
      .get();
    const descendantImage = connection.db
      .select()
      .from(image)
      .where(eq(image.normalizedPath, normalizePath(join(childPath, '10.jpg'))))
      .get();
    expect(parent).toMatchObject({
      directImageCount: 0,
      directVideoCount: 1,
      directMediaCount: 1,
      imageCount: 1,
      videoCount: 1,
      mediaCount: 2,
      childFolderCount: 1,
      coverImageId: descendantImage?.id,
      coverMediaType: 'image',
    });
    expect(
      connection.db
        .select()
        .from(album)
        .where(eq(album.normalizedPath, normalizePath(ancestorPath)))
        .get(),
    ).toMatchObject({
      directImageCount: 0,
      directVideoCount: 0,
      directMediaCount: 0,
      imageCount: 1,
      videoCount: 1,
      mediaCount: 2,
      childFolderCount: 1,
      coverImageId: descendantImage?.id,
      coverMediaType: 'image',
    });
  });

  it('propagates newly calculated child aggregates through a multi-level tree', async () => {
    const top = join(libraryPath, 'Top');
    const branchA = join(top, 'Branch A');
    const branchB = join(top, 'Branch B');
    const deepA = join(branchA, 'Deep');
    const leafA = join(deepA, 'Leaf');
    const leafB = join(branchB, 'Leaf');
    await Promise.all([mkdir(leafA, { recursive: true }), mkdir(leafB, { recursive: true })]);
    await Promise.all([
      writeFile(join(leafA, 'cover.jpg'), 'image'),
      writeFile(join(leafB, 'clip.mp4'), 'video'),
    ]);

    const libraryId = createTestLibrary([], true);
    await scan(createScanService(connection.db), libraryId);

    const folders = connection.db.select().from(album).where(eq(album.libraryId, libraryId)).all();
    const byPath = new Map(folders.map((folder) => [folder.normalizedPath, folder]));
    const imageCover = connection.db
      .select()
      .from(image)
      .where(eq(image.normalizedPath, normalizePath(join(leafA, 'cover.jpg'))))
      .get();
    expect(byPath.get(normalizePath(top))).toMatchObject({
      directMediaCount: 0,
      imageCount: 1,
      videoCount: 1,
      mediaCount: 2,
      childFolderCount: 2,
      coverImageId: imageCover?.id,
      coverMediaType: 'image',
    });
    expect(byPath.get(normalizePath(deepA))).toMatchObject({
      directMediaCount: 0,
      imageCount: 1,
      mediaCount: 1,
      childFolderCount: 1,
      coverImageId: imageCover?.id,
    });
  });

  it('continues scanning readable roots and protects indexed media under an unreadable root', async () => {
    const secondRoot = mkdtempSync(join(tmpdir(), 'albumvault-scan-second-root-'));
    additionalPaths.push(secondRoot);
    const firstAlbum = join(libraryPath, 'First');
    const secondAlbum = join(secondRoot, 'Second');
    await Promise.all([mkdir(firstAlbum), mkdir(secondAlbum)]);
    await Promise.all([
      writeFile(join(firstAlbum, 'first.jpg'), 'first'),
      writeFile(join(secondAlbum, 'second.jpg'), 'second'),
    ]);

    const libraryId = createTestLibrary();
    connection.db.insert(libraryRoot).values({ libraryId, normalizedPath: secondRoot }).run();
    const service = createScanService(connection.db);
    expect(await scan(service, libraryId)).toMatchObject({ status: 'completed', totalFiles: 2 });

    await rm(secondRoot, { recursive: true });
    await writeFile(join(firstAlbum, 'new.jpg'), 'new');
    const partialJob = await scan(service, libraryId);

    expect(partialJob).toMatchObject({
      status: 'completed',
      totalFiles: 2,
      scannedFiles: 2,
      imageFiles: 2,
      errorCount: 1,
    });
    expect(
      connection.db.select().from(image).where(eq(image.filename, 'new.jpg')).get(),
    ).toMatchObject({ status: 'active', mediaType: 'image' });
    expect(
      connection.db.select().from(image).where(eq(image.filename, 'second.jpg')).get(),
    ).toMatchObject({ status: 'active' });
    expect(await service.listScanErrors(partialJob.id)).toEqual([
      expect.objectContaining({ filePath: normalizePath(secondRoot) }),
    ]);
  });

  it('clears duration when a video source changes or an item is corrected to image', async () => {
    const albumPath = join(libraryPath, 'Metadata');
    const imagePath = join(albumPath, 'cover.jpg');
    const videoPath = join(albumPath, 'clip.mp4');
    await mkdir(albumPath);
    await Promise.all([writeFile(imagePath, 'image'), writeFile(videoPath, 'video')]);

    const libraryId = createTestLibrary([], true);
    const service = createScanService(connection.db);
    await scan(service, libraryId);
    connection.db
      .update(image)
      .set({ mediaType: 'video', durationMs: 1_000 })
      .where(eq(image.filename, 'cover.jpg'))
      .run();
    connection.db
      .update(image)
      .set({ durationMs: 2_000 })
      .where(eq(image.filename, 'clip.mp4'))
      .run();
    await writeFile(videoPath, 'changed video contents');

    await scan(service, libraryId);

    expect(
      connection.db.select().from(image).where(eq(image.filename, 'cover.jpg')).get(),
    ).toMatchObject({ mediaType: 'image', durationMs: null });
    expect(
      connection.db.select().from(image).where(eq(image.filename, 'clip.mp4')).get(),
    ).toMatchObject({ mediaType: 'video', durationMs: null });
  });

  it('records a stat failure without counting the file as successfully scanned', async () => {
    const albumPath = join(libraryPath, 'Unreadable media');
    const filePath = join(albumPath, 'existing.jpg');
    await mkdir(albumPath);
    await writeFile(filePath, 'image');
    const libraryId = createTestLibrary();
    const service = createScanService(connection.db);
    await scan(service, libraryId);

    vi.mocked(stat).mockImplementation((path, options) => {
      if (normalizePath(String(path)) === normalizePath(filePath)) {
        const error = new Error('stat denied') as NodeJS.ErrnoException;
        error.code = 'EACCES';
        return Promise.reject(error);
      }
      return actualFsPromises.stat(path, options);
    });

    const failedStatJob = await scan(service, libraryId);

    expect(failedStatJob).toMatchObject({
      status: 'completed',
      totalFiles: 1,
      scannedFiles: 0,
      imageFiles: 1,
      errorCount: 1,
    });
    expect(
      connection.db.select().from(image).where(eq(image.filename, 'existing.jpg')).get(),
    ).toMatchObject({ status: 'error' });
    expect(await service.listScanErrors(failedStatJob.id)).toEqual([
      expect.objectContaining({
        filePath: normalizePath(filePath),
        errorCode: 'EACCES',
      }),
    ]);
  });

  it('synchronizes additions, modifications, missing files, restoration, counts, and cover', async () => {
    const albumPath = join(libraryPath, 'Album');
    const firstPath = join(albumPath, '1.jpg');
    const secondPath = join(albumPath, '2.jpg');
    await mkdir(albumPath);
    await writeFile(firstPath, 'first');
    await writeFile(secondPath, 'second');
    const libraryId = createTestLibrary();
    const service = createScanService(connection.db);
    await scan(service, libraryId);

    const firstBefore = connection.db.select().from(image).where(eq(image.filename, '1.jpg')).get();
    if (!firstBefore) throw new Error('Expected first image');
    connection.db
      .update(image)
      .set({ width: 100, height: 100, format: 'jpeg' })
      .where(eq(image.id, firstBefore.id))
      .run();
    await writeFile(firstPath, 'first file changed');
    await rm(secondPath);
    await writeFile(join(albumPath, '3.jpg'), 'third');
    await scan(service, libraryId);

    const changed = connection.db.select().from(image).where(eq(image.id, firstBefore.id)).get();
    if (!changed) throw new Error('Expected changed image');
    expect(changed).toMatchObject({ status: 'active', width: null, height: null, format: null });
    expect(
      connection.db.select().from(image).where(eq(image.filename, '2.jpg')).get()?.status,
    ).toBe('missing');
    expect(connection.db.select().from(album).get()).toMatchObject({ imageCount: 2 });

    await writeFile(secondPath, 'second');
    await scan(service, libraryId);
    expect(
      connection.db.select().from(image).where(eq(image.filename, '2.jpg')).get()?.status,
    ).toBe('active');
    expect(connection.db.select().from(album).get()).toMatchObject({ imageCount: 3 });
  });

  it('marks an externally deleted album and its images missing', async () => {
    const albumPath = join(libraryPath, 'Removed album');
    await mkdir(albumPath);
    await writeFile(join(albumPath, 'image.jpg'), 'image');
    const libraryId = createTestLibrary();
    const service = createScanService(connection.db);
    await scan(service, libraryId);

    await rm(albumPath, { recursive: true });
    await scan(service, libraryId);

    expect(connection.db.select().from(album).get()).toMatchObject({
      status: 'missing',
      directImageCount: 0,
      directVideoCount: 0,
      directMediaCount: 0,
      imageCount: 0,
      videoCount: 0,
      mediaCount: 0,
      childFolderCount: 0,
      coverImageId: null,
      coverMediaType: null,
    });
    expect(connection.db.select().from(image).get()?.status).toBe('missing');
  });

  it('reuses duplicate active jobs and rejects missing job IDs', async () => {
    const albumPath = join(libraryPath, 'Album');
    await mkdir(albumPath);
    await writeFile(join(albumPath, 'image.jpg'), 'image');
    const libraryId = createTestLibrary();
    const service = createScanService(connection.db, {
      diskKey: () =>
        new Promise((resolveKey) => {
          setTimeout(() => {
            resolveKey('slow-disk');
          }, 30);
        }),
    });

    const firstJob = await service.createScanJob(libraryId);
    await expect(service.createScanJob(libraryId)).resolves.toMatchObject({ id: firstJob.id });
    await expect(service.getScanJob(999)).rejects.toBeInstanceOf(ScanJobNotFoundError);
    await waitForTerminal(service, firstJob.id);
  });

  it('records fatal discovery errors and exposes them through the API', async () => {
    const indexedAlbumPath = join(libraryPath, 'Indexed');
    await mkdir(indexedAlbumPath);
    await writeFile(join(indexedAlbumPath, 'preserved.jpg'), 'preserved');
    const libraryId = createTestLibrary();
    const initialService = createScanService(connection.db);
    expect(await scan(initialService, libraryId)).toMatchObject({ status: 'completed' });
    const missingRoot = join(libraryPath, 'gone');
    connection.db.update(library).set({ path: missingRoot }).where(eq(library.id, libraryId)).run();
    connection.db
      .update(libraryRoot)
      .set({ normalizedPath: missingRoot })
      .where(eq(libraryRoot.libraryId, libraryId))
      .run();

    const config: AppConfig = {
      port: 3000,
      host: '127.0.0.1',
      dataDir,
      logLevel: 'silent',
      scanConcurrencyPerDisk: 2,
    };
    const app = buildServer(config, connection);
    const createdResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/scan-jobs',
      payload: { libraryId },
    });
    expect(createdResponse.statusCode).toBe(202);
    const created = createdResponse.json<ScanJob>();

    const service = createScanService(connection.db);
    const completed = await waitForTerminal(service, created.id);
    expect(completed).toMatchObject({ status: 'failed', errorCount: 1 });
    expect(
      connection.db.select().from(album).where(eq(album.libraryId, libraryId)).get(),
    ).toMatchObject({ status: 'active' });
    expect(
      connection.db.select().from(image).where(eq(image.filename, 'preserved.jpg')).get(),
    ).toMatchObject({ status: 'active' });

    const errorsResponse = await app.inject({
      method: 'GET',
      url: `/api/v1/scan-jobs/${String(created.id)}/errors`,
    });
    expect(errorsResponse.statusCode).toBe(200);
    expect(errorsResponse.json<{ items: { errorCode: string }[] }>().items).toHaveLength(1);

    const missingResponse = await app.inject({ method: 'GET', url: '/api/v1/scan-jobs/999' });
    expect(missingResponse.statusCode).toBe(404);
    expect(missingResponse.json()).toMatchObject({ code: 'NOT_FOUND' });
    await app.close();
  });
});
