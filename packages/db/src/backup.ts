import { readdirSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type Database from 'better-sqlite3';

const MAX_BACKUPS = 5;

export async function backupDatabase(
  database: Database.Database,
  dataDir: string,
): Promise<string | null> {
  const dbPath = join(dataDir, 'albumvault.db');
  if (!existsSync(dbPath)) {
    return null;
  }

  const backupsDir = join(dataDir, 'backups');
  mkdirSync(backupsDir, { recursive: true });

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = join(backupsDir, 'albumvault-' + timestamp + '.db');

  await database.backup(backupPath);

  const existing = readdirSync(backupsDir)
    .filter((file) => file.startsWith('albumvault-') && file.endsWith('.db'))
    .sort()
    .reverse();

  for (const old of existing.slice(MAX_BACKUPS)) {
    unlinkSync(join(backupsDir, old));
  }

  return backupPath;
}
