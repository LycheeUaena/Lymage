import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { backupDatabase } from './backup.js';
import { tmpdir } from 'node:os';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

describe('backupDatabase', () => {
  it('should create a consistent SQLite backup', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-backup-'));
    const database = new Database(join(dataDir, 'albumvault.db'));
    database.exec('CREATE TABLE item (id INTEGER PRIMARY KEY, name TEXT NOT NULL)');
    database.prepare('INSERT INTO item (name) VALUES (?)').run('preserved');

    const backupPath = await backupDatabase(database, dataDir);
    database.close();
    if (!backupPath) {
      throw new Error('Backup path was not returned');
    }
    expect(existsSync(backupPath)).toBe(true);

    const backup = new Database(backupPath, { readonly: true });
    const row = backup.prepare('SELECT name FROM item').get() as { name: string };
    expect(row.name).toBe('preserved');
    backup.close();
  });

  it('should keep only the five newest backups', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-backup-prune-'));
    const database = new Database(join(dataDir, 'albumvault.db'));
    database.exec('CREATE TABLE item (id INTEGER PRIMARY KEY)');

    for (let index = 0; index < 7; index += 1) {
      await backupDatabase(database, dataDir);
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    database.close();

    expect(readdirSync(join(dataDir, 'backups'))).toHaveLength(5);
  });
});
