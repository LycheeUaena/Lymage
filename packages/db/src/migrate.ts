import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type * as schema from './schema/index.js';

export function runMigrations(
  db: BetterSQLite3Database<typeof schema>,
  migrationsDir: string,
): void {
  const journalPath = join(migrationsDir, 'meta', '_journal.json');
  if (!existsSync(journalPath)) {
    throw new Error('Migration journal not found: ' + journalPath);
  }

  migrate(db, { migrationsFolder: migrationsDir });
}
