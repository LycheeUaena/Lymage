export { createConnection, getDb } from './connection.js';
export type { AlbumVaultDatabase, DbConnection } from './connection.js';
export { eq, ne } from 'drizzle-orm';
export { runMigrations } from './migrate.js';
export { backupDatabase } from './backup.js';
export { acquireLock } from './lock.js';
export type { LockInfo } from './lock.js';
export * as schema from './schema/index.js';
