import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createConnection, runMigrations, type DbConnection } from '@albumvault/db';
import type { TrashProbeFs, TrashService } from './trash.js';
import { buildServer } from './app.js';
import { loginRemoteTestClient } from './test-auth.js';
import { createLibraryService } from './library.js';
import { normalizePath } from './path.js';
import type { AppConfig } from '@albumvault/config';
import type { Library, LibraryList } from '@albumvault/contracts';
import { album } from '@albumvault/db/schema';

const testConfig: AppConfig = {
  port: 3000,
  host: '127.0.0.1',
  dataDir: '.',
  logLevel: 'silent',
  scanConcurrencyPerDisk: 2,
};

const probeFs: TrashProbeFs = {
  mkdir: () => Promise.resolve(),
  writeFile: () => Promise.resolve(),
  rm: () => Promise.resolve(),
};

const availableTrash: TrashService = {
  moveToTrash: () => Promise.resolve(),
};

describe('Library configuration', () => {
  let connection: DbConnection;
  let dataDir: string;
  let firstRoot: string;
  let secondRoot: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'albumvault-library-db-'));
    firstRoot = mkdtempSync(join(tmpdir(), 'albumvault-library-root-'));
    secondRoot = mkdtempSync(join(tmpdir(), 'albumvault-library-root-'));
    connection = createConnection(dataDir);
    runMigrations(connection.db, resolve('drizzle/migrations'));
  });

  afterEach(async () => {
    connection.close();
    await Promise.all([
      rm(dataDir, { recursive: true, force: true }),
      rm(firstRoot, { recursive: true, force: true }),
      rm(secondRoot, { recursive: true, force: true }),
    ]);
  });

  function service(trashService: TrashService = availableTrash) {
    return createLibraryService(connection.db, trashService, { trashProbeFs: probeFs });
  }

  it('creates and reads a complete multi-root DTO with defaults', async () => {
    const created = await service().create({
      name: 'Photos',
      type: 'album',
      roots: [firstRoot, secondRoot],
    });

    expect(created).toMatchObject({
      name: 'Photos',
      type: 'album',
      recursive: true,
      enabled: true,
      excludePatterns: [],
      trashCapability: 'available',
      trashUnavailableReason: null,
    });
    expect(typeof created.id).toBe('number');
    expect(created.roots).toHaveLength(2);
    expect((await service().list())[0]).toEqual(created);
  });

  it('defaults scanVideos to false in the DTO and database', async () => {
    const created = await service().create({
      name: 'Photos',
      type: 'album',
      roots: [firstRoot],
    });

    expect(created.scanVideos).toBe(false);
    expect(
      connection.raw
        .prepare('SELECT scan_videos AS scanVideos FROM library WHERE id = ?')
        .get(created.id),
    ).toEqual({ scanVideos: 0 });
  });

  it('deletes a library containing nested albums', async () => {
    const created = await service().create({
      name: 'Nested folders',
      type: 'album',
      roots: [firstRoot],
    });
    const parent = connection.db
      .insert(album)
      .values({
        libraryId: created.id,
        name: 'Parent',
        normalizedPath: normalizePath(join(firstRoot, 'Parent')),
        sortKey: 'parent',
        depth: 1,
      })
      .returning({ id: album.id })
      .get();
    const child = connection.db
      .insert(album)
      .values({
        libraryId: created.id,
        parentId: parent.id,
        name: 'Child',
        normalizedPath: normalizePath(join(firstRoot, 'Parent', 'Child')),
        sortKey: 'child',
        depth: 2,
      })
      .returning({ id: album.id })
      .get();
    connection.db
      .insert(album)
      .values({
        libraryId: created.id,
        parentId: child.id,
        name: 'Grandchild',
        normalizedPath: normalizePath(join(firstRoot, 'Parent', 'Child', 'Grandchild')),
        sortKey: 'grandchild',
        depth: 3,
      })
      .run();

    await expect(service().delete(created.id)).resolves.toBeUndefined();
    expect(
      connection.raw.prepare('select count(*) as count from library where id = ?').get(created.id),
    ).toEqual({
      count: 0,
    });
    expect(
      connection.raw
        .prepare('select count(*) as count from album where library_id = ?')
        .get(created.id),
    ).toEqual({ count: 0 });
  });

  it('persists scanVideos true and returns it consistently from create, list, and getById', async () => {
    const created = await service().create({
      name: 'Videos',
      type: 'album',
      roots: [firstRoot],
      scanVideos: true,
    });

    expect(created.scanVideos).toBe(true);
    expect((await service().list())[0]?.scanVideos).toBe(true);
    await expect(service().getById(created.id)).resolves.toMatchObject({ scanVideos: true });
    expect(
      connection.raw
        .prepare('SELECT scan_videos AS scanVideos FROM library WHERE id = ?')
        .get(created.id),
    ).toEqual({ scanVideos: 1 });
  });

  it('updates scanVideos in both directions and preserves it when omitted', async () => {
    const created = await service().create({
      name: 'Mixed media',
      type: 'album',
      roots: [firstRoot],
      scanVideos: true,
    });

    const disabled = await service().update(created.id, { scanVideos: false });
    expect(disabled.scanVideos).toBe(false);
    expect(
      connection.raw
        .prepare('SELECT scan_videos AS scanVideos FROM library WHERE id = ?')
        .get(created.id),
    ).toEqual({ scanVideos: 0 });

    const enabled = await service().update(created.id, { scanVideos: true });
    expect(enabled.scanVideos).toBe(true);
    const preserved = await service().update(created.id, { name: 'Renamed' });
    expect(preserved.scanVideos).toBe(true);
  });

  it('rejects duplicate, nested, and cross-library overlapping roots', async () => {
    const nested = join(firstRoot, 'nested');
    await mkdir(nested);

    await expect(
      service().create({
        name: 'Nested roots',
        type: 'album',
        roots: [firstRoot, nested],
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT', statusCode: 409 });

    await service().create({ name: 'First', type: 'album', roots: [firstRoot] });
    await expect(
      service().create({
        name: 'Duplicate',
        type: 'album',
        roots: [firstRoot],
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      service().create({
        name: 'Nested',
        type: 'album',
        roots: [nested],
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('rejects two mount aliases that resolve to the same canonical root', async () => {
    const canonicalRoot = join(firstRoot, 'canonical');
    await mkdir(canonicalRoot);
    const aliasFs = {
      realpath: () => Promise.resolve(canonicalRoot),
      stat: () => Promise.resolve({ isDirectory: () => true }),
      access: () => Promise.resolve(),
    };
    const aliasService = createLibraryService(connection.db, availableTrash, {
      pathFs: aliasFs,
      trashProbeFs: probeFs,
    });

    await aliasService.create({
      name: 'First alias',
      type: 'album',
      roots: ['C:/CloudDrive/115'],
    });
    await expect(
      aliasService.create({
        name: 'Second alias',
        type: 'album',
        roots: ['D:/CloudDrive/115'],
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT', statusCode: 409 });
  });

  it('rejects overlapping UNC roots written with different separator forms', async () => {
    const uncService = createLibraryService(connection.db, availableTrash, {
      pathFs: {
        realpath: (path) => Promise.resolve(path),
        stat: () => Promise.resolve({ isDirectory: () => true }),
        access: () => Promise.resolve(),
      },
      trashProbeFs: probeFs,
    });

    await uncService.create({
      name: 'UNC root',
      type: 'album',
      roots: ['\\\\Server\\Share\\Media'],
    });
    await expect(
      uncService.create({
        name: 'Nested UNC root',
        type: 'album',
        roots: ['//SERVER/SHARE/MEDIA/Nested'],
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT', statusCode: 409 });
  });

  it('persists a canonical CloudDrive mount and enables provider-side direct deletion', async () => {
    const canonicalRoot = join(firstRoot, 'CloudDrive', '115');
    await mkdir(canonicalRoot, { recursive: true });
    const unavailableTrash: TrashService = {
      moveToTrash: () => Promise.reject(new Error('mounted filesystem has no recycle bin')),
    };
    const mountedService = createLibraryService(connection.db, unavailableTrash, {
      pathFs: {
        realpath: () => Promise.resolve(canonicalRoot),
        stat: () => Promise.resolve({ isDirectory: () => true }),
        access: () => Promise.resolve(),
      },
      trashProbeFs: probeFs,
    });

    const created = await mountedService.create({
      name: 'Cloud media',
      type: 'album',
      roots: ['C:/CloudDrive/115'],
    });

    expect(created.roots).toEqual([normalizePath(canonicalRoot)]);
    expect(created.trashCapability).toBe('direct');
    expect(created.trashUnavailableReason).toBeNull();
    expect(JSON.stringify(created)).not.toContain('mounted filesystem has no recycle bin');
  });

  it('rejects an invalid root with a stable validation error', async () => {
    await expect(
      service().create({
        name: 'Missing',
        type: 'album',
        roots: [join(firstRoot, 'missing')],
      }),
    ).rejects.toMatchObject({
      code: 'DIRECTORY_NOT_ACCESSIBLE',
      statusCode: 403,
      message: 'Path does not exist',
    });
  });

  it('preserves path validation categories for non-directories and malformed roots', async () => {
    const sourceFile = join(firstRoot, 'not-a-directory.jpg');
    await writeFile(sourceFile, 'not a root');

    await expect(
      service().create({ name: 'File root', type: 'album', roots: [sourceFile] }),
    ).rejects.toMatchObject({ code: 'PATH_NOT_DIRECTORY', statusCode: 400 });
    await expect(
      service().create({ name: 'Relative root', type: 'album', roots: ['relative/media'] }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 });
  });

  it('keeps an existing library unchanged when a replacement mount is offline', async () => {
    const created = await service().create({
      name: 'Existing media',
      type: 'album',
      roots: [firstRoot],
    });
    const offline = Object.assign(new Error('CloudDrive mount is offline'), { code: 'EIO' });
    const offlineService = createLibraryService(connection.db, availableTrash, {
      pathFs: {
        realpath: () => Promise.reject(offline),
        stat: () => Promise.reject(offline),
        access: () => Promise.reject(offline),
      },
      trashProbeFs: probeFs,
    });

    await expect(
      offlineService.update(created.id, {
        name: 'Must not persist',
        roots: ['C:/CloudDrive/offline'],
      }),
    ).rejects.toMatchObject({ code: 'DIRECTORY_NOT_ACCESSIBLE', statusCode: 403 });
    await expect(service().getById(created.id)).resolves.toMatchObject({
      name: 'Existing media',
      roots: created.roots,
    });
  });

  it('does not expose the raw trash capability failure reason', async () => {
    const unavailableTrash: TrashService = {
      moveToTrash: () => Promise.reject(new Error(`trash failed at ${firstRoot}`)),
    };
    const created = await service(unavailableTrash).create({
      name: 'Photos',
      type: 'album',
      roots: [firstRoot],
    });

    expect(created.trashCapability).toBe('unavailable');
    expect(created.trashUnavailableReason).toBe('当前媒体库暂时无法使用系统回收站。');
    expect(JSON.stringify(created)).not.toContain(firstRoot);
  });

  it('returns the typed directory accessibility error through the HTTP API', async () => {
    const app = buildServer(testConfig, connection, {
      trashService: availableTrash,
      libraryServiceOptions: { trashProbeFs: probeFs },
    });

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/libraries',
      payload: { name: 'Offline mount', type: 'album', roots: [join(firstRoot, 'offline')] },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      code: 'DIRECTORY_NOT_ACCESSIBLE',
      message: 'Path does not exist',
    });
    await app.close();
  });

  it('updates roots and fields while preserving complete DTO types', async () => {
    const created = await service().create({
      name: 'Old',
      type: 'album',
      roots: [firstRoot],
    });
    const updated = await service().update(created.id, {
      name: 'New',
      roots: [secondRoot],
      recursive: false,
      enabled: false,
      excludePatterns: ['*.tmp'],
    });

    expect(updated).toMatchObject({
      name: 'New',
      recursive: false,
      enabled: false,
      excludePatterns: ['*.tmp'],
    });
    expect(updated.roots).toHaveLength(1);
    expect(updated.roots[0]).toContain('albumvault-library-root-');
  });

  it('deletes only configuration and cascades roots without touching source files', async () => {
    const sourceFile = join(firstRoot, 'source.txt');
    await writeFile(sourceFile, 'keep me');
    const created = await service().create({
      name: 'Photos',
      type: 'album',
      roots: [firstRoot],
    });

    await service().delete(created.id);

    expect(existsSync(sourceFile)).toBe(true);
    expect(connection.raw.prepare('SELECT count(*) AS count FROM library_root').get()).toEqual({
      count: 0,
    });
    await expect(service().getById(created.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('invalidates browse caches after create, update, and delete using preserved folder ids', async () => {
    const cacheInvalidator = {
      invalidateLibrary: vi.fn(),
      invalidateMedia: vi.fn().mockResolvedValue(undefined),
    };
    const cachedService = createLibraryService(connection.db, availableTrash, {
      trashProbeFs: probeFs,
      cacheInvalidator,
    });
    const created = await cachedService.create({
      name: 'Cached',
      type: 'album',
      roots: [firstRoot],
    });
    const now = new Date().toISOString();
    const folder = connection.db
      .insert(album)
      .values({
        libraryId: created.id,
        name: 'Folder',
        normalizedPath: normalizePath(join(firstRoot, 'Folder')),
        sortKey: 'folder',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    await cachedService.update(created.id, { name: 'Renamed' });
    await cachedService.delete(created.id);

    expect(cacheInvalidator.invalidateLibrary.mock.calls).toEqual([
      [created.id, []],
      [created.id, [folder.id]],
      [created.id, [folder.id]],
    ]);
  });

  it('exposes contract-aligned CRUD routes and unified errors', async () => {
    const app = buildServer(testConfig, connection, {
      trashService: availableTrash,
      libraryServiceOptions: { trashProbeFs: probeFs },
    });

    const createResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/libraries',
      payload: { name: 'Photos', type: 'album', roots: [firstRoot] },
    });
    expect(createResponse.statusCode).toBe(201);
    const created = createResponse.json<Library>();
    expect(created.roots).toHaveLength(1);
    expect(created).toMatchObject({ recursive: true, enabled: true });

    const listResponse = await app.inject({ method: 'GET', url: '/api/v1/libraries' });
    expect(listResponse.json<LibraryList>()).toEqual({ items: [created] });

    const patchResponse = await app.inject({
      method: 'PATCH',
      url: `/api/v1/libraries/${String(created.id)}`,
      payload: { name: 'Updated' },
    });
    expect(patchResponse.statusCode).toBe(200);
    expect(patchResponse.json<Library>().name).toBe('Updated');

    const invalidResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/libraries',
      payload: { name: 'Invalid', path: firstRoot },
    });
    expect(invalidResponse.statusCode).toBe(400);
    const invalidBody = invalidResponse.json<Record<string, unknown>>();
    expect(invalidBody.code).toBe('VALIDATION_ERROR');
    expect(typeof invalidBody.requestId).toBe('string');

    const deleteResponse = await app.inject({
      method: 'DELETE',
      url: `/api/v1/libraries/${String(created.id)}`,
    });
    expect(deleteResponse.statusCode).toBe(204);
    const missingResponse = await app.inject({
      method: 'GET',
      url: `/api/v1/libraries/${String(created.id)}`,
    });
    expect(missingResponse.statusCode).toBe(404);
    expect(missingResponse.json<Record<string, unknown>>()).toMatchObject({ code: 'NOT_FOUND' });

    await app.close();
  });

  it('patches scanVideos through the loopback HTTP API', async () => {
    const app = buildServer(testConfig, connection, {
      trashService: availableTrash,
      libraryServiceOptions: { trashProbeFs: probeFs },
    });
    const created = await service().create({
      name: 'Photos',
      type: 'album',
      roots: [firstRoot],
    });

    const enabledResponse = await app.inject({
      method: 'PATCH',
      url: `/api/v1/libraries/${String(created.id)}`,
      payload: { scanVideos: true },
    });
    expect(enabledResponse.statusCode).toBe(200);
    expect(enabledResponse.json<Library>().scanVideos).toBe(true);

    const disabledResponse = await app.inject({
      method: 'PATCH',
      url: `/api/v1/libraries/${String(created.id)}`,
      payload: { scanVideos: false },
    });
    expect(disabledResponse.statusCode).toBe(200);
    expect(disabledResponse.json<Library>().scanVideos).toBe(false);

    await app.close();
  });

  it('rejects remote library mutations without changing the library', async () => {
    const app = buildServer(testConfig, connection, {
      trashService: availableTrash,
      libraryServiceOptions: { trashProbeFs: probeFs },
    });
    const created = await service().create({
      name: 'Photos',
      type: 'album',
      roots: [firstRoot],
    });
    const cookie = await loginRemoteTestClient(app);

    const patchResponse = await app.inject({
      method: 'PATCH',
      url: `/api/v1/libraries/${String(created.id)}`,
      remoteAddress: '192.168.1.20',
      headers: { cookie },
      payload: { name: 'Remote update' },
    });
    expect(patchResponse.statusCode).toBe(403);
    expect(patchResponse.json()).toMatchObject({ code: 'LOCAL_ACCESS_REQUIRED' });

    const deleteResponse = await app.inject({
      method: 'DELETE',
      url: `/api/v1/libraries/${String(created.id)}`,
      remoteAddress: '192.168.1.20',
      headers: { cookie },
    });
    expect(deleteResponse.statusCode).toBe(403);
    expect(deleteResponse.json()).toMatchObject({ code: 'LOCAL_ACCESS_REQUIRED' });
    const scanListResponse = await app.inject({
      method: 'GET',
      url: '/api/v1/scan-jobs',
      remoteAddress: '192.168.1.20',
      headers: { cookie },
    });
    expect(scanListResponse.statusCode).toBe(403);
    expect(scanListResponse.json()).toMatchObject({ code: 'LOCAL_ACCESS_REQUIRED' });
    await expect(service().getById(created.id)).resolves.toMatchObject({ name: 'Photos' });

    await app.close();
  });

  it('exposes a path-free library list to remote browse clients', async () => {
    const app = buildServer(testConfig, connection, {
      trashService: availableTrash,
      libraryServiceOptions: { trashProbeFs: probeFs },
    });
    const created = await service().create({
      name: 'Photos',
      type: 'album',
      roots: [firstRoot],
    });
    const cookie = await loginRemoteTestClient(app);

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/browse/libraries',
      remoteAddress: '192.168.1.20',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [
        {
          id: created.id,
          name: 'Photos',
          imageCount: 0,
          videoCount: 0,
          mediaCount: 0,
          coverMediaId: null,
          coverMediaType: null,
        },
      ],
    });
    expect(response.body).not.toContain(firstRoot);

    await app.close();
  });
});
