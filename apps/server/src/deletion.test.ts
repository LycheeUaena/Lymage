/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { eq, type DbConnection, createConnection, runMigrations } from '@albumvault/db';
import { and, asc } from 'drizzle-orm';
import { album, deletionAudit, image, library, libraryRoot } from '@albumvault/db/schema';
import type { AppConfig } from '@albumvault/config';
import { createDeletionService } from './deletion.js';
import { createTrashService, type TrashService } from './trash.js';
import { normalizePath } from './path.js';
import { createSortKey } from './sort.js';
import { buildServer } from './app.js';
import { loginRemoteTestClient } from './test-auth.js';

const testConfig: AppConfig = {
  port: 0,
  host: '127.0.0.1',
  dataDir: '.',
  logLevel: 'silent',
  scanConcurrencyPerDisk: 2,
};

describe('DeletionService and API', () => {
  let connection: DbConnection;
  let dataDir: string;
  let libraryPath: string;
  let trashPath: string;
  let libraryId: number;
  let albumId: number;
  let imageIds: number[];
  let movedPaths: string[];
  let trashService: TrashService;

  function insertVideo(filename = 'clip.mp4'): { id: number; path: string } {
    const path = join(libraryPath, 'Holiday', filename);
    writeFileSync(path, 'video');
    const fileStats = statSync(path);
    const now = new Date().toISOString();
    const row = connection.db
      .insert(image)
      .values({
        albumId,
        filename,
        normalizedPath: normalizePath(path),
        size: fileStats.size,
        mtime: Math.floor(fileStats.mtimeMs),
        sortKey: createSortKey(filename),
        mediaType: 'video',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    connection.db
      .update(album)
      .set({
        directVideoCount: 1,
        directMediaCount: 4,
        videoCount: 1,
        mediaCount: 4,
      })
      .where(eq(album.id, albumId))
      .run();
    return { id: row.id, path };
  }

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'albumvault-delete-db-'));
    libraryPath = mkdtempSync(join(tmpdir(), 'albumvault-delete-library-'));
    trashPath = mkdtempSync(join(tmpdir(), 'albumvault-delete-trash-'));
    connection = createConnection(dataDir);
    runMigrations(connection.db, resolve('drizzle/migrations'));
    movedPaths = [];
    trashService = {
      async moveToTrash(sourcePath) {
        movedPaths.push(sourcePath);
        await rename(
          sourcePath,
          join(trashPath, `${String(movedPaths.length)}-${basename(sourcePath)}`),
        );
      },
    };

    const now = new Date().toISOString();
    connection.db
      .insert(library)
      .values({
        name: 'Delete Test',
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

    const albumPath = join(libraryPath, 'Holiday');
    mkdirSync(albumPath);
    connection.db
      .insert(album)
      .values({
        libraryId,
        name: 'Holiday',
        normalizedPath: normalizePath(albumPath),
        sortKey: createSortKey('Holiday'),
        imageCount: 3,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .run();
    albumId = connection.db.select({ id: album.id }).from(album).get()!.id;

    for (const filename of ['1.jpg', '2.jpg', '10.jpg']) {
      const filePath = join(albumPath, filename);
      writeFileSync(filePath, filename);
      const fileStats = statSync(filePath);
      connection.db
        .insert(image)
        .values({
          albumId,
          filename,
          normalizedPath: normalizePath(filePath),
          size: fileStats.size,
          mtime: Math.floor(fileStats.mtimeMs),
          sortKey: createSortKey(filename),
          status: 'active',
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }
    imageIds = connection.db
      .select({ id: image.id })
      .from(image)
      .where(eq(image.albumId, albumId))
      .orderBy(asc(image.sortKey), asc(image.id))
      .all()
      .map((row) => row.id);
    connection.db
      .update(album)
      .set({ coverImageId: imageIds[0]! })
      .where(eq(album.id, albumId))
      .run();
  });

  afterEach(() => {
    connection.close();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(libraryPath, { recursive: true, force: true });
    rmSync(trashPath, { recursive: true, force: true });
  });

  it('moves one image to trash and transactionally recalculates its album', async () => {
    const deletedId = imageIds[0]!;
    const result = await createDeletionService(connection.db, trashService).trashImage(deletedId);

    expect(result).toMatchObject({
      resourceId: deletedId,
      status: 'trashed',
      alreadyTrashed: false,
    });
    expect(movedPaths).toHaveLength(1);
    expect(existsSync(join(libraryPath, 'Holiday', '1.jpg'))).toBe(false);
    expect(connection.db.select().from(image).where(eq(image.id, deletedId)).get()!.status).toBe(
      'trashed',
    );
    const updatedAlbum = connection.db.select().from(album).where(eq(album.id, albumId)).get()!;
    expect(updatedAlbum.imageCount).toBe(2);
    expect(updatedAlbum.coverImageId).toBe(imageIds[1]);
    expect(
      connection.db
        .select()
        .from(deletionAudit)
        .where(
          and(eq(deletionAudit.resourceType, 'image'), eq(deletionAudit.resourceId, deletedId)),
        )
        .get(),
    ).toMatchObject({ status: 'success' });
  });

  it('directly deletes CloudDrive media without invoking the Windows trash adapter', async () => {
    const deletedId = imageIds[0]!;
    const directPaths: string[] = [];
    connection.db
      .update(library)
      .set({ trashCapability: 'direct' })
      .where(eq(library.id, libraryId))
      .run();
    const rejectingTrash: TrashService = {
      moveToTrash: () => Promise.reject(new Error('Windows trash must not be called')),
    };
    const service = createDeletionService(
      connection.db,
      rejectingTrash,
      undefined,
      async (sourcePath) => {
        directPaths.push(sourcePath);
        await rm(sourcePath, { recursive: true, force: false });
      },
    );

    await expect(service.trashImage(deletedId)).resolves.toMatchObject({
      resourceId: deletedId,
      status: 'trashed',
      alreadyTrashed: false,
    });
    expect(directPaths).toHaveLength(1);
    expect(existsSync(join(libraryPath, 'Holiday', '1.jpg'))).toBe(false);
    expect(connection.db.select().from(image).where(eq(image.id, deletedId)).get()?.status).toBe(
      'trashed',
    );
  });

  it('moves a video to trash and transactionally recalculates media aggregates', async () => {
    const video = insertVideo();
    connection.db
      .update(album)
      .set({ coverImageId: video.id, coverMediaType: 'video' })
      .where(eq(album.id, albumId))
      .run();

    const result = await createDeletionService(connection.db, trashService).trashMedia(video.id);

    expect(result).toMatchObject({
      resourceId: video.id,
      status: 'trashed',
      alreadyTrashed: false,
    });
    expect(movedPaths).toEqual([video.path]);
    expect(connection.db.select().from(image).where(eq(image.id, video.id)).get()).toMatchObject({
      mediaType: 'video',
      status: 'trashed',
    });
    expect(connection.db.select().from(album).where(eq(album.id, albumId)).get()).toMatchObject({
      directImageCount: 3,
      directVideoCount: 0,
      directMediaCount: 3,
      imageCount: 3,
      videoCount: 0,
      mediaCount: 3,
      coverImageId: imageIds[0],
      coverMediaType: 'image',
    });
  });

  it('returns an already-trashed result for media without moving it twice', async () => {
    const video = insertVideo();
    const service = createDeletionService(connection.db, trashService);

    const first = await service.trashMedia(video.id);
    const second = await service.trashMedia(video.id);

    expect(second).toEqual({ ...first, alreadyTrashed: true });
    expect(movedPaths).toHaveLength(1);
  });

  it('uses the preserved source path when the normalized media path is not resolvable', async () => {
    const video = insertVideo('PreservedCase.mp4');
    connection.db
      .update(image)
      .set({
        normalizedPath: normalizePath(join(libraryPath, 'Holiday', 'missing.mp4')),
        sourcePath: video.path,
      })
      .where(eq(image.id, video.id))
      .run();

    await expect(
      createDeletionService(connection.db, trashService).trashMedia(video.id),
    ).resolves.toMatchObject({ resourceId: video.id, status: 'trashed' });
    expect(movedPaths).toHaveLength(1);
    expect(normalizePath(movedPaths[0]!)).toBe(normalizePath(video.path));
  });

  it('single-flights concurrent generic deletes of the same media', async () => {
    const video = insertVideo();
    let releaseMove: (() => void) | undefined;
    const moveGate = new Promise<void>((resolveGate) => {
      releaseMove = resolveGate;
    });
    let calls = 0;
    const service = createDeletionService(connection.db, {
      async moveToTrash(sourcePath) {
        calls++;
        await moveGate;
        await rename(sourcePath, join(trashPath, basename(sourcePath)));
      },
    });

    const first = service.trashMedia(video.id);
    const second = service.trashMedia(video.id);
    releaseMove?.();

    expect(await Promise.all([first, second])).toEqual([await first, await first]);
    expect(calls).toBe(1);
  });

  it('rejects unavailable media trash before moving a CloudDrive-backed file', async () => {
    const video = insertVideo();
    connection.db
      .update(library)
      .set({ trashCapability: 'unavailable' })
      .where(eq(library.id, libraryId))
      .run();

    await expect(
      createDeletionService(connection.db, trashService).trashMedia(video.id),
    ).rejects.toMatchObject({ code: 'TRASH_UNAVAILABLE', statusCode: 503 });
    expect(movedPaths).toHaveLength(0);
    expect(connection.db.select().from(image).where(eq(image.id, video.id)).get()).toMatchObject({
      status: 'active',
    });
  });

  it('rejects media trash while recycle-bin capability is still unknown', async () => {
    const video = insertVideo();
    connection.db
      .update(library)
      .set({ trashCapability: 'unknown' })
      .where(eq(library.id, libraryId))
      .run();

    await expect(
      createDeletionService(connection.db, trashService).trashMedia(video.id),
    ).rejects.toMatchObject({ code: 'TRASH_UNAVAILABLE', statusCode: 503 });
    expect(movedPaths).toHaveLength(0);
  });

  it('rechecks media identity transactionally after the recycle-bin call', async () => {
    const video = insertVideo();
    const changedPath = normalizePath(join(libraryPath, 'Holiday', 'changed.mp4'));
    const racingTrash: TrashService = {
      async moveToTrash(sourcePath) {
        await rename(sourcePath, join(trashPath, basename(sourcePath)));
        connection.db
          .update(image)
          .set({ normalizedPath: changedPath })
          .where(eq(image.id, video.id))
          .run();
      },
    };

    await expect(
      createDeletionService(connection.db, racingTrash).trashMedia(video.id),
    ).rejects.toMatchObject({ code: 'CONFLICT', statusCode: 409 });
    expect(connection.db.select().from(image).where(eq(image.id, video.id)).get()).toMatchObject({
      normalizedPath: changedPath,
      status: 'active',
    });
  });

  it('rechecks media identity after source resolution and before moving to trash', async () => {
    const video = insertVideo();
    const originalPath = video.path;
    const changedPath = normalizePath(join(libraryPath, 'Holiday', 'changed-before-trash.mp4'));
    const service = createDeletionService(connection.db, trashService);

    const pending = service.trashMedia(video.id);
    connection.db
      .update(image)
      .set({ normalizedPath: changedPath })
      .where(eq(image.id, video.id))
      .run();

    await expect(pending).rejects.toMatchObject({ code: 'CONFLICT', statusCode: 409 });
    expect(movedPaths).toHaveLength(0);
    expect(existsSync(originalPath)).toBe(true);
    expect(connection.db.select().from(image).where(eq(image.id, video.id)).get()).toMatchObject({
      normalizedPath: changedPath,
      status: 'active',
    });
  });

  it('rechecks media status and type transactionally after the recycle-bin call', async () => {
    const video = insertVideo();
    const racingTrash: TrashService = {
      async moveToTrash(sourcePath) {
        await rename(sourcePath, join(trashPath, basename(sourcePath)));
        connection.db
          .update(image)
          .set({ mediaType: 'image', status: 'missing' })
          .where(eq(image.id, video.id))
          .run();
      },
    };

    await expect(
      createDeletionService(connection.db, racingTrash).trashMedia(video.id),
    ).rejects.toMatchObject({ code: 'CONFLICT', statusCode: 409 });
    expect(connection.db.select().from(image).where(eq(image.id, video.id)).get()).toMatchObject({
      mediaType: 'image',
      status: 'missing',
    });
  });

  it('repairs every ancestor aggregate after deleting a nested image', async () => {
    const now = new Date().toISOString();
    const parentPath = join(libraryPath, 'Parent');
    mkdirSync(parentPath);
    connection.db
      .insert(album)
      .values({
        libraryId,
        name: 'Parent',
        normalizedPath: normalizePath(parentPath),
        sortKey: createSortKey('Parent'),
        imageCount: 3,
        directImageCount: 0,
        childFolderCount: 1,
        coverImageId: imageIds[0]!,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .run();
    const parentId = connection.db
      .select({ id: album.id })
      .from(album)
      .where(eq(album.normalizedPath, normalizePath(parentPath)))
      .get()!.id;
    connection.db
      .update(album)
      .set({ parentId: parentId, directImageCount: 3 })
      .where(eq(album.id, albumId))
      .run();

    await createDeletionService(connection.db, trashService).trashImage(imageIds[0]!);

    expect(connection.db.select().from(album).where(eq(album.id, albumId)).get()).toMatchObject({
      directImageCount: 2,
      imageCount: 2,
      childFolderCount: 0,
      coverImageId: imageIds[1],
    });
    expect(connection.db.select().from(album).where(eq(album.id, parentId)).get()).toMatchObject({
      directImageCount: 0,
      imageCount: 2,
      childFolderCount: 1,
      coverImageId: imageIds[1],
    });
  });

  it('switches the folder and ancestor cover to video after deleting the last image', async () => {
    const now = new Date().toISOString();
    const parentPath = join(libraryPath, 'Parent');
    mkdirSync(parentPath);
    const parent = connection.db
      .insert(album)
      .values({
        libraryId,
        name: 'Parent',
        normalizedPath: normalizePath(parentPath),
        sortKey: createSortKey('Parent'),
        imageCount: 1,
        videoCount: 1,
        mediaCount: 2,
        childFolderCount: 1,
        coverImageId: imageIds[0]!,
        coverMediaType: 'image',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    connection.db
      .update(album)
      .set({
        parentId: parent.id,
        directImageCount: 1,
        directVideoCount: 1,
        directMediaCount: 2,
        imageCount: 1,
        videoCount: 1,
        mediaCount: 2,
        coverMediaType: 'image',
      })
      .where(eq(album.id, albumId))
      .run();
    connection.db.update(image).set({ status: 'missing' }).where(eq(image.id, imageIds[1]!)).run();
    connection.db.update(image).set({ status: 'missing' }).where(eq(image.id, imageIds[2]!)).run();
    const videoPath = join(libraryPath, 'Holiday', 'clip.mp4');
    writeFileSync(videoPath, 'video');
    const videoStats = statSync(videoPath);
    const video = connection.db
      .insert(image)
      .values({
        albumId,
        filename: 'clip.mp4',
        normalizedPath: normalizePath(videoPath),
        size: videoStats.size,
        mtime: Math.floor(videoStats.mtimeMs),
        sortKey: createSortKey('clip.mp4'),
        mediaType: 'video',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    await createDeletionService(connection.db, trashService).trashImage(imageIds[0]!);

    expect(connection.db.select().from(album).where(eq(album.id, albumId)).get()).toMatchObject({
      directImageCount: 0,
      directVideoCount: 1,
      directMediaCount: 1,
      imageCount: 0,
      videoCount: 1,
      mediaCount: 1,
      childFolderCount: 0,
      coverImageId: video.id,
      coverMediaType: 'video',
    });
    expect(connection.db.select().from(album).where(eq(album.id, parent.id)).get()).toMatchObject({
      directImageCount: 0,
      directVideoCount: 0,
      directMediaCount: 0,
      imageCount: 0,
      videoCount: 1,
      mediaCount: 1,
      childFolderCount: 1,
      coverImageId: video.id,
      coverMediaType: 'video',
    });
  });

  it('clears every aggregate on an inactive ancestor during repair', async () => {
    const now = new Date().toISOString();
    const parent = connection.db
      .insert(album)
      .values({
        libraryId,
        name: 'Missing parent',
        normalizedPath: normalizePath(join(libraryPath, 'Missing parent')),
        sortKey: createSortKey('Missing parent'),
        directImageCount: 9,
        directVideoCount: 8,
        directMediaCount: 17,
        imageCount: 19,
        videoCount: 18,
        mediaCount: 37,
        childFolderCount: 1,
        coverImageId: imageIds[0]!,
        coverMediaType: 'image',
        status: 'missing',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    connection.db.update(album).set({ parentId: parent.id }).where(eq(album.id, albumId)).run();

    await createDeletionService(connection.db, trashService).trashImage(imageIds[0]!);

    expect(connection.db.select().from(album).where(eq(album.id, parent.id)).get()).toMatchObject({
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
  });

  it('keeps an equal-sort-key image cover stable when deleting an unrelated image', async () => {
    const sharedSortKey = createSortKey('same.jpg');
    connection.db
      .update(image)
      .set({ sortKey: createSortKey('unrelated.jpg') })
      .where(eq(image.id, imageIds[0]!))
      .run();
    connection.db
      .update(image)
      .set({
        normalizedPath: normalizePath(join(libraryPath, 'Holiday', 'z.jpg')),
        sortKey: sharedSortKey,
      })
      .where(eq(image.id, imageIds[1]!))
      .run();
    connection.db
      .update(image)
      .set({
        normalizedPath: normalizePath(join(libraryPath, 'Holiday', 'a.jpg')),
        sortKey: sharedSortKey,
      })
      .where(eq(image.id, imageIds[2]!))
      .run();
    connection.db
      .update(album)
      .set({ coverImageId: imageIds[2]!, coverMediaType: 'image' })
      .where(eq(album.id, albumId))
      .run();
    await createDeletionService(connection.db, trashService).trashImage(imageIds[0]!);

    expect(connection.db.select().from(album).where(eq(album.id, albumId)).get()).toMatchObject({
      coverImageId: imageIds[2],
      coverMediaType: 'image',
    });
  });

  it('rejects video rows through the legacy image deletion service before trashing', async () => {
    const now = new Date().toISOString();
    const videoPath = join(libraryPath, 'Holiday', 'clip.mp4');
    writeFileSync(videoPath, 'video');
    const videoStats = statSync(videoPath);
    const video = connection.db
      .insert(image)
      .values({
        albumId,
        filename: 'clip.mp4',
        normalizedPath: normalizePath(videoPath),
        size: videoStats.size,
        mtime: Math.floor(videoStats.mtimeMs),
        sortKey: createSortKey('clip.mp4'),
        mediaType: 'video',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    rmSync(videoPath);

    await expect(
      createDeletionService(connection.db, trashService).trashImage(video.id),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(movedPaths).toHaveLength(0);
    expect(connection.db.select().from(image).where(eq(image.id, video.id)).get()).toMatchObject({
      status: 'active',
      mediaType: 'video',
    });
  });

  it('returns a rejecting promise instead of throwing synchronously when image lookup fails', async () => {
    const service = createDeletionService(connection.db, trashService);
    connection.close();
    let pending: Promise<unknown> | undefined;

    expect(() => {
      pending = service.trashImage(imageIds[0]!);
    }).not.toThrow();
    await expect(pending).rejects.toThrow();

    connection = createConnection(dataDir);
  });

  it('is idempotent and does not call trash twice', async () => {
    const service = createDeletionService(connection.db, trashService);
    const first = await service.trashImage(imageIds[0]!);
    const second = await service.trashImage(imageIds[0]!);

    expect(first.alreadyTrashed).toBe(false);
    expect(second.alreadyTrashed).toBe(true);
    expect(second.trashedAt).toBe(first.trashedAt);
    expect(movedPaths).toHaveLength(1);
  });

  it('single-flights concurrent deletes of the same resource', async () => {
    let releaseMove: (() => void) | undefined;
    const moveGate = new Promise<void>((resolveGate) => {
      releaseMove = resolveGate;
    });
    let calls = 0;
    const service = createDeletionService(connection.db, {
      async moveToTrash(sourcePath) {
        calls++;
        await moveGate;
        await rename(sourcePath, join(trashPath, basename(sourcePath)));
      },
    });

    const first = service.trashImage(imageIds[0]!);
    const second = service.trashImage(imageIds[0]!);
    releaseMove?.();
    const results = await Promise.all([first, second]);
    expect(calls).toBe(1);
    expect(results[0]).toEqual(results[1]);
  });

  it('moves an album directory and marks all contained records trashed', async () => {
    const result = await createDeletionService(connection.db, trashService).trashAlbum(albumId);

    expect(result).toMatchObject({ status: 'trashed', alreadyTrashed: false });
    expect(existsSync(join(libraryPath, 'Holiday'))).toBe(false);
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
        .every((row) => row.status === 'trashed'),
    ).toBe(true);
  });

  it('repairs parent aggregates after deleting a leaf folder', async () => {
    const now = new Date().toISOString();
    const parentPath = join(libraryPath, 'Parent');
    mkdirSync(parentPath);
    connection.db
      .insert(album)
      .values({
        libraryId,
        name: 'Parent',
        normalizedPath: normalizePath(parentPath),
        sortKey: createSortKey('Parent'),
        imageCount: 3,
        directImageCount: 0,
        childFolderCount: 1,
        coverImageId: imageIds[0]!,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .run();
    const parentId = connection.db
      .select({ id: album.id })
      .from(album)
      .where(eq(album.normalizedPath, normalizePath(parentPath)))
      .get()!.id;
    connection.db.update(album).set({ parentId }).where(eq(album.id, albumId)).run();

    await createDeletionService(connection.db, trashService).trashAlbum(albumId);

    expect(connection.db.select().from(album).where(eq(album.id, parentId)).get()).toMatchObject({
      directImageCount: 0,
      imageCount: 0,
      childFolderCount: 0,
      coverImageId: null,
    });
  });

  it('rejects non-leaf folder deletion before calling the recycle bin', async () => {
    const childPath = join(libraryPath, 'Holiday', 'Child');
    mkdirSync(childPath);
    const now = new Date().toISOString();
    connection.db
      .insert(album)
      .values({
        libraryId,
        parentId: albumId,
        name: 'Child',
        normalizedPath: normalizePath(childPath),
        sortKey: createSortKey('Child'),
        imageCount: 0,
        directImageCount: 0,
        childFolderCount: 0,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .run();

    await expect(
      createDeletionService(connection.db, trashService).trashAlbum(albumId),
    ).rejects.toMatchObject({ code: 'FOLDER_NOT_LEAF', statusCode: 409 });

    expect(movedPaths).toHaveLength(0);
    expect(connection.db.select().from(album).where(eq(album.id, albumId)).get()).toMatchObject({
      status: 'active',
    });
    expect(connection.db.select().from(deletionAudit).get()).toMatchObject({
      resourceType: 'album',
      resourceId: albumId,
      status: 'failed',
    });
  });

  it('rechecks album identity after source resolution and before moving to trash', async () => {
    const originalPath = join(libraryPath, 'Holiday');
    const changedPath = normalizePath(join(libraryPath, 'Changed Holiday'));
    const service = createDeletionService(connection.db, trashService);

    const pending = service.trashAlbum(albumId);
    connection.db
      .update(album)
      .set({ normalizedPath: changedPath })
      .where(eq(album.id, albumId))
      .run();

    await expect(pending).rejects.toMatchObject({ code: 'CONFLICT', statusCode: 409 });
    expect(movedPaths).toHaveLength(0);
    expect(existsSync(originalPath)).toBe(true);
    expect(connection.db.select().from(album).where(eq(album.id, albumId)).get()).toMatchObject({
      normalizedPath: changedPath,
      status: 'active',
    });
  });

  it('rechecks album identity transactionally after the recycle-bin call', async () => {
    const changedPath = normalizePath(join(libraryPath, 'Changed in trash'));
    const racingTrash: TrashService = {
      async moveToTrash(sourcePath) {
        await rename(sourcePath, join(trashPath, basename(sourcePath)));
        connection.db
          .update(album)
          .set({ normalizedPath: changedPath })
          .where(eq(album.id, albumId))
          .run();
      },
    };

    await expect(
      createDeletionService(connection.db, racingTrash).trashAlbum(albumId),
    ).rejects.toMatchObject({ code: 'CONFLICT', statusCode: 409 });
    expect(connection.db.select().from(album).where(eq(album.id, albumId)).get()).toMatchObject({
      normalizedPath: changedPath,
      status: 'active',
    });
  });

  it('rechecks leaf status transactionally after the recycle-bin call', async () => {
    const now = new Date().toISOString();
    const racingTrash: TrashService = {
      async moveToTrash(sourcePath) {
        await rename(sourcePath, join(trashPath, basename(sourcePath)));
        connection.db
          .insert(album)
          .values({
            libraryId,
            parentId: albumId,
            name: 'Concurrent child',
            normalizedPath: normalizePath(join(libraryPath, 'Holiday', 'Concurrent child')),
            sortKey: createSortKey('Concurrent child'),
            status: 'active',
            createdAt: now,
            updatedAt: now,
          })
          .run();
      },
    };

    await expect(
      createDeletionService(connection.db, racingTrash).trashAlbum(albumId),
    ).rejects.toMatchObject({ code: 'FOLDER_NOT_LEAF' });
    expect(connection.db.select().from(album).where(eq(album.id, albumId)).get()).toMatchObject({
      status: 'active',
    });
    expect(connection.db.select().from(deletionAudit).get()).toMatchObject({ status: 'failed' });
  });

  it('preserves database state and records an audit when trash fails', async () => {
    const failingTrash = createTrashService(() => Promise.reject(new Error('trash disabled')));
    const service = createDeletionService(connection.db, failingTrash);

    await expect(service.trashImage(imageIds[0]!)).rejects.toMatchObject({
      code: 'TRASH_UNAVAILABLE',
    });
    expect(connection.db.select().from(image).where(eq(image.id, imageIds[0]!)).get()!.status).toBe(
      'active',
    );
    expect(existsSync(join(libraryPath, 'Holiday', '1.jpg'))).toBe(true);
    expect(connection.db.select().from(deletionAudit).get()).toMatchObject({ status: 'failed' });
  });

  it('rolls back database changes and audits when the post-trash transaction fails', async () => {
    connection.raw.exec(`
      CREATE TRIGGER reject_trashed_image
      BEFORE UPDATE OF status ON image
      WHEN NEW.status = 'trashed'
      BEGIN
        SELECT RAISE(ABORT, 'forced image status failure');
      END;
    `);
    const deletedId = imageIds[0]!;

    await expect(
      createDeletionService(connection.db, trashService).trashImage(deletedId),
    ).rejects.toThrow('forced image status failure');

    expect(existsSync(join(libraryPath, 'Holiday', '1.jpg'))).toBe(false);
    expect(connection.db.select().from(image).where(eq(image.id, deletedId)).get()!.status).toBe(
      'active',
    );
    expect(connection.db.select().from(album).where(eq(album.id, albumId)).get()).toMatchObject({
      imageCount: 3,
      coverImageId: deletedId,
    });
    expect(connection.db.select().from(deletionAudit).get()).toMatchObject({ status: 'failed' });
  });

  it.each([
    ['EBUSY', 409, 'SOURCE_BUSY'],
    ['EPERM', 403, 'PERMISSION_DENIED'],
  ])('maps %s trash errors through the API', async (errorCode, statusCode, stableCode) => {
    const failure = Object.assign(new Error(errorCode), { code: errorCode });
    const server = buildServer(testConfig, connection, {
      trashService: createTrashService(() => Promise.reject(failure)),
    });
    const response = await server.inject({
      method: 'DELETE',
      url: `/api/v1/images/${String(imageIds[0])}`,
    });

    expect(response.statusCode).toBe(statusCode);
    expect(response.json()).toMatchObject({ code: stableCode });
    expect(connection.db.select().from(image).where(eq(image.id, imageIds[0]!)).get()!.status).toBe(
      'active',
    );
    await server.close();
  });

  it('rejects a library whose trash capability is unavailable without calling trash', async () => {
    connection.db
      .update(library)
      .set({ trashCapability: 'unavailable' })
      .where(eq(library.id, libraryId))
      .run();
    const service = createDeletionService(connection.db, trashService);

    await expect(service.trashImage(imageIds[0]!)).rejects.toMatchObject({
      code: 'TRASH_UNAVAILABLE',
    });
    expect(movedPaths).toHaveLength(0);
  });

  it('maps media trash permission failures without changing a video row', async () => {
    const video = insertVideo();
    const failure = Object.assign(new Error('permission denied'), { code: 'EPERM' });
    const server = buildServer(testConfig, connection, {
      trashService: createTrashService(() => Promise.reject(failure)),
    });

    const response = await server.inject({
      method: 'DELETE',
      url: `/api/v1/media/${String(video.id)}`,
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(connection.db.select().from(image).where(eq(image.id, video.id)).get()).toMatchObject({
      status: 'active',
    });
    await server.close();
  });

  it('returns SOURCE_MISSING for a missing video through the media endpoint', async () => {
    const video = insertVideo();
    rmSync(video.path);
    const server = buildServer(testConfig, connection, { trashService });

    const response = await server.inject({
      method: 'DELETE',
      url: `/api/v1/media/${String(video.id)}`,
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'SOURCE_MISSING' });
    expect(movedPaths).toHaveLength(0);
    await server.close();
  });

  it('rejects a media path escape without moving the source', async () => {
    const video = insertVideo();
    const outsideDir = mkdtempSync(join(tmpdir(), 'albumvault-video-delete-outside-'));
    const outsideFile = join(outsideDir, 'outside.mp4');
    writeFileSync(outsideFile, 'outside');
    connection.db
      .update(image)
      .set({ normalizedPath: normalizePath(outsideFile) })
      .where(eq(image.id, video.id))
      .run();
    const server = buildServer(testConfig, connection, { trashService });

    const response = await server.inject({
      method: 'DELETE',
      url: `/api/v1/media/${String(video.id)}`,
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'PATH_OUTSIDE_LIBRARY' });
    expect(response.body).not.toContain(outsideFile);
    expect(movedPaths).toHaveLength(0);
    rmSync(outsideDir, { recursive: true, force: true });
    await server.close();
  });

  it('rejects a video reached through a symlinked directory', async () => {
    const video = insertVideo();
    const outsideDir = mkdtempSync(join(tmpdir(), 'albumvault-video-delete-linked-'));
    const outsideFile = join(outsideDir, 'outside.mp4');
    writeFileSync(outsideFile, 'outside');
    const linkedDir = join(libraryPath, 'Holiday', 'linked-video-dir');
    symlinkSync(outsideDir, linkedDir, 'junction');
    connection.db
      .update(image)
      .set({ normalizedPath: normalizePath(join(linkedDir, 'outside.mp4')) })
      .where(eq(image.id, video.id))
      .run();
    const server = buildServer(testConfig, connection, { trashService });

    const response = await server.inject({
      method: 'DELETE',
      url: `/api/v1/media/${String(video.id)}`,
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'PATH_OUTSIDE_LIBRARY' });
    expect(movedPaths).toHaveLength(0);
    rmSync(outsideDir, { recursive: true, force: true });
    await server.close();
  });

  it('rejects a media row whose live source is not a file', async () => {
    const video = insertVideo();
    const directoryPath = join(libraryPath, 'Holiday', 'not-a-file');
    mkdirSync(directoryPath);
    connection.db
      .update(image)
      .set({ normalizedPath: normalizePath(directoryPath) })
      .where(eq(image.id, video.id))
      .run();
    const server = buildServer(testConfig, connection, { trashService });

    const response = await server.inject({
      method: 'DELETE',
      url: `/api/v1/media/${String(video.id)}`,
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'SOURCE_MISSING' });
    expect(movedPaths).toHaveLength(0);
    await server.close();
  });

  it('returns SOURCE_MISSING and leaves the database active when the file disappeared', async () => {
    rmSync(join(libraryPath, 'Holiday', '1.jpg'));
    const server = buildServer(testConfig, connection, { trashService });
    const response = await server.inject({
      method: 'DELETE',
      url: `/api/v1/images/${String(imageIds[0])}`,
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'SOURCE_MISSING' });
    expect(connection.db.select().from(image).where(eq(image.id, imageIds[0]!)).get()!.status).toBe(
      'active',
    );
    await server.close();
  });

  it('rejects real and symlink path escapes without exposing absolute paths', async () => {
    const outsideDir = mkdtempSync(join(tmpdir(), 'albumvault-delete-outside-'));
    const outsideFile = join(outsideDir, 'outside.jpg');
    writeFileSync(outsideFile, 'outside');
    const linkedDir = join(libraryPath, 'Holiday', 'linked-dir');
    const linkedFile = join(linkedDir, 'outside.jpg');
    symlinkSync(outsideDir, linkedDir, 'junction');
    connection.db
      .update(image)
      .set({ normalizedPath: normalizePath(linkedFile) })
      .where(eq(image.id, imageIds[0]!))
      .run();
    const server = buildServer(testConfig, connection, { trashService });

    const response = await server.inject({
      method: 'DELETE',
      url: `/api/v1/images/${String(imageIds[0])}`,
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'PATH_OUTSIDE_LIBRARY' });
    expect(response.body).not.toContain(outsideFile);
    expect(movedPaths).toHaveLength(0);
    rmSync(outsideDir, { recursive: true, force: true });
    await server.close();
  });

  it('exposes successful image and album deletion endpoints', async () => {
    const server = buildServer(testConfig, connection, { trashService });
    const imageResponse = await server.inject({
      method: 'DELETE',
      url: `/api/v1/images/${String(imageIds[0])}`,
    });
    expect(imageResponse.statusCode).toBe(200);
    expect(imageResponse.json()).toMatchObject({ status: 'trashed', alreadyTrashed: false });

    const albumResponse = await server.inject({
      method: 'DELETE',
      url: `/api/v1/albums/${String(albumId)}`,
    });
    expect(albumResponse.statusCode).toBe(200);
    expect(albumResponse.json()).toMatchObject({ status: 'trashed', alreadyTrashed: false });
    await server.close();
  });

  it('exposes generic video deletion while the legacy image endpoint rejects video', async () => {
    const legacyVideo = insertVideo('legacy.mp4');
    const genericVideo = insertVideo('generic.mp4');
    const server = buildServer(testConfig, connection, { trashService });

    const legacy = await server.inject({
      method: 'DELETE',
      url: `/api/v1/images/${String(legacyVideo.id)}`,
    });
    const generic = await server.inject({
      method: 'DELETE',
      url: `/api/v1/media/${String(genericVideo.id)}`,
    });

    expect(legacy.statusCode).toBe(404);
    expect(generic.statusCode).toBe(200);
    expect(generic.json()).toMatchObject({ status: 'trashed', alreadyTrashed: false });
    expect(movedPaths).toEqual([genericVideo.path]);
    await server.close();
  });

  it('returns validation error for an invalid generic media id', async () => {
    const server = buildServer(testConfig, connection, { trashService });

    const response = await server.inject({ method: 'DELETE', url: '/api/v1/media/not-an-id' });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(movedPaths).toHaveLength(0);
    await server.close();
  });

  it('allows authenticated remote media deletion while rejecting anonymous clients', async () => {
    const video = insertVideo();
    const server = buildServer(testConfig, connection, { trashService });
    const anonymous = await server.inject({
      method: 'DELETE',
      url: `/api/v1/media/${String(video.id)}`,
      remoteAddress: '192.168.1.20',
    });
    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.json()).toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(movedPaths).toHaveLength(0);

    const cookie = await loginRemoteTestClient(server);

    const response = await server.inject({
      method: 'DELETE',
      url: `/api/v1/media/${String(video.id)}`,
      remoteAddress: '192.168.1.20',
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: 'trashed', alreadyTrashed: false });
    expect(movedPaths).toEqual([video.path]);
    expect(connection.db.select().from(image).where(eq(image.id, video.id)).get()).toMatchObject({
      status: 'trashed',
    });
    await server.close();
  });

  it('allows authenticated remote image and folder deletion', async () => {
    const server = buildServer(testConfig, connection, { trashService });
    const cookie = await loginRemoteTestClient(server);

    const imageResponse = await server.inject({
      method: 'DELETE',
      url: `/api/v1/images/${String(imageIds[0])}`,
      remoteAddress: '192.168.1.20',
      headers: { cookie },
    });
    const folderResponse = await server.inject({
      method: 'DELETE',
      url: `/api/v1/albums/${String(albumId)}`,
      remoteAddress: '192.168.1.20',
      headers: { cookie },
    });

    expect(imageResponse.statusCode).toBe(200);
    expect(folderResponse.statusCode).toBe(200);
    expect(movedPaths).toHaveLength(2);
    await server.close();
  });
});
