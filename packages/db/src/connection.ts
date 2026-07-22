import Database from 'better-sqlite3';
import { join } from 'node:path';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema/index.js';

let dbInstance: BetterSQLite3Database<typeof schema> | null = null;
let sqliteInstance: Database.Database | null = null;

export type AlbumVaultDatabase = BetterSQLite3Database<typeof schema>;

export interface DbConnection {
  db: AlbumVaultDatabase;
  raw: Database.Database;
  close: () => void;
}

export function createConnection(dataDir: string): DbConnection {
  const dbPath = join(dataDir, 'albumvault.db');
  const sqlite = new Database(dbPath);

  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('cache_size = -64000');

  const db = drizzle(sqlite, { schema });
  sqliteInstance = sqlite;
  dbInstance = db;

  const close = () => {
    if (sqlite.open) {
      sqlite.close();
    }
    if (sqliteInstance === sqlite) {
      sqliteInstance = null;
      dbInstance = null;
    }
  };

  return { db, raw: sqlite, close };
}

export function getDb(): AlbumVaultDatabase {
  if (!dbInstance) {
    throw new Error('Database not initialized. Call createConnection() first.');
  }
  return dbInstance;
}
