import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createConnection, runMigrations, type DbConnection } from '@albumvault/db';
import { album, appSetting, image, library } from '@albumvault/db/schema';
import { eq } from 'drizzle-orm';
import {
  chooseCrop,
  createSmartCoverService,
  refreshLibraryNow,
  type FaceDetection,
  type FaceDetector,
  type SmartCoverFolderProgress,
} from './smart-cover.js';
import sharp from 'sharp';

const face = (x = 0.35, y = 0.2, width = 0.2, height = 0.3): FaceDetection => ({
  x,
  y,
  width,
  height,
  score: 0.98,
  landmarks: [
    { x: x + width * 0.3, y: y + height * 0.34 },
    { x: x + width * 0.7, y: y + height * 0.35 },
    { x: x + width * 0.5, y: y + height * 0.55 },
    { x: x + width * 0.35, y: y + height * 0.76 },
    { x: x + width * 0.65, y: y + height * 0.76 },
  ],
});

describe('smart folder covers', () => {
  let directory: string;
  let connection: DbConnection;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'albumvault-smart-cover-'));
    connection = createConnection(directory);
    runMigrations(connection.db, resolve('drizzle/migrations'));
  });
  afterEach(async () => {
    connection.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('stops at the first qualifying image and caches earlier analyses', async () => {
    connection.db.update(appSetting).set({ smartFolderCoversEnabled: 1 }).run();
    const libraryId = connection.db
      .insert(library)
      .values({ name: 'test', path: directory })
      .returning({ id: library.id })
      .get().id;
    const folderId = connection.db
      .insert(album)
      .values({ libraryId, name: 'set', normalizedPath: join(directory, 'set'), sortKey: 'set' })
      .returning({ id: album.id })
      .get().id;
    const ids = ['001.jpg', '002.jpg', '003.jpg'].map(
      (filename) =>
        connection.db
          .insert(image)
          .values({
            albumId: folderId,
            filename,
            normalizedPath: join(directory, filename),
            sourcePath: join(directory, filename),
            size: 10,
            mtime: 20,
            sortKey: filename,
          })
          .returning({ id: image.id })
          .get().id,
    );
    const calls: string[] = [];
    const detector: FaceDetector = {
      detect: (path) => {
        calls.push(path);
        return Promise.resolve(path.endsWith('002.jpg') ? [face()] : []);
      },
    };

    await refreshLibraryNow(connection.db, detector, libraryId);
    expect(calls.map((path) => path.slice(-7))).toEqual(['001.jpg', '002.jpg']);
    expect(connection.db.select().from(album).get()?.smartCoverImageId).toBe(ids[1]);

    calls.length = 0;
    await refreshLibraryNow(connection.db, detector, libraryId);
    expect(calls).toEqual([]);
  });

  it('processes deepest folders first and lets containers inherit a child cover', async () => {
    connection.db.update(appSetting).set({ smartFolderCoversEnabled: 1 }).run();
    const libraryId = connection.db
      .insert(library)
      .values({ name: 'nested', path: directory })
      .returning({ id: library.id })
      .get().id;
    const parentId = connection.db
      .insert(album)
      .values({
        libraryId,
        name: 'parent',
        normalizedPath: join(directory, 'parent'),
        sortKey: 'parent',
        depth: 1,
      })
      .returning({ id: album.id })
      .get().id;
    const childId = connection.db
      .insert(album)
      .values({
        libraryId,
        parentId,
        name: 'child',
        normalizedPath: join(directory, 'parent', 'child'),
        sortKey: 'child',
        depth: 2,
      })
      .returning({ id: album.id })
      .get().id;
    const childImageId = connection.db
      .insert(image)
      .values({
        albumId: childId,
        filename: '001.jpg',
        normalizedPath: join(directory, 'parent', 'child', '001.jpg'),
        sourcePath: join(directory, 'parent', 'child', '001.jpg'),
        size: 10,
        mtime: 20,
        sortKey: '001.jpg',
      })
      .returning({ id: image.id })
      .get().id;
    connection.db.update(album).set({ coverImageId: childImageId }).where(eq(album.id, childId)).run();
    const calls: string[] = [];
    const detector: FaceDetector = {
      detect: (path) => {
        calls.push(path);
        return Promise.resolve([face()]);
      },
    };
    const firstPass: SmartCoverFolderProgress[] = [];

    await refreshLibraryNow(connection.db, detector, libraryId, (item) => firstPass.push(item));

    expect(firstPass.map(({ folderId }) => folderId)).toEqual([childId, parentId]);
    expect(firstPass.find(({ folderId }) => folderId === parentId)?.inherited).toBe(true);
    expect(calls).toHaveLength(1);
    const rows = connection.db
      .select({
        id: album.id,
        imageId: album.smartCoverImageId,
        crop: album.smartCoverCropJson,
        fingerprint: album.smartCoverFingerprint,
      })
      .from(album)
      .all();
    expect(rows.find(({ id }) => id === childId)?.imageId).toBe(childImageId);
    expect(rows.find(({ id }) => id === parentId)?.imageId).toBe(childImageId);
    expect(rows.find(({ id }) => id === parentId)?.crop).toBe(
      rows.find(({ id }) => id === childId)?.crop,
    );
    expect(rows.every(({ fingerprint }) => Boolean(fingerprint))).toBe(true);

    const secondPass: SmartCoverFolderProgress[] = [];
    calls.length = 0;
    await refreshLibraryNow(connection.db, detector, libraryId, (item) => secondPass.push(item));
    expect(calls).toEqual([]);
    expect(secondPass).toHaveLength(2);
    expect(secondPass.every(({ skipped }) => skipped)).toBe(true);
  });

  it('checks the existing ordinary cover before other direct images', async () => {
    connection.db.update(appSetting).set({ smartFolderCoversEnabled: 1 }).run();
    const libraryId = connection.db
      .insert(library)
      .values({ name: 'preferred-cover', path: directory })
      .returning({ id: library.id })
      .get().id;
    const folderId = connection.db
      .insert(album)
      .values({
        libraryId,
        name: 'set',
        normalizedPath: join(directory, 'set'),
        sortKey: 'set',
      })
      .returning({ id: album.id })
      .get().id;
    const imageIds = ['001.jpg', '002.jpg'].map((filename) =>
      connection.db
        .insert(image)
        .values({
          albumId: folderId,
          filename,
          normalizedPath: join(directory, filename),
          sourcePath: join(directory, filename),
          size: 10,
          mtime: 20,
          sortKey: filename,
        })
        .returning({ id: image.id })
        .get().id,
    );
    connection.db
      .update(album)
      .set({ coverImageId: imageIds[1] })
      .where(eq(album.id, folderId))
      .run();
    const calls: string[] = [];

    await refreshLibraryNow(
      connection.db,
      {
        detect: (path) => {
          calls.push(path);
          return Promise.resolve([face()]);
        },
      },
      libraryId,
    );

    expect(calls.map((path) => path.slice(-7))).toEqual(['002.jpg']);
    expect(connection.db.select().from(album).get()?.smartCoverImageId).toBe(imageIds[1]);
  });

  it('crops only the long edge of a 16:9 source', () => {
    const detected = face();
    const sourceAspect = 16 / 9;
    const crop = chooseCrop([detected], sourceAspect);
    expect(crop.height).toBe(1);
    expect(crop.top).toBe(0);
    expect(crop.width).toBeCloseTo(0.9, 8);
    expect((crop.width * sourceAspect) / crop.height).toBeCloseTo(1.6, 8);
  });

  it('crops only the long edge of a portrait source', () => {
    const detected = face(0.35, 0.55, 0.2, 0.2);
    const sourceAspect = 3 / 4;
    const crop = chooseCrop([detected], sourceAspect);
    expect(crop.width).toBe(1);
    expect(crop.left).toBe(0);
    expect(crop.height).toBeCloseTo(0.46875, 8);
    expect((crop.width * sourceAspect) / crop.height).toBeCloseTo(1.6, 8);
    expect(crop.top).toBeGreaterThan(0);
  });

  it('includes multiple faces when they fit together', () => {
    const left = face(0.12, 0.25, 0.16, 0.24);
    const right = face(0.7, 0.25, 0.16, 0.24);
    const sourceAspect = 2;
    const crop = chooseCrop([left, right], sourceAspect);
    expect(crop.left).toBeLessThanOrEqual(left.x);
    expect(crop.left + crop.width).toBeGreaterThanOrEqual(right.x + right.width);
    expect(crop.height).toBe(1);
    expect((crop.width * sourceAspect) / crop.height).toBeCloseTo(1.6, 8);
  });

  it('reports folder progress while the background refresh is running', async () => {
    connection.db.update(appSetting).set({ smartFolderCoversEnabled: 1 }).run();
    const libraryId = connection.db
      .insert(library)
      .values({ name: 'progress', path: directory })
      .returning({ id: library.id })
      .get().id;
    const folderId = connection.db
      .insert(album)
      .values({
        libraryId,
        name: 'set',
        normalizedPath: join(directory, 'progress-set'),
        sortKey: 'set',
      })
      .returning({ id: album.id })
      .get().id;
    connection.db
      .insert(image)
      .values({
        albumId: folderId,
        filename: '001.jpg',
        normalizedPath: join(directory, 'progress.jpg'),
        sourcePath: join(directory, 'progress.jpg'),
        size: 10,
        mtime: 20,
        sortKey: '001.jpg',
      })
      .run();
    let finishDetection!: () => void;
    const detectionGate = new Promise<void>((resolve) => {
      finishDetection = resolve;
    });
    const service = createSmartCoverService(connection.db, {
      detect: async () => {
        await detectionGate;
        return [];
      },
    });

    service.refreshAll();
    expect(service.getProgress()).toEqual({
      status: 'running',
      processedFolders: 0,
      totalFolders: 1,
      currentLibraryId: libraryId,
      analyzedImages: 0,
      reusedAnalyses: 0,
      inheritedFolders: 0,
      skippedFolders: 0,
    });
    finishDetection();
    await vi.waitFor(() => {
      expect(service.getProgress().status).toBe('idle');
    });
    expect(service.getProgress()).toEqual({
      status: 'idle',
      processedFolders: 1,
      totalFolders: 1,
      currentLibraryId: null,
      analyzedImages: 1,
      reusedAnalyses: 0,
      inheritedFolders: 0,
      skippedFolders: 0,
    });
  });

  it('renders the library card from the first top-level smart folder cover', async () => {
    connection.db.update(appSetting).set({ smartFolderCoversEnabled: 1 }).run();
    const sourcePath = join(directory, 'library-cover.jpg');
    await sharp({
      create: { width: 1600, height: 1000, channels: 3, background: '#78859a' },
    })
      .jpeg()
      .toFile(sourcePath);
    const stats = await import('node:fs/promises').then(({ stat }) => stat(sourcePath));
    const libraryId = connection.db
      .insert(library)
      .values({ name: 'library-cover', path: directory })
      .returning({ id: library.id })
      .get().id;
    const folderId = connection.db
      .insert(album)
      .values({
        libraryId,
        name: 'first-set',
        normalizedPath: join(directory, 'first-set'),
        sortKey: 'first-set',
        imageCount: 1,
        mediaCount: 1,
      })
      .returning({ id: album.id })
      .get().id;
    connection.db
      .insert(image)
      .values({
        albumId: folderId,
        filename: 'library-cover.jpg',
        normalizedPath: sourcePath,
        sourcePath,
        size: stats.size,
        mtime: stats.mtimeMs,
        sortKey: 'library-cover.jpg',
      })
      .run();
    const detector: FaceDetector = { detect: () => Promise.resolve([face()]) };
    await refreshLibraryNow(connection.db, detector, libraryId);

    const result = await createSmartCoverService(connection.db, detector).getLibraryCover(
      libraryId,
      720,
      450,
    );
    expect(result?.contentType).toBe('image/webp');
    expect(result?.buffer.byteLength).toBeGreaterThan(0);
    expect(await sharp(result!.buffer).metadata()).toMatchObject({ width: 720, height: 450 });
  });
});
