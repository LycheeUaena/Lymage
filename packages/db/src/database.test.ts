import { afterEach, describe, expect, it } from 'vitest';
import { createConnection, type DbConnection } from './connection.js';
import { runMigrations } from './migrate.js';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

interface MigrationFixture {
  tag: string;
  when: number;
  sql: string;
}

function writeMigrations(directory: string, migrations: MigrationFixture[]): void {
  const metaDir = join(directory, 'meta');
  mkdirSync(metaDir, { recursive: true });

  for (const migration of migrations) {
    writeFileSync(join(directory, migration.tag + '.sql'), migration.sql);
  }

  writeFileSync(
    join(metaDir, '_journal.json'),
    JSON.stringify({
      version: '7',
      dialect: 'sqlite',
      entries: migrations.map((migration, index) => ({
        idx: index,
        version: '6',
        when: migration.when,
        tag: migration.tag,
        breakpoints: true,
      })),
    }),
  );
}

describe('database', () => {
  const connections: DbConnection[] = [];

  function connect(dataDir: string): DbConnection {
    const connection = createConnection(dataDir);
    connections.push(connection);
    return connection;
  }

  afterEach(() => {
    for (const connection of connections.splice(0)) {
      connection.close();
    }
  });

  it('should persist data in a file database', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-db-persist-'));
    const first = connect(dataDir);
    first.raw.exec('CREATE TABLE persisted (id INTEGER PRIMARY KEY, name TEXT NOT NULL)');
    first.raw.prepare('INSERT INTO persisted (name) VALUES (?)').run('saved');
    first.close();

    const second = connect(dataDir);
    const row = second.raw.prepare('SELECT name FROM persisted').get() as { name: string };
    expect(row.name).toBe('saved');
  });

  it('should enable required SQLite pragmas', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-db-pragma-'));
    const connection = connect(dataDir);

    expect(connection.raw.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(connection.raw.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(connection.raw.pragma('busy_timeout', { simple: true })).toBe(5000);
  });

  it('should apply only pending migrations', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-db-migrate-'));
    const migrationsDir = join(dataDir, 'migrations');
    const first: MigrationFixture = {
      tag: '0001_first',
      when: 1_000,
      sql: 'CREATE TABLE first_table (id INTEGER PRIMARY KEY);',
    };
    writeMigrations(migrationsDir, [first]);

    const connection = connect(dataDir);
    runMigrations(connection.db, migrationsDir);
    runMigrations(connection.db, migrationsDir);

    const second: MigrationFixture = {
      tag: '0002_second',
      when: 2_000,
      sql: 'CREATE TABLE second_table (id INTEGER PRIMARY KEY);',
    };
    writeMigrations(migrationsDir, [first, second]);
    runMigrations(connection.db, migrationsDir);

    const firstExists = connection.raw
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='first_table'")
      .get();
    const secondExists = connection.raw
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='second_table'")
      .get();
    const applied = connection.raw
      .prepare('SELECT count(*) AS count FROM __drizzle_migrations')
      .get() as { count: number };

    expect(firstExists).toBeTruthy();
    expect(secondExists).toBeTruthy();
    expect(applied.count).toBe(2);
  });

  it('should reject a missing migration journal', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-db-no-journal-'));
    const connection = connect(dataDir);

    expect(() => {
      runMigrations(connection.db, join(dataDir, 'missing'));
    }).toThrow('Migration journal not found');
  });

  it('backfills legacy library paths into library roots with cascade deletion', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-db-library-roots-'));
    const migrationsDir = join(dataDir, 'migrations');
    const initial: MigrationFixture = {
      tag: '0001_initial',
      when: 1_000,
      sql: readFileSync(resolve('drizzle/migrations/0001_initial.sql'), 'utf8'),
    };
    const libraryConfiguration: MigrationFixture = {
      tag: '0002_library_configuration',
      when: 2_000,
      sql: readFileSync(resolve('drizzle/migrations/0002_library_configuration.sql'), 'utf8'),
    };

    writeMigrations(migrationsDir, [initial]);
    const connection = connect(dataDir);
    runMigrations(connection.db, migrationsDir);
    const inserted = connection.raw
      .prepare(
        `INSERT INTO library
        (name, path, trash_capability, created_at, updated_at)
       VALUES (?, ?, 'unknown', ?, ?)`,
      )
      .run('Legacy', 'c:/media', '2026-07-14T00:00:00.000Z', '2026-07-14T00:00:00.000Z');

    writeMigrations(migrationsDir, [initial, libraryConfiguration]);
    runMigrations(connection.db, migrationsDir);

    expect(
      connection.raw
        .prepare(
          'SELECT library_id AS libraryId, normalized_path AS normalizedPath FROM library_root',
        )
        .get(),
    ).toEqual({ libraryId: inserted.lastInsertRowid, normalizedPath: 'c:/media' });
    expect(() =>
      connection.raw
        .prepare('INSERT INTO library_root (library_id, normalized_path) VALUES (?, ?)')
        .run(inserted.lastInsertRowid, 'c:/media'),
    ).toThrow();

    connection.raw.prepare('DELETE FROM library WHERE id = ?').run(inserted.lastInsertRowid);
    expect(connection.raw.prepare('SELECT count(*) AS count FROM library_root').get()).toEqual({
      count: 0,
    });
  });

  it('adds hierarchical folder columns to albums', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-db-folder-columns-'));
    const connection = connect(dataDir);

    runMigrations(connection.db, resolve('drizzle/migrations'));

    const columns = connection.raw.prepare("PRAGMA table_info('album')").all() as {
      name: string;
    }[];
    expect(columns.map((column) => column.name)).toEqual(
      expect.arrayContaining([
        'library_root_id',
        'parent_id',
        'depth',
        'direct_image_count',
        'child_folder_count',
      ]),
    );
  });

  it('adds persistent browse cache storage with ownership indexes', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-db-browse-cache-'));
    const connection = connect(dataDir);

    runMigrations(connection.db, resolve('drizzle/migrations'));

    const columns = connection.raw.prepare("PRAGMA table_info('browse_cache')").all() as {
      name: string;
    }[];
    expect(columns.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        'cache_key',
        'library_id',
        'folder_id',
        'payload',
        'cache_version',
        'created_at',
        'last_accessed_at',
      ]),
    );
    const indexes = connection.raw.prepare("PRAGMA index_list('browse_cache')").all() as {
      name: string;
    }[];
    expect(indexes.map(({ name }) => name)).toEqual(
      expect.arrayContaining(['browse_cache_library_idx', 'browse_cache_folder_idx']),
    );
  });

  it('adds the incremental smart-cover fingerprint column', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-db-smart-cover-fingerprint-'));
    const connection = connect(dataDir);

    runMigrations(connection.db, resolve('drizzle/migrations'));

    const columns = connection.raw.prepare("PRAGMA table_info('album')").all() as {
      name: string;
    }[];
    expect(columns.map(({ name }) => name)).toContain('smart_cover_fingerprint');
  });

  it('adds mixed-media columns with compatible defaults and backfills', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-db-mixed-media-'));
    const migrationsDir = join(dataDir, 'migrations');
    const migrations: MigrationFixture[] = [
      {
        tag: '0001_initial',
        when: 1_000,
        sql: readFileSync(resolve('drizzle/migrations/0001_initial.sql'), 'utf8'),
      },
      {
        tag: '0002_library_configuration',
        when: 2_000,
        sql: readFileSync(resolve('drizzle/migrations/0002_library_configuration.sql'), 'utf8'),
      },
      {
        tag: '0003_hierarchical_folders',
        when: 3_000,
        sql: readFileSync(resolve('drizzle/migrations/0003_hierarchical_folders.sql'), 'utf8'),
      },
    ];

    writeMigrations(migrationsDir, migrations);
    const connection = connect(dataDir);
    runMigrations(connection.db, migrationsDir);

    const libraryResult = connection.raw
      .prepare(
        `INSERT INTO library
          (name, path, trash_capability, created_at, updated_at)
         VALUES (?, ?, 'unknown', ?, ?)`,
      )
      .run('Legacy', 'c:/media', '2026-07-18T00:00:00.000Z', '2026-07-18T00:00:00.000Z');
    const rootResult = connection.raw
      .prepare('INSERT INTO library_root (library_id, normalized_path) VALUES (?, ?)')
      .run(libraryResult.lastInsertRowid, 'c:/media');
    const coveredAlbum = connection.raw
      .prepare(
        `INSERT INTO album
          (library_id, library_root_id, name, normalized_path, sort_key,
           direct_image_count, image_count, cover_image_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        libraryResult.lastInsertRowid,
        rootResult.lastInsertRowid,
        'Covered',
        'c:/media/covered',
        'covered',
        3,
        8,
        42,
        '2026-07-18T00:00:00.000Z',
        '2026-07-18T00:00:00.000Z',
      );
    const uncoveredAlbum = connection.raw
      .prepare(
        `INSERT INTO album
          (library_id, library_root_id, name, normalized_path, sort_key,
           direct_image_count, image_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        libraryResult.lastInsertRowid,
        rootResult.lastInsertRowid,
        'Uncovered',
        'c:/media/uncovered',
        'uncovered',
        1,
        2,
        '2026-07-18T00:00:00.000Z',
        '2026-07-18T00:00:00.000Z',
      );
    const legacyImage = connection.raw
      .prepare(
        `INSERT INTO image
          (album_id, filename, normalized_path, size, mtime, sort_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        coveredAlbum.lastInsertRowid,
        'legacy.jpg',
        'c:/media/covered/legacy.jpg',
        1,
        1,
        'legacy.jpg',
        '2026-07-18T00:00:00.000Z',
        '2026-07-18T00:00:00.000Z',
      );

    migrations.push({
      tag: '0004_mixed_media',
      when: 4_000,
      sql: readFileSync(resolve('drizzle/migrations/0004_mixed_media.sql'), 'utf8'),
    });
    writeMigrations(migrationsDir, migrations);
    runMigrations(connection.db, migrationsDir);

    const columnNames = (table: string): string[] =>
      (
        connection.raw.prepare(`PRAGMA table_info('${table}')`).all() as {
          name: string;
        }[]
      ).map((column) => column.name);

    expect(columnNames('library')).toEqual(expect.arrayContaining(['scan_videos']));
    expect(columnNames('album')).toEqual(
      expect.arrayContaining([
        'direct_video_count',
        'video_count',
        'direct_media_count',
        'media_count',
        'cover_media_type',
      ]),
    );
    expect(columnNames('image')).toEqual(expect.arrayContaining(['media_type', 'duration_ms']));
    expect(columnNames('scan_job')).toEqual(expect.arrayContaining(['image_files', 'video_files']));

    expect(
      connection.raw
        .prepare('SELECT scan_videos AS scanVideos FROM library WHERE id = ?')
        .get(libraryResult.lastInsertRowid),
    ).toEqual({ scanVideos: 0 });
    expect(
      connection.raw
        .prepare(
          `SELECT direct_video_count AS directVideoCount, video_count AS videoCount,
                  direct_media_count AS directMediaCount, media_count AS mediaCount,
                  cover_media_type AS coverMediaType
           FROM album WHERE id = ?`,
        )
        .get(coveredAlbum.lastInsertRowid),
    ).toEqual({
      directVideoCount: 0,
      videoCount: 0,
      directMediaCount: 3,
      mediaCount: 8,
      coverMediaType: 'image',
    });
    expect(
      connection.raw
        .prepare('SELECT cover_media_type AS coverMediaType FROM album WHERE id = ?')
        .get(uncoveredAlbum.lastInsertRowid),
    ).toEqual({ coverMediaType: null });
    expect(
      connection.raw
        .prepare(
          'SELECT media_type AS mediaType, duration_ms AS durationMs FROM image WHERE id = ?',
        )
        .get(legacyImage.lastInsertRowid),
    ).toEqual({ mediaType: 'image', durationMs: null });

    const newAlbum = connection.raw
      .prepare(
        `INSERT INTO album
          (library_id, library_root_id, name, normalized_path, sort_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        libraryResult.lastInsertRowid,
        rootResult.lastInsertRowid,
        'New without cover',
        'c:/media/new-without-cover',
        'new without cover',
        '2026-07-18T00:00:00.000Z',
        '2026-07-18T00:00:00.000Z',
      );
    expect(
      connection.raw
        .prepare('SELECT cover_media_type AS coverMediaType FROM album WHERE id = ?')
        .get(newAlbum.lastInsertRowid),
    ).toEqual({ coverMediaType: null });

    const imageResult = connection.raw
      .prepare(
        `INSERT INTO image
          (album_id, filename, normalized_path, size, mtime, sort_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        coveredAlbum.lastInsertRowid,
        'photo.jpg',
        'c:/media/covered/photo.jpg',
        1,
        1,
        'photo.jpg',
        '2026-07-18T00:00:00.000Z',
        '2026-07-18T00:00:00.000Z',
      );
    expect(
      connection.raw
        .prepare(
          'SELECT media_type AS mediaType, duration_ms AS durationMs FROM image WHERE id = ?',
        )
        .get(imageResult.lastInsertRowid),
    ).toEqual({ mediaType: 'image', durationMs: null });

    const scanJobResult = connection.raw
      .prepare('INSERT INTO scan_job (library_id, created_at) VALUES (?, ?)')
      .run(libraryResult.lastInsertRowid, '2026-07-18T00:00:00.000Z');
    expect(
      connection.raw
        .prepare(
          'SELECT image_files AS imageFiles, video_files AS videoFiles FROM scan_job WHERE id = ?',
        )
        .get(scanJobResult.lastInsertRowid),
    ).toEqual({ imageFiles: 0, videoFiles: 0 });
  });

  it('should roll back a failed migration', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-db-rollback-'));
    const migrationsDir = join(dataDir, 'migrations');
    writeMigrations(migrationsDir, [
      {
        tag: '0001_broken',
        when: 1_000,
        sql:
          'CREATE TABLE should_rollback (id INTEGER PRIMARY KEY);' +
          '\n--> statement-breakpoint\n' +
          'THIS IS NOT VALID SQL;',
      },
    ]);

    const connection = connect(dataDir);
    expect(() => {
      runMigrations(connection.db, migrationsDir);
    }).toThrow();

    const table = connection.raw
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='should_rollback'")
      .get();
    expect(table).toBeUndefined();
  });
});
