import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { createConnection, runMigrations } from '@albumvault/db';
import type { AppConfig } from '@albumvault/config';
import { buildServer } from './app.js';
import { withOpenApiResources } from './openapi-resource.js';

const currentDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(currentDir, '..', '..', '..');
const snapshotPath = join(repoRoot, 'docs', 'openapi.yaml');

export async function generateOpenApi(): Promise<string> {
  const dataDir = await mkdtemp(join(tmpdir(), 'albumvault-openapi-'));
  const config: AppConfig = {
    port: 3000,
    host: '127.0.0.1',
    dataDir,
    logLevel: 'silent',
    scanConcurrencyPerDisk: 2,
  };

  return withOpenApiResources(
    dataDir,
    () => createConnection(dataDir),
    (connection) => {
      runMigrations(connection.db, join(repoRoot, 'drizzle', 'migrations'));
      return buildServer(config, connection);
    },
    async (server) => {
      await server.ready();
      return stringify(server.swagger(), { lineWidth: 0 });
    },
    (path) => rm(path, { recursive: true, force: true }),
  );
}

async function main(): Promise<void> {
  const generated = await generateOpenApi();
  if (process.argv.includes('--write')) {
    await writeFile(snapshotPath, generated, 'utf8');
    process.stdout.write(`Wrote ${snapshotPath}\n`);
    return;
  }

  const committed = await readFile(snapshotPath, 'utf8');
  if (committed !== generated) {
    process.stderr.write('docs/openapi.yaml is stale. Run pnpm openapi:generate.\n');
    process.exitCode = 1;
  } else {
    process.stdout.write('docs/openapi.yaml matches the runtime route schemas.\n');
  }
}

void main();
