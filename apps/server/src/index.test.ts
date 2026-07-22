import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { buildServer } from './app.js';
import { startAlbumVaultServer } from './runtime.js';

describe('server lifecycle', () => {
  it('should close cleanly before listening', async () => {
    const server = buildServer({
      port: 3000,
      host: '127.0.0.1',
      dataDir: '.',
      logLevel: 'silent',
      scanConcurrencyPerDisk: 2,
    });

    await expect(server.close()).resolves.toBeUndefined();
  });
});

describe('packaged server runtime', () => {
  it('supports an operating-system assigned loopback port and closes cleanly', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-runtime-'));
    const running = await startAlbumVaultServer({
      config: {
        port: 3000,
        host: '0.0.0.0',
        dataDir,
        logLevel: 'silent',
        scanConcurrencyPerDisk: 2,
      },
      host: '127.0.0.1',
      port: 0,
      migrationsDir: resolve('drizzle/migrations'),
    });

    try {
      expect(running.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      const response = await fetch(running.url + '/api/v1/health');
      expect(response.status).toBe(200);
    } finally {
      await running.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
