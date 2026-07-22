import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AppConfig } from '@albumvault/config';
import { createConnection, runMigrations } from '@albumvault/db';
import { buildServer } from './app.js';

const testConfig: AppConfig = {
  port: 3000,
  host: '127.0.0.1',
  dataDir: '.',
  logLevel: 'silent',
  scanConcurrencyPerDisk: 2,
};

describe('OpenAPI contract', () => {
  it('is generated from registered route schemas', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-openapi-test-'));
    let connection: ReturnType<typeof createConnection> | undefined;
    let server: ReturnType<typeof buildServer> | undefined;
    try {
      connection = createConnection(dataDir);
      runMigrations(connection.db, resolve('drizzle/migrations'));
      server = buildServer(testConfig, connection);
      await server.ready();

      const swagger = (server as unknown as { swagger?: () => unknown }).swagger;
      expect(swagger).toBeTypeOf('function');

      const document = swagger?.() as {
        openapi?: string;
        paths?: Record<string, unknown>;
      };
      expect(document.openapi).toBe('3.1.0');
      expect(document.paths).toHaveProperty('/api/v1/health');
      expect(document.paths).toHaveProperty('/api/v1/browse/libraries');
      expect(document.paths).toHaveProperty('/api/v1/libraries/{id}/top-folders');
      expect(document.paths).toHaveProperty('/api/v1/libraries/{id}/roots');
      expect(document.paths).toHaveProperty('/api/v1/library-roots/{id}/folders');
      expect(document.paths).toHaveProperty('/api/v1/folders/{id}');
      expect(document.paths).toHaveProperty('/api/v1/folders/{id}/siblings');
      expect(document.paths).toHaveProperty('/api/v1/folders/{id}/children');
      expect(document.paths).toHaveProperty('/api/v1/folders/{id}/images');
      expect(document.paths).toHaveProperty('/api/v1/folders/{id}/media');
      expect(document.paths).toHaveProperty('/api/v1/media/{id}');
      expect(document.paths).toHaveProperty('/api/v1/media/{id}/thumbnail');
      expect(document.paths).toHaveProperty('/api/v1/media/{id}/original');
      expect(document.paths).toHaveProperty('/api/v1/system/directories/roots');
      expect(document.paths).toHaveProperty('/api/v1/system/directories');
      const paths = document.paths as Record<
        string,
        Record<string, { responses?: Record<string, unknown> }>
      >;
      expect(paths['/api/v1/libraries']?.post?.responses).toHaveProperty('403');
      expect(paths['/api/v1/scan-jobs']?.post?.responses).toHaveProperty('403');
      expect(paths['/api/v1/scan-jobs']?.get?.responses).toHaveProperty('403');
      expect(paths['/api/v1/images/{id}']?.delete?.responses).toHaveProperty('403');
      const mediaDeleteResponses = paths['/api/v1/media/{id}']?.delete?.responses;
      expect(mediaDeleteResponses).toHaveProperty('200');
      expect(mediaDeleteResponses).toHaveProperty('400');
      expect(mediaDeleteResponses).toHaveProperty('403');
      expect(mediaDeleteResponses).toHaveProperty('404');
      expect(mediaDeleteResponses).toHaveProperty('409');
      expect(mediaDeleteResponses).toHaveProperty('503');
      expect(paths['/api/v1/albums/{id}']?.delete?.responses).toHaveProperty('403');
    } finally {
      try {
        await server?.close();
      } finally {
        try {
          connection?.close();
        } finally {
          rmSync(dataDir, { recursive: true, force: true });
        }
      }
    }
  });
});
