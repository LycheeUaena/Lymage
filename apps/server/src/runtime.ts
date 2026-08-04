import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, type AppConfig } from '@albumvault/config';
import {
  acquireLock,
  backupDatabase,
  createConnection,
  runMigrations,
  type DbConnection,
} from '@albumvault/db';
import { buildServer } from './app.js';
import { createDbStore, createThumbnailService } from './thumbnail.js';
import { publishLanService, type LanDiscoveryPublisher } from './lan-discovery.js';

const currentDir = dirname(fileURLToPath(import.meta.url));

export interface StartAlbumVaultServerOptions {
  config?: AppConfig;
  host?: string;
  onUpdateApply?: (update: { archivePath: string; version: string }) => void;
  port?: number;
  webRoot?: string;
  migrationsDir?: string;
}

export interface RunningAlbumVaultServer {
  url: string;
  close: () => Promise<void>;
}

function serverUrl(address: ReturnType<ReturnType<typeof buildServer>['server']['address']>): string {
  if (!address || typeof address === 'string') {
    throw new Error('Server did not expose a TCP address');
  }
  const host = address.address === '::' || address.address === '0.0.0.0' ? '127.0.0.1' : address.address;
  const displayHost = host.includes(':') ? '[' + host + ']' : host;
  return 'http://' + displayHost + ':' + String(address.port);
}

export async function startAlbumVaultServer(
  options: StartAlbumVaultServerOptions = {},
): Promise<RunningAlbumVaultServer> {
  const baseConfig = options.config ?? loadConfig();
  const port = options.port ?? baseConfig.port;
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error('Runtime port must be an integer between 0 and 65535');
  }

  const config: AppConfig = {
    ...baseConfig,
    host: options.host ?? baseConfig.host,
    port,
  };
  const migrationsDir = options.migrationsDir ?? resolve(currentDir, '..', '..', '..', 'drizzle', 'migrations');
  const lock = acquireLock(config.dataDir);
  let connection: DbConnection | null = null;
  let server: ReturnType<typeof buildServer> | null = null;
  let lanDiscovery: LanDiscoveryPublisher | null = null;
  let closePromise: Promise<void> | null = null;

  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      try {
        try {
          await lanDiscovery?.close();
        } catch {
          // LAN discovery cleanup is best effort during shutdown.
        } finally {
          lanDiscovery = null;
        }
        await server?.close();
      } finally {
        connection?.close();
        connection = null;
        lock.release();
      }
    })();
    return closePromise;
  };

  try {
    connection = createConnection(config.dataDir);
    await backupDatabase(connection.raw, config.dataDir);
    runMigrations(connection.db, migrationsDir);
    server = buildServer(config, connection, { onUpdateApply: options.onUpdateApply }, { webRoot: options.webRoot });

    try {
      const thumbnailService = createThumbnailService(createDbStore(connection.db), config.dataDir);
      const cleaned = await thumbnailService.cleanupStaleTempFiles();
      if (cleaned > 0) {
        server.log.info({ cleanedStaleTempFiles: cleaned }, 'Cleaned up stale thumbnail temp files');
      }
    } catch {
      // Stale-cache cleanup is best effort and must not prevent startup.
    }

    await server.listen({ port: config.port, host: config.host });
    const address = server.server.address();
    const url = serverUrl(address);
    if (address && typeof address !== 'string') {
      try {
        lanDiscovery = publishLanService(address.port);
        server.log.info({ port: address.port }, 'LAN service discovery published');
      } catch (reason) {
        server.log.warn({ err: reason }, 'Could not publish LAN service discovery');
      }
    }
    server.log.info({ url }, 'Server started');
    return { url, close };
  } catch (error) {
    await close();
    throw error;
  }
}
