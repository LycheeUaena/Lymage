import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createConnection, runMigrations, type DbConnection } from '@albumvault/db';
import { buildServer } from './app.js';
import type { AppConfig } from '@albumvault/config';
import { loginRemoteTestClient } from './test-auth.js';

const config: AppConfig = {
  port: 0,
  host: '127.0.0.1',
  dataDir: '.',
  logLevel: 'silent',
  scanConcurrencyPerDisk: 1,
};

describe('application settings routes', () => {
  let directory: string;
  let connection: DbConnection;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'albumvault-settings-'));
    connection = createConnection(directory);
    runMigrations(connection.db, resolve('drizzle/migrations'));
  });
  afterEach(async () => {
    connection.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('persists the smart cover switch and keeps it local-only', async () => {
    const detector = { detect: vi.fn(() => Promise.resolve([])) };
    const server = buildServer(config, connection, { faceDetector: detector });
    expect((await server.inject({ method: 'GET', url: '/api/v1/settings' })).json()).toEqual({
      smartFolderCoversEnabled: false,
    });
    expect(
      (await server.inject({ method: 'GET', url: '/api/v1/settings/smart-cover-progress' })).json(),
    ).toEqual({
      status: 'idle',
      processedFolders: 0,
      totalFolders: 0,
      currentLibraryId: null,
      analyzedImages: 0,
      reusedAnalyses: 0,
      inheritedFolders: 0,
      skippedFolders: 0,
    });
    const updated = await server.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      payload: { smartFolderCoversEnabled: true },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toEqual({ smartFolderCoversEnabled: true });
    expect((await server.inject({ method: 'GET', url: '/api/v1/settings' })).json()).toEqual({
      smartFolderCoversEnabled: true,
    });
    const cookie = await loginRemoteTestClient(server, '192.168.1.9');
    const remote = await server.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      remoteAddress: '192.168.1.9',
      headers: { cookie },
      payload: { smartFolderCoversEnabled: false },
    });
    expect(remote.statusCode).toBe(403);
    await server.close();
  });
});
