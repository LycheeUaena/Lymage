import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createConnection, eq, runMigrations, type DbConnection } from '@albumvault/db';
import { album, image, library, libraryRoot } from '@albumvault/db/schema';
import { createSortKey } from './sort.js';
import {
  createFolderService,
  FolderLibraryNotFoundError,
  FolderNotFoundError,
  InvalidFolderCursorError,
  LibraryRootNotFoundError,
} from './folder.js';
import { buildServer } from './app.js';
import { loginRemoteTestClient } from './test-auth.js';
import type { AppConfig } from '@albumvault/config';
import { createBrowseCache } from './browse-cache.js';

describe('FolderService', () => {
  let connection: DbConnection;
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'albumvault-folder-service-'));
    connection = createConnection(dataDir);
    runMigrations(connection.db, resolve('drizzle/migrations'));
  });

  afterEach(async () => {
    connection.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('returns roots, breadcrumbs, one-level siblings, children, and direct images', () => {
    const now = new Date().toISOString();
    const configuredLibrary = connection.db
      .insert(library)
      .values({
        name: '图库',
        path: 'c:/photos',
        type: 'album',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const root = connection.db
      .insert(libraryRoot)
      .values({ libraryId: configuredLibrary.id, normalizedPath: 'c:/photos' })
      .returning()
      .get();
    const folderA = insertFolder('A', 'c:/photos/a', null, 1, root.id, 3, 1, 2);
    const folderB = insertFolder('B', 'c:/photos/b', null, 1, root.id, 0, 0, 0);
    const folder1 = insertFolder('1', 'c:/photos/a/1', folderA.id, 2, root.id, 2, 2, 0);
    const folder2 = insertFolder('2', 'c:/photos/a/2', folderA.id, 2, root.id, 1, 1, 0);
    const firstImage = connection.db
      .insert(image)
      .values({
        albumId: folder1.id,
        filename: '01.jpg',
        normalizedPath: 'c:/photos/a/1/01.jpg',
        size: 100,
        mtime: 1,
        sortKey: createSortKey('01.jpg'),
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const firstVideo = connection.db
      .insert(image)
      .values({
        albumId: folder1.id,
        filename: 'clip.mp4',
        normalizedPath: 'c:/photos/a/1/clip.mp4',
        size: 200,
        mtime: 2,
        mediaType: 'video',
        sortKey: createSortKey('clip.mp4'),
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    connection.db
      .update(album)
      .set({ coverImageId: firstImage.id, coverMediaType: 'image' })
      .where(eq(album.id, folder1.id))
      .run();

    const service = createFolderService(connection.db);
    expect(service.listRoots(configuredLibrary.id)).toEqual([
      expect.objectContaining({
        id: root.id,
        name: '存储位置 1',
        childFolderCount: 1,
        imageCount: 3,
      }),
    ]);
    expect(service.getFolder(folder1.id)).toMatchObject({
      id: folder1.id,
      directImageCount: 2,
      directVideoCount: 0,
      directMediaCount: 2,
      imageCount: 2,
      videoCount: 0,
      mediaCount: 2,
      coverImageId: firstImage.id,
      coverMediaId: firstImage.id,
      coverMediaType: 'image',
      breadcrumb: [
        { id: folderA.id, name: 'A' },
        { id: folder1.id, name: '1' },
      ],
    });
    expect(service.listSiblings(folder1.id)).toMatchObject({
      selectedId: folder1.id,
      items: [{ id: folder1.id }, { id: folder2.id }],
    });
    expect(service.listRootFolders(root.id, { limit: 20 })).toMatchObject({
      items: [{ id: folderA.id }],
      nextCursor: null,
    });
    expect(service.listChildren(folderA.id, { limit: 20 })).toMatchObject({
      items: [{ id: folder1.id }, { id: folder2.id }],
      nextCursor: null,
    });
    expect(service.listDirectImages(folder1.id, { limit: 20 })).toMatchObject({
      items: [{ id: firstImage.id, filename: '01.jpg' }],
      nextCursor: null,
    });
    expect(service.listDirectImages(folder1.id, { limit: 20 }).items).not.toContainEqual(
      expect.objectContaining({ id: firstVideo.id }),
    );

    const detail = service.getFolder(folder1.id);
    expect(detail).not.toHaveProperty('normalizedPath');
    expect(service.getFolder(folderB.id)).toMatchObject({ id: folderB.id, mediaCount: 0 });
  });

  it('favorites an entire folder remotely while preserving partial image favorites', async () => {
    const now = new Date().toISOString();
    const configuredLibrary = connection.db
      .insert(library)
      .values({
        name: 'Favorites',
        path: 'c:/favorites',
        type: 'album',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const root = connection.db
      .insert(libraryRoot)
      .values({ libraryId: configuredLibrary.id, normalizedPath: 'c:/favorites' })
      .returning()
      .get();
    const folder = insertFolder('Set', 'c:/favorites/set', null, 1, root.id, 3, 2, 0, {
      directVideoCount: 1,
      directMediaCount: 3,
      videoCount: 1,
      mediaCount: 3,
    });
    const first = connection.db
      .insert(image)
      .values({
        albumId: folder.id,
        filename: '01.jpg',
        normalizedPath: 'c:/favorites/set/01.jpg',
        size: 10,
        mtime: 1,
        sortKey: createSortKey('01.jpg'),
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const second = connection.db
      .insert(image)
      .values({
        albumId: folder.id,
        filename: '02.jpg',
        normalizedPath: 'c:/favorites/set/02.jpg',
        size: 10,
        mtime: 2,
        sortKey: createSortKey('02.jpg'),
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const video = connection.db
      .insert(image)
      .values({
        albumId: folder.id,
        filename: 'clip.mp4',
        normalizedPath: 'c:/favorites/set/clip.mp4',
        size: 10,
        mtime: 3,
        mediaType: 'video',
        sortKey: createSortKey('clip.mp4'),
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const config: AppConfig = {
      port: 3000,
      host: '127.0.0.1',
      dataDir,
      logLevel: 'silent',
      scanConcurrencyPerDisk: 2,
    };
    const server = buildServer(config, connection);
    const cookie = await loginRemoteTestClient(server);

    const favoriteAll = await server.inject({
      method: 'POST',
      url: `/api/v1/folders/${String(folder.id)}/favorite`,
      remoteAddress: '192.168.1.20',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { isFavorite: true },
    });
    expect(favoriteAll.statusCode).toBe(200);
    expect(favoriteAll.json()).toEqual({
      folderId: folder.id,
      totalImages: 2,
      favoriteImages: 2,
      allFavorited: true,
    });
    expect(
      connection.db.select().from(image).where(eq(image.id, video.id)).get()?.isFavorite,
    ).toBe(0);

    connection.db.update(image).set({ isFavorite: 0 }).where(eq(image.id, first.id)).run();
    const partial = await server.inject({
      method: 'GET',
      url: `/api/v1/folders/${String(folder.id)}/favorite`,
      remoteAddress: '192.168.1.20',
      headers: { cookie },
    });
    expect(partial.json()).toMatchObject({ totalImages: 2, favoriteImages: 1, allFavorited: false });
    const favorites = await server.inject({
      method: 'GET',
      url: `/api/v1/favorites?folderId=${String(folder.id)}&limit=20`,
      remoteAddress: '192.168.1.20',
      headers: { cookie },
    });
    expect(favorites.statusCode).toBe(200);
    expect(favorites.json()).toMatchObject({ items: [{ id: second.id }] });

    await server.close();
  });

  it('rejects cached folder browsing after its library is disabled', () => {
    const now = new Date().toISOString();
    const configuredLibrary = connection.db
      .insert(library)
      .values({
        name: 'Private',
        path: 'c:/private',
        type: 'album',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const root = connection.db
      .insert(libraryRoot)
      .values({ libraryId: configuredLibrary.id, normalizedPath: 'c:/private' })
      .returning()
      .get();
    const folder = insertFolder('Hidden', 'c:/private/hidden', null, 1, root.id, 1, 1, 0);
    connection.db
      .insert(image)
      .values({
        albumId: folder.id,
        filename: 'private.jpg',
        normalizedPath: 'c:/private/hidden/private.jpg',
        size: 1,
        mtime: 1,
        sortKey: 'private.jpg',
        createdAt: now,
        updatedAt: now,
      })
      .run();
    const service = createFolderService(connection.db, createBrowseCache(connection.db));
    const page = { limit: 20 };

    service.listRoots(configuredLibrary.id);
    service.listTopFolders(configuredLibrary.id, page);
    service.listRootFolders(root.id, page);
    service.getFolder(folder.id);
    service.listSiblings(folder.id);
    service.listChildren(folder.id, page);
    service.listDirectImages(folder.id, page);
    service.listDirectMedia(folder.id, page);
    connection.db
      .update(library)
      .set({ enabled: 0 })
      .where(eq(library.id, configuredLibrary.id))
      .run();

    expect(() => service.listRoots(configuredLibrary.id)).toThrow(FolderLibraryNotFoundError);
    expect(() => service.listTopFolders(configuredLibrary.id, page)).toThrow(
      FolderLibraryNotFoundError,
    );
    expect(() => service.listRootFolders(root.id, page)).toThrow(LibraryRootNotFoundError);
    expect(() => service.getFolder(folder.id)).toThrow(FolderNotFoundError);
    expect(() => service.listSiblings(folder.id)).toThrow(FolderNotFoundError);
    expect(() => service.listChildren(folder.id, page)).toThrow(FolderNotFoundError);
    expect(() => service.listDirectImages(folder.id, page)).toThrow(FolderNotFoundError);
    expect(() => service.listDirectMedia(folder.id, page)).toThrow(FolderNotFoundError);
  });

  it('exposes trash capability only on folder detail', () => {
    const now = new Date().toISOString();
    const configuredLibrary = connection.db
      .insert(library)
      .values({
        name: 'Deletable',
        path: 'c:/photos',
        type: 'album',
        trashCapability: 'available',
        trashReason: 'must stay private',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const root = connection.db
      .insert(libraryRoot)
      .values({ libraryId: configuredLibrary.id, normalizedPath: 'c:/photos' })
      .returning()
      .get();
    const folder = insertFolder('Folder', 'c:/photos/folder', null, 1, root.id, 1, 1, 0, {
      libraryId: configuredLibrary.id,
    });
    const service = createFolderService(connection.db);

    expect(service.getFolder(folder.id)).toMatchObject({ canTrash: true });
    expect(service.listTopFolders(configuredLibrary.id, { limit: 20 }).items[0]).not.toHaveProperty(
      'canTrash',
    );
    expect(JSON.stringify(service.getFolder(folder.id))).not.toContain('must stay private');
  });

  it('serves repeated folder and media reads from the persistent browse cache', () => {
    const now = new Date().toISOString();
    const configuredLibrary = connection.db
      .insert(library)
      .values({ name: 'Cached', path: 'c:/cached', createdAt: now, updatedAt: now })
      .returning()
      .get();
    const root = connection.db
      .insert(libraryRoot)
      .values({ libraryId: configuredLibrary.id, normalizedPath: 'c:/cached' })
      .returning()
      .get();
    const parent = insertFolder('Parent', 'c:/cached/parent', null, 1, root.id, 1, 0, 1, {
      libraryId: configuredLibrary.id,
    });
    const child = insertFolder('Child', 'c:/cached/parent/child', parent.id, 2, root.id, 1, 1, 0, {
      libraryId: configuredLibrary.id,
    });
    connection.db
      .insert(image)
      .values({
        albumId: child.id,
        filename: 'photo.jpg',
        normalizedPath: 'c:/cached/parent/child/photo.jpg',
        size: 10,
        mtime: 1,
        sortKey: createSortKey('photo.jpg'),
        createdAt: now,
        updatedAt: now,
      })
      .run();
    const service = createFolderService(connection.db, createBrowseCache(connection.db));
    let selectCalls = 0;
    const originalSelect = connection.db.select.bind(connection.db) as (
      ...args: unknown[]
    ) => unknown;
    (connection.db as unknown as { select: (...args: unknown[]) => unknown }).select = (
      ...args
    ) => {
      selectCalls += 1;
      return originalSelect(...args);
    };

    const firstChildren = service.listChildren(parent.id, { limit: 20 });
    const childrenCalls = selectCalls;
    expect(service.listChildren(parent.id, { limit: 20 })).toEqual(firstChildren);
    expect(selectCalls).toBe(childrenCalls + 2);

    const firstDetail = service.getFolder(child.id);
    const detailCalls = selectCalls;
    expect(service.getFolder(child.id)).toEqual(firstDetail);
    expect(selectCalls).toBe(detailCalls + 2);

    const firstMedia = service.listDirectMedia(child.id, { limit: 20 });
    const mediaCalls = selectCalls;
    expect(service.listDirectMedia(child.id, { limit: 20 })).toEqual(firstMedia);
    expect(selectCalls).toBe(mediaCalls + 2);
    expect(JSON.stringify(firstChildren)).not.toContain('c:/cached');
  });

  it('loads any number of roots with a fixed number of select queries', () => {
    const now = new Date().toISOString();
    const configuredLibrary = connection.db
      .insert(library)
      .values({ name: 'Roots', path: 'c:/roots', type: 'album', createdAt: now, updatedAt: now })
      .returning()
      .get();
    connection.db
      .insert(libraryRoot)
      .values([
        { libraryId: configuredLibrary.id, normalizedPath: 'c:/roots/a' },
        { libraryId: configuredLibrary.id, normalizedPath: 'c:/roots/b' },
        { libraryId: configuredLibrary.id, normalizedPath: 'c:/roots/c' },
      ])
      .run();
    const selectSpy = vi.spyOn(connection.db, 'select');

    expect(createFolderService(connection.db).listRoots(configuredLibrary.id)).toHaveLength(3);
    expect(selectSpy).toHaveBeenCalledTimes(3);
  });

  it('lists active images and videos in stable cursor pages', () => {
    const now = new Date().toISOString();
    const configuredLibrary = connection.db
      .insert(library)
      .values({
        name: 'Mixed',
        path: 'c:/mixed',
        type: 'album',
        trashCapability: 'unknown',
        trashReason: 'probe failed at c:/mixed/private-source',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const root = connection.db
      .insert(libraryRoot)
      .values({ libraryId: configuredLibrary.id, normalizedPath: 'c:/mixed' })
      .returning()
      .get();
    const folder = insertFolder('Folder', 'c:/mixed/folder', null, 1, root.id, 1, 1, 0);
    const rows = connection.db
      .insert(image)
      .values([
        {
          albumId: folder.id,
          filename: 'same.jpg',
          normalizedPath: 'c:/mixed/folder/same.jpg',
          size: 1,
          mtime: 1,
          mediaType: 'image',
          durationMs: null,
          sortKey: 'same',
          createdAt: now,
          updatedAt: now,
        },
        {
          albumId: folder.id,
          filename: 'same.mp4',
          normalizedPath: 'c:/mixed/folder/same.mp4',
          size: 2,
          mtime: 2,
          mediaType: 'video',
          durationMs: 1234,
          sortKey: 'same',
          createdAt: now,
          updatedAt: now,
        },
        {
          albumId: folder.id,
          filename: 'z.webm',
          normalizedPath: 'c:/mixed/folder/z.webm',
          size: 3,
          mtime: 3,
          mediaType: 'video',
          durationMs: 5678,
          sortKey: 'z',
          status: 'trashed',
          createdAt: now,
          updatedAt: now,
        },
        {
          albumId: folder.id,
          filename: 'z-photo.jpg',
          normalizedPath: 'c:/mixed/folder/z-photo.jpg',
          size: 4,
          mtime: 4,
          mediaType: 'image',
          durationMs: null,
          sortKey: 'z',
          createdAt: now,
          updatedAt: now,
        },
      ])
      .returning()
      .all();
    const service = createFolderService(connection.db);

    const first = service.listDirectMedia(folder.id, { limit: 1 });
    expect(first.items).toEqual([
      expect.objectContaining({
        id: rows[0]!.id,
        mediaType: 'image',
        durationMs: null,
        canTrash: false,
        trashUnavailableReason: '当前媒体库暂时无法使用系统回收站。',
      }),
    ]);
    expect(JSON.stringify(first)).not.toContain('c:/mixed/private-source');
    expect(first.nextCursor).toBeTruthy();

    const second = service.listDirectMedia(folder.id, { limit: 1, cursor: first.nextCursor! });
    expect(second.items).toEqual([
      expect.objectContaining({
        id: rows[3]!.id,
        mediaType: 'image',
        durationMs: null,
      }),
    ]);
    expect(second.nextCursor).toBeTruthy();

    const third = service.listDirectMedia(folder.id, { limit: 1, cursor: second.nextCursor! });
    expect(third).toEqual({
      items: [
        expect.objectContaining({
          id: rows[1]!.id,
          mediaType: 'video',
          durationMs: 1234,
          canTrash: false,
          trashUnavailableReason: '当前媒体库暂时无法使用系统回收站。',
        }),
      ],
      nextCursor: null,
    });
    expect(() => service.listDirectMedia(folder.id, { limit: 1, cursor: 'bad' })).toThrow(
      InvalidFolderCursorError,
    );
  });

  it('filters empty children and siblings while mapping video covers without legacy image ids', () => {
    const now = new Date().toISOString();
    const configuredLibrary = connection.db
      .insert(library)
      .values({ name: 'Media', path: 'c:/media', type: 'album', createdAt: now, updatedAt: now })
      .returning()
      .get();
    const root = connection.db
      .insert(libraryRoot)
      .values({ libraryId: configuredLibrary.id, normalizedPath: 'c:/media' })
      .returning()
      .get();
    const parent = insertFolder('Parent', 'c:/media/parent', null, 1, root.id, 0, 0, 1, {
      videoCount: 1,
      mediaCount: 1,
    });
    const video = insertFolder('Video', 'c:/media/parent/video', parent.id, 2, root.id, 0, 0, 0, {
      directVideoCount: 1,
      directMediaCount: 1,
      videoCount: 1,
      mediaCount: 1,
      coverImageId: 99,
      coverMediaType: 'video',
    });
    const empty = insertFolder('Empty', 'c:/media/parent/empty', parent.id, 2, root.id, 0, 0, 0);

    const service = createFolderService(connection.db);
    expect(service.listChildren(parent.id, { limit: 20 }).items).toEqual([
      expect.objectContaining({ id: video.id }),
    ]);
    expect(service.listSiblings(video.id).items).toEqual([
      expect.objectContaining({
        id: video.id,
        directVideoCount: 1,
        directMediaCount: 1,
        videoCount: 1,
        mediaCount: 1,
        coverImageId: null,
        coverMediaId: 99,
        coverMediaType: 'video',
      }),
    ]);
    expect(service.getFolder(empty.id)).toMatchObject({ id: empty.id, mediaCount: 0 });
  });

  it('lists visible top folders across roots with a stable path-free cursor', () => {
    const now = new Date().toISOString();
    const configuredLibrary = connection.db
      .insert(library)
      .values({ name: 'Combined', path: 'c:/one', type: 'album', createdAt: now, updatedAt: now })
      .returning()
      .get();
    const roots = connection.db
      .insert(libraryRoot)
      .values([
        { libraryId: configuredLibrary.id, normalizedPath: 'c:/one' },
        { libraryId: configuredLibrary.id, normalizedPath: 'd:/two' },
      ])
      .returning()
      .all();
    const firstRoot = roots[0]!;
    const secondRoot = roots[1]!;
    const first = connection.db
      .insert(album)
      .values({
        libraryId: configuredLibrary.id,
        libraryRootId: firstRoot.id,
        parentId: null,
        name: 'Same',
        normalizedPath: 'c:/one/same',
        sortKey: createSortKey('Same'),
        depth: 1,
        imageCount: 1,
        mediaCount: 1,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const second = connection.db
      .insert(album)
      .values({
        libraryId: configuredLibrary.id,
        libraryRootId: secondRoot.id,
        parentId: null,
        name: 'Same',
        normalizedPath: 'd:/two/same',
        sortKey: createSortKey('Same'),
        depth: 1,
        videoCount: 1,
        mediaCount: 1,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const otherLibrary = connection.db
      .insert(library)
      .values({ name: 'Other', path: 'e:/other', type: 'album', createdAt: now, updatedAt: now })
      .returning()
      .get();
    const otherRoot = connection.db
      .insert(libraryRoot)
      .values({ libraryId: otherLibrary.id, normalizedPath: 'e:/other' })
      .returning()
      .get();
    connection.db
      .insert(album)
      .values([
        {
          libraryId: configuredLibrary.id,
          libraryRootId: otherRoot.id,
          parentId: null,
          name: 'Same',
          normalizedPath: 'e:/other/cross-library',
          sortKey: createSortKey('Same'),
          depth: 1,
          imageCount: 10,
          mediaCount: 10,
          createdAt: now,
          updatedAt: now,
        },
        {
          libraryId: configuredLibrary.id,
          libraryRootId: null,
          parentId: null,
          name: 'Same',
          normalizedPath: 'f:/orphan',
          sortKey: createSortKey('Same'),
          depth: 1,
          videoCount: 10,
          mediaCount: 10,
          createdAt: now,
          updatedAt: now,
        },
      ])
      .run();
    connection.db
      .insert(album)
      .values({
        libraryId: configuredLibrary.id,
        libraryRootId: firstRoot.id,
        parentId: null,
        name: 'Empty',
        normalizedPath: 'c:/one/empty',
        sortKey: createSortKey('Empty'),
        depth: 1,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const service = createFolderService(connection.db);
    const firstPage = service.listTopFolders(configuredLibrary.id, { limit: 1 });
    const decodedCursor = JSON.parse(
      Buffer.from(firstPage.nextCursor ?? '', 'base64url').toString('utf8'),
    ) as unknown[];
    const secondPage = service.listTopFolders(configuredLibrary.id, {
      limit: 1,
      cursor: firstPage.nextCursor ?? undefined,
    });

    expect(firstPage.items.map(({ id }) => id)).toEqual([first.id]);
    expect(decodedCursor).toEqual([createSortKey('Same'), firstRoot.id, first.id]);
    expect(JSON.stringify(decodedCursor)).not.toMatch(/c:\/|d:\/|normalizedPath/i);
    expect(secondPage.items.map(({ id }) => id)).toEqual([second.id]);
    expect(secondPage.nextCursor).toBeNull();
    expect(
      service.listTopFolders(configuredLibrary.id, { limit: 20 }).items.map(({ id }) => id),
    ).toEqual([first.id, second.id]);
    expect(() =>
      service.listTopFolders(configuredLibrary.id, { limit: 1, cursor: 'invalid' }),
    ).toThrow(InvalidFolderCursorError);
    expect(() => service.listTopFolders(configuredLibrary.id, { limit: 1, cursor: '' })).toThrow(
      InvalidFolderCursorError,
    );
    expect(() => service.listTopFolders(999_999, { limit: 1 })).toThrow(FolderLibraryNotFoundError);
  });

  it('uses non-path labels for library roots including drive roots', () => {
    const now = new Date().toISOString();
    const configuredLibrary = connection.db
      .insert(library)
      .values({ name: 'Drives', path: 'c:/', type: 'album', createdAt: now, updatedAt: now })
      .returning()
      .get();
    connection.db
      .insert(libraryRoot)
      .values([
        { libraryId: configuredLibrary.id, normalizedPath: 'c:/' },
        { libraryId: configuredLibrary.id, normalizedPath: 'd:/private/photos' },
      ])
      .run();

    const roots = createFolderService(connection.db).listRoots(configuredLibrary.id);

    expect(roots.map((root) => root.name)).toEqual(['存储位置 1', '存储位置 2']);
    expect(JSON.stringify(roots)).not.toMatch(/c:\/|d:\/|private|photos/i);
  });

  it('builds path-free summaries for enabled libraries with image covers preferred', () => {
    const now = new Date().toISOString();
    const enabled = connection.db
      .insert(library)
      .values({
        name: 'Enabled',
        path: 'c:/enabled',
        type: 'album',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const empty = connection.db
      .insert(library)
      .values({ name: 'Empty', path: 'd:/empty', type: 'album', createdAt: now, updatedAt: now })
      .returning()
      .get();
    const secondEnabled = connection.db
      .insert(library)
      .values({
        name: 'Second enabled',
        path: 'g:/second',
        type: 'album',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const disabled = connection.db
      .insert(library)
      .values({
        name: 'Disabled',
        path: 'e:/disabled',
        type: 'album',
        enabled: 0,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const roots = connection.db
      .insert(libraryRoot)
      .values([
        { libraryId: enabled.id, normalizedPath: 'c:/enabled-a' },
        { libraryId: enabled.id, normalizedPath: 'c:/enabled-b' },
        { libraryId: secondEnabled.id, normalizedPath: 'g:/second' },
        { libraryId: disabled.id, normalizedPath: 'e:/disabled' },
      ])
      .returning()
      .all();
    const videoRoot = roots[0]!;
    const imageRoot = roots[1]!;
    const secondEnabledRoot = roots[2]!;
    const disabledRoot = roots[3]!;
    connection.db
      .insert(album)
      .values([
        {
          libraryId: enabled.id,
          libraryRootId: videoRoot.id,
          name: 'A video',
          normalizedPath: 'c:/enabled-a/video',
          sortKey: createSortKey('A video'),
          depth: 1,
          videoCount: 2,
          mediaCount: 2,
          coverImageId: 20,
          coverMediaType: 'video',
          createdAt: now,
          updatedAt: now,
        },
        {
          libraryId: enabled.id,
          libraryRootId: imageRoot.id,
          name: 'B image',
          normalizedPath: 'c:/enabled-b/image',
          sortKey: createSortKey('B image'),
          depth: 1,
          imageCount: 3,
          mediaCount: 3,
          coverImageId: 30,
          coverMediaType: 'image',
          createdAt: now,
          updatedAt: now,
        },
        {
          libraryId: secondEnabled.id,
          libraryRootId: secondEnabledRoot.id,
          name: 'Second image',
          normalizedPath: 'g:/second/image',
          sortKey: createSortKey('Second image'),
          depth: 1,
          imageCount: 4,
          mediaCount: 4,
          coverImageId: 40,
          coverMediaType: 'image',
          createdAt: now,
          updatedAt: now,
        },
        {
          libraryId: disabled.id,
          libraryRootId: disabledRoot.id,
          name: 'Hidden',
          normalizedPath: 'e:/disabled/hidden',
          sortKey: createSortKey('Hidden'),
          depth: 1,
          imageCount: 5,
          mediaCount: 5,
          coverImageId: 50,
          coverMediaType: 'image',
          createdAt: now,
          updatedAt: now,
        },
        {
          libraryId: enabled.id,
          libraryRootId: disabledRoot.id,
          name: 'Cross library root',
          normalizedPath: 'e:/disabled/cross-library',
          sortKey: createSortKey('Cross library root'),
          depth: 1,
          imageCount: 7,
          mediaCount: 7,
          coverImageId: 70,
          coverMediaType: 'image',
          createdAt: now,
          updatedAt: now,
        },
        {
          libraryId: enabled.id,
          libraryRootId: null,
          name: 'Orphan',
          normalizedPath: 'f:/orphan-summary',
          sortKey: createSortKey('Orphan'),
          depth: 1,
          videoCount: 11,
          mediaCount: 11,
          coverImageId: 110,
          coverMediaType: 'video',
          createdAt: now,
          updatedAt: now,
        },
      ])
      .run();

    let selectCalls = 0;
    const originalSelect = connection.db.select.bind(connection.db) as (
      ...args: unknown[]
    ) => unknown;
    (connection.db as unknown as { select: (...args: unknown[]) => unknown }).select = (
      ...args
    ) => {
      selectCalls += 1;
      return originalSelect(...args);
    };
    const summaries = createFolderService(connection.db).listBrowseLibraries();

    expect(selectCalls).toBe(2);
    expect(summaries).toEqual([
      {
        id: enabled.id,
        name: 'Enabled',
        imageCount: 3,
        videoCount: 2,
        mediaCount: 5,
        coverMediaId: 30,
        coverMediaType: 'image',
      },
      {
        id: empty.id,
        name: 'Empty',
        imageCount: 0,
        videoCount: 0,
        mediaCount: 0,
        coverMediaId: null,
        coverMediaType: null,
      },
      {
        id: secondEnabled.id,
        name: 'Second enabled',
        imageCount: 4,
        videoCount: 0,
        mediaCount: 4,
        coverMediaId: 40,
        coverMediaType: 'image',
      },
    ]);
    const serialized = JSON.stringify(summaries);
    expect(serialized).not.toMatch(/normalizedPath|roots|c:\/|d:\/|e:\//i);
  });

  it('searches active folders by folder name without matching media filenames', () => {
    const now = new Date().toISOString();
    const configuredLibrary = connection.db
      .insert(library)
      .values({
        name: '图库',
        path: 'c:/photos',
        type: 'album',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const root = connection.db
      .insert(libraryRoot)
      .values({ libraryId: configuredLibrary.id, normalizedPath: 'c:/photos' })
      .returning()
      .get();
    const summer = insertFolder('Summer Portraits', 'c:/photos/summer', null, 1, root.id, 1, 1, 0);
    const winter = insertFolder('Winter', 'c:/photos/winter', null, 1, root.id, 1, 1, 0);
    connection.db
      .insert(image)
      .values({
        albumId: winter.id,
        filename: 'summer-portrait.jpg',
        normalizedPath: 'c:/photos/winter/summer-portrait.jpg',
        size: 100,
        mtime: 1,
        sortKey: createSortKey('summer-portrait.jpg'),
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const service = createFolderService(connection.db);
    expect(service.searchFolders('summer', 10).items.map(({ id }) => id)).toEqual([summer.id]);
    expect(service.searchFolders('%', 10).items).toEqual([]);
  });

  it('exposes hierarchical folder routes without absolute paths', async () => {
    const now = new Date().toISOString();
    const configuredLibrary = connection.db
      .insert(library)
      .values({
        name: '图库',
        path: 'c:/photos',
        type: 'album',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const root = connection.db
      .insert(libraryRoot)
      .values({ libraryId: configuredLibrary.id, normalizedPath: 'c:/photos' })
      .returning()
      .get();
    const folderA = insertFolder('A', 'c:/photos/a', null, 1, root.id, 0, 0, 0);
    const video = connection.db
      .insert(image)
      .values({
        albumId: folderA.id,
        filename: 'clip.mp4',
        normalizedPath: 'c:/photos/a/clip.mp4',
        size: 10,
        mtime: 1,
        mediaType: 'video',
        durationMs: 9000,
        sortKey: createSortKey('clip.mp4'),
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    const config: AppConfig = {
      port: 3000,
      host: '127.0.0.1',
      dataDir,
      logLevel: 'silent',
      scanConcurrencyPerDisk: 2,
    };
    const server = buildServer(config, connection);

    const detail = await server.inject({
      method: 'GET',
      url: `/api/v1/folders/${String(folderA.id)}`,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({
      id: folderA.id,
      name: 'A',
      directVideoCount: 0,
      directMediaCount: 0,
      videoCount: 0,
      mediaCount: 0,
      coverMediaId: null,
      coverMediaType: null,
      canTrash: false,
    });
    expect(detail.body).not.toContain('c:/photos');
    expect(detail.json()).not.toHaveProperty('trashReason');

    const roots = await server.inject({
      method: 'GET',
      url: `/api/v1/libraries/${String(configuredLibrary.id)}/roots`,
    });
    expect(roots.statusCode).toBe(200);
    expect(roots.json()).toMatchObject({ items: [{ id: root.id, name: '存储位置 1' }] });

    connection.db
      .update(album)
      .set({ imageCount: 1, mediaCount: 1 })
      .where(eq(album.id, folderA.id))
      .run();
    const cookie = await loginRemoteTestClient(server);
    const topFolders = await server.inject({
      method: 'GET',
      url: `/api/v1/libraries/${String(configuredLibrary.id)}/top-folders?limit=1`,
      remoteAddress: '192.168.1.20',
      headers: { cookie },
    });
    expect(topFolders.statusCode).toBe(200);
    expect(topFolders.json()).toMatchObject({ items: [{ id: folderA.id }], nextCursor: null });
    expect(topFolders.body).not.toContain('c:/photos');

    const search = await server.inject({
      method: 'GET',
      url: '/api/v1/folders/search?query=A&limit=10',
    });
    expect(search.statusCode).toBe(200);
    expect(search.json()).toMatchObject({
      items: [{ id: folderA.id, libraryId: configuredLibrary.id }],
    });
    expect(search.body).not.toContain('c:/photos');

    const invalidCursor = await server.inject({
      method: 'GET',
      url: `/api/v1/libraries/${String(configuredLibrary.id)}/top-folders?cursor=invalid&limit=1`,
    });
    expect(invalidCursor.statusCode).toBe(400);
    expect(invalidCursor.json()).toMatchObject({ code: 'VALIDATION_ERROR' });

    const invalidRootCursor = await server.inject({
      method: 'GET',
      url: `/api/v1/library-roots/${String(root.id)}/folders?cursor=bad`,
    });
    expect(invalidRootCursor.statusCode).toBe(400);
    expect(invalidRootCursor.json()).toMatchObject({ code: 'VALIDATION_ERROR' });

    const invalidChildrenCursor = await server.inject({
      method: 'GET',
      url: `/api/v1/folders/${String(folderA.id)}/children?cursor=bad`,
    });
    expect(invalidChildrenCursor.statusCode).toBe(400);
    expect(invalidChildrenCursor.json()).toMatchObject({ code: 'VALIDATION_ERROR' });

    const invalidImagesCursor = await server.inject({
      method: 'GET',
      url: `/api/v1/folders/${String(folderA.id)}/images?cursor=bad`,
    });
    expect(invalidImagesCursor.statusCode).toBe(400);
    expect(invalidImagesCursor.json()).toMatchObject({ code: 'VALIDATION_ERROR' });

    const media = await server.inject({
      method: 'GET',
      url: `/api/v1/folders/${String(folderA.id)}/media`,
      remoteAddress: '192.168.1.20',
      headers: { cookie },
    });
    expect(media.statusCode).toBe(200);
    expect(media.json()).toEqual({
      items: [
        expect.objectContaining({
          id: video.id,
          mediaType: 'video',
          durationMs: 9000,
        }),
      ],
      nextCursor: null,
    });
    expect(media.body).not.toContain('c:/photos');

    const invalidMediaCursor = await server.inject({
      method: 'GET',
      url: `/api/v1/folders/${String(folderA.id)}/media?cursor=bad`,
    });
    expect(invalidMediaCursor.statusCode).toBe(400);

    const objectCursor = Buffer.from(JSON.stringify([1, {}]), 'utf8').toString('base64url');
    const invalidTypedMediaCursor = await server.inject({
      method: 'GET',
      url: `/api/v1/folders/${String(folderA.id)}/media?cursor=${objectCursor}`,
    });
    expect(invalidTypedMediaCursor.statusCode).toBe(400);

    const unknownLibrary = await server.inject({
      method: 'GET',
      url: '/api/v1/libraries/999999/top-folders?limit=1',
    });
    expect(unknownLibrary.statusCode).toBe(404);
    expect(unknownLibrary.json()).toMatchObject({ code: 'NOT_FOUND' });
    await server.close();
  });

  function insertFolder(
    name: string,
    normalizedPath: string,
    parentId: number | null,
    depth: number,
    rootId: number,
    imageCount: number,
    directImageCount: number,
    childFolderCount: number,
    extra: Partial<typeof album.$inferInsert> = {},
  ) {
    const now = new Date().toISOString();
    return connection.db
      .insert(album)
      .values({
        libraryId: 1,
        libraryRootId: rootId,
        parentId,
        name,
        normalizedPath,
        sortKey: createSortKey(name),
        depth,
        imageCount,
        directImageCount,
        childFolderCount,
        mediaCount: imageCount,
        directMediaCount: directImageCount,
        ...extra,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
  }
});
