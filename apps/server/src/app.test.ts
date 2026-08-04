import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildServer } from './app.js';
import type { AppConfig } from '@albumvault/config';
import { createConnection, runMigrations } from '@albumvault/db';
import { album, library, libraryRoot } from '@albumvault/db/schema';
import { TrashUnavailableError } from './trash.js';
import type { DirectoryBrowser } from './directory-browser.js';
import { createSortKey } from './sort.js';
import { loginRemoteTestClient } from './test-auth.js';

const testConfig: AppConfig = {
  port: 3000,
  host: '127.0.0.1',
  dataDir: '.',
  logLevel: 'silent',
  scanConcurrencyPerDisk: 2,
};

describe('GET /health', () => {
  it('should return status, version, and requestId', async () => {
    const server = buildServer(testConfig);
    const response = await server.inject({
      method: 'GET',
      url: '/api/v1/health',
    });

    expect(response.statusCode).toBe(200);
    const body: Record<string, unknown> = response.json();
    expect(body).toHaveProperty('status', 'ok');
    expect(body).toHaveProperty('version', '1.0.1');
    expect(body).toHaveProperty('requestId');
    expect(typeof body.requestId).toBe('string');
  });
});

describe('Error handler', () => {
  it('should return unified error format for 404', async () => {
    const server = buildServer(testConfig);
    const response = await server.inject({
      method: 'GET',
      url: '/not-found',
    });

    expect(response.statusCode).toBe(404);
    const body: Record<string, unknown> = response.json();
    expect(body).toHaveProperty('code', 'NOT_FOUND');
    expect(body).toHaveProperty('message');
    expect(body).toHaveProperty('requestId');
  });

  it('should return validation errors in details', async () => {
    const server = buildServer(testConfig);

    server.post('/test', {
      schema: {
        body: {
          type: 'object',
          required: ['name'],
          properties: { name: { type: 'string' } },
        },
      },
      handler: async (_req, _reply) => {
        return { ok: true };
      },
    });

    const response = await server.inject({
      method: 'POST',
      url: '/test',
      payload: {},
    });

    expect(response.statusCode).toBe(400);
    const body: Record<string, unknown> = response.json();
    expect(body).toHaveProperty('code', 'VALIDATION_ERROR');
    expect(body).toHaveProperty('details');
  });

  it('should not expose internal error messages', async () => {
    const server = buildServer(testConfig);
    server.get('/failure', () => {
      throw new Error('sensitive database path');
    });

    const response = await server.inject({ method: 'GET', url: '/failure' });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'An internal server error occurred',
    });
    expect(response.body).not.toContain('sensitive database path');
  });

  it('should return TRASH_UNAVAILABLE when the system trash cannot be used', async () => {
    const server = buildServer(testConfig);
    server.delete('/trash-failure', () => {
      throw new TrashUnavailableError('C:\\media\\photo.jpg');
    });

    const response = await server.inject({ method: 'DELETE', url: '/trash-failure' });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      code: 'TRASH_UNAVAILABLE',
      message: 'An internal server error occurred',
    });
  });
});

describe('production web app', () => {
  it('serves assets and falls back to index.html for Vue routes', async () => {
    const webRoot = mkdtempSync(join(tmpdir(), 'albumvault-web-'));
    writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>AlbumVault</title>');
    writeFileSync(join(webRoot, 'app.js'), 'console.log("ready")');
    const server = buildServer(testConfig, undefined, {}, { webRoot });

    try {
      const asset = await server.inject({ method: 'GET', url: '/app.js' });
      expect(asset.statusCode).toBe(200);
      expect(asset.headers['content-type']).toContain('text/javascript');
      expect(asset.body).toContain('console.log');

      const route = await server.inject({
        method: 'GET',
        url: '/browse/3/folder/1426',
        headers: { accept: 'text/html' },
      });
      expect(route.statusCode).toBe(200);
      expect(route.body).toContain('<title>AlbumVault</title>');

      const api = await server.inject({
        method: 'GET',
        url: '/api/missing',
        headers: { accept: 'text/html' },
      });
      expect(api.statusCode).toBe(404);
      expect(api.json()).toMatchObject({ code: 'NOT_FOUND' });

      const traversal = await server.inject({
        method: 'GET',
        url: '/%2e%2e/package.json',
      });
      expect(traversal.statusCode).toBe(404);
    } finally {
      await server.close();
      await rm(webRoot, { recursive: true, force: true });
    }
  });
});

describe('local-only system directory routes', () => {
  const directoryBrowser: DirectoryBrowser = {
    listRoots: () => Promise.resolve([{ name: 'C:', path: 'C:/' }]),
    listDirectories: (path) => Promise.resolve({ currentPath: path, parentPath: null, items: [] }),
  };

  it('allows loopback requests and rejects remote requests', async () => {
    const server = buildServer(testConfig, undefined, { directoryBrowser });

    const local = await server.inject({ method: 'GET', url: '/api/v1/system/directories/roots' });
    expect(local.statusCode).toBe(200);
    expect(local.json()).toEqual({ items: [{ name: 'C:', path: 'C:/' }] });

    const remote = await server.inject({
      method: 'GET',
      url: '/api/v1/system/directories/roots',
      remoteAddress: '192.168.1.20',
    });
    expect(remote.statusCode).toBe(403);
    expect(remote.json()).toMatchObject({ code: 'LOCAL_ACCESS_REQUIRED' });
    await server.close();
  });
});

describe('GET /browse/libraries', () => {
  it('returns enabled library aggregates without filesystem metadata', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-browse-libraries-'));
    const connection = createConnection(dataDir);
    runMigrations(connection.db, resolve('drizzle/migrations'));
    const now = new Date().toISOString();
    const enabled = connection.db
      .insert(library)
      .values({
        name: 'Enabled',
        path: 'c:/private',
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
        path: 'd:/private',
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
        { libraryId: enabled.id, normalizedPath: 'c:/private/video' },
        { libraryId: enabled.id, normalizedPath: 'c:/private/image' },
        { libraryId: disabled.id, normalizedPath: 'd:/private' },
      ])
      .returning()
      .all();
    const videoRoot = roots[0]!;
    const imageRoot = roots[1]!;
    const disabledRoot = roots[2]!;
    connection.db
      .insert(album)
      .values([
        {
          libraryId: enabled.id,
          libraryRootId: videoRoot.id,
          name: 'A video',
          normalizedPath: 'c:/private/video/a',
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
          normalizedPath: 'c:/private/image/b',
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
          libraryId: disabled.id,
          libraryRootId: disabledRoot.id,
          name: 'Hidden',
          normalizedPath: 'd:/private/hidden',
          sortKey: createSortKey('Hidden'),
          depth: 1,
          imageCount: 9,
          mediaCount: 9,
          createdAt: now,
          updatedAt: now,
        },
      ])
      .run();
    const config = { ...testConfig, dataDir };
    const server = buildServer(config, connection);
    await server.ready();
    expect(server.hasRoute({ method: 'GET', url: '/api/v1/media/:id' })).toBe(true);
    expect(server.hasRoute({ method: 'GET', url: '/api/v1/media/:id/original' })).toBe(true);
    expect(server.hasRoute({ method: 'DELETE', url: '/api/v1/media/:id' })).toBe(true);

    try {
      const cookie = await loginRemoteTestClient(server);
      const response = await server.inject({
        method: 'GET',
        url: '/api/v1/browse/libraries',
        remoteAddress: '192.168.1.20',
        headers: { cookie },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        items: [
          {
            id: enabled.id,
            name: 'Enabled',
            imageCount: 3,
            videoCount: 2,
            mediaCount: 5,
            coverMediaId: 30,
            coverMediaType: 'image',
          },
        ],
      });
      expect(response.body).not.toMatch(/normalizedPath|roots|c:\/|d:\//i);
    } finally {
      await server.close();
      connection.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
