/* eslint-disable @typescript-eslint/no-deprecated */

import {
  sqliteTable,
  text,
  integer,
  index,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';

// ── Media library ────────────────────────────────────────────
export const library = sqliteTable(
  'library',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    path: text('path').notNull(),
    type: text('type', { enum: ['album', 'random'] })
      .notNull()
      .default('album'),
    recursive: integer('recursive').notNull().default(1),
    scanVideos: integer('scan_videos').notNull().default(0),
    enabled: integer('enabled').notNull().default(1),
    excludePatterns: text('exclude_patterns'),
    trashCapability: text('trash_capability', {
      enum: ['available', 'direct', 'unavailable', 'unknown'],
    })
      .notNull()
      .default('unknown'),
    trashReason: text('trash_reason'),
    createdAt: text('created_at')
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
    updatedAt: text('updated_at')
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
  },
  (t) => ({
    pathIdx: uniqueIndex('library_path_idx').on(t.path),
  }),
);

export const libraryRoot = sqliteTable(
  'library_root',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    libraryId: integer('library_id')
      .notNull()
      .references(() => library.id, { onDelete: 'cascade' }),
    normalizedPath: text('normalized_path').notNull(),
  },
  (t) => ({
    pathIdx: uniqueIndex('library_root_path_idx').on(t.normalizedPath),
    libraryIdx: index('library_root_library_idx').on(t.libraryId),
  }),
);

// ── Album (套图) ─────────────────────────────────────────────
export const album = sqliteTable(
  'album',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    libraryId: integer('library_id')
      .notNull()
      .references(() => library.id, { onDelete: 'cascade' }),
    libraryRootId: integer('library_root_id').references(() => libraryRoot.id, {
      onDelete: 'cascade',
    }),
    parentId: integer('parent_id').references((): AnySQLiteColumn => album.id, {
      onDelete: 'restrict',
    }),
    name: text('name').notNull(),
    normalizedPath: text('normalized_path').notNull(),
    sortKey: text('sort_key').notNull(),
    depth: integer('depth').notNull().default(1),
    directImageCount: integer('direct_image_count').notNull().default(0),
    directVideoCount: integer('direct_video_count').notNull().default(0),
    directMediaCount: integer('direct_media_count').notNull().default(0),
    imageCount: integer('image_count').notNull().default(0),
    videoCount: integer('video_count').notNull().default(0),
    mediaCount: integer('media_count').notNull().default(0),
    childFolderCount: integer('child_folder_count').notNull().default(0),
    coverImageId: integer('cover_image_id'),
    coverMediaType: text('cover_media_type', { enum: ['image', 'video'] }),
    smartCoverImageId: integer('smart_cover_image_id'),
    smartCoverCropJson: text('smart_cover_crop_json'),
    smartCoverFingerprint: text('smart_cover_fingerprint'),
    smartCoverUpdatedAt: text('smart_cover_updated_at'),
    status: text('status', { enum: ['active', 'missing', 'trashed'] })
      .notNull()
      .default('active'),
    createdAt: text('created_at')
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
    updatedAt: text('updated_at')
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
  },
  (t) => ({
    pathIdx: uniqueIndex('album_path_idx').on(t.normalizedPath),
    libraryIdx: index('album_library_idx').on(t.libraryId),
    rootParentIdx: index('album_root_parent_idx').on(
      t.libraryRootId,
      t.parentId,
      t.status,
      t.sortKey,
      t.id,
    ),
    parentStatusIdx: index('album_parent_status_idx').on(t.parentId, t.status),
    statusIdx: index('album_status_idx').on(t.status),
  }),
);

// ── Image ────────────────────────────────────────────────────
export const image = sqliteTable(
  'image',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    albumId: integer('album_id')
      .notNull()
      .references(() => album.id, { onDelete: 'cascade' }),
    filename: text('filename').notNull(),
    normalizedPath: text('normalized_path').notNull(),
    sourcePath: text('source_path'),
    size: integer('size').notNull(),
    mtime: integer('mtime').notNull(),
    width: integer('width'),
    height: integer('height'),
    mediaType: text('media_type', { enum: ['image', 'video'] })
      .notNull()
      .default('image'),
    durationMs: integer('duration_ms'),
    format: text('format'),
    status: text('status', { enum: ['active', 'missing', 'trashed', 'error'] })
      .notNull()
      .default('active'),
    isFavorite: integer('is_favorite').notNull().default(0),
    sortKey: text('sort_key').notNull(),
    createdAt: text('created_at')
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
    updatedAt: text('updated_at')
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
  },
  (t) => ({
    pathIdx: uniqueIndex('image_path_idx').on(t.normalizedPath),
    albumIdx: index('image_album_idx').on(t.albumId),
    statusIdx: index('image_status_idx').on(t.status),
    albumStatusIdx: index('image_album_status_idx').on(t.albumId, t.status),
    favoriteIdx: index('image_favorite_idx').on(
      t.isFavorite,
      t.status,
      t.mediaType,
      t.updatedAt,
      t.id,
    ),
  }),
);

// ── Library-Image cross reference ────────────────────────────
export const browseCache = sqliteTable(
  'browse_cache',
  {
    cacheKey: text('cache_key').primaryKey(),
    libraryId: integer('library_id').references(() => library.id, { onDelete: 'cascade' }),
    folderId: integer('folder_id').references(() => album.id, { onDelete: 'cascade' }),
    payload: text('payload').notNull(),
    cacheVersion: integer('cache_version').notNull(),
    createdAt: text('created_at').notNull(),
    lastAccessedAt: text('last_accessed_at').notNull(),
  },
  (t) => ({
    libraryIdx: index('browse_cache_library_idx').on(t.libraryId),
    folderIdx: index('browse_cache_folder_idx').on(t.folderId),
  }),
);

export const libraryImage = sqliteTable(
  'library_image',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    libraryId: integer('library_id')
      .notNull()
      .references(() => library.id, { onDelete: 'cascade' }),
    imageId: integer('image_id')
      .notNull()
      .references(() => image.id, { onDelete: 'cascade' }),
    normalizedPath: text('normalized_path').notNull(),
  },
  (t) => ({
    pathIdx: uniqueIndex('library_image_path_idx').on(t.normalizedPath),
    libraryIdx: index('library_image_library_idx').on(t.libraryId),
  }),
);

// ── Image variant (cached thumbnail / fitted) ────────────────
export const imageVariant = sqliteTable(
  'image_variant',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    imageId: integer('image_id')
      .notNull()
      .references(() => image.id, { onDelete: 'cascade' }),
    variantKind: text('variant_kind', { enum: ['thumbnail', 'fitted', 'poster'] }).notNull(),
    filePath: text('file_path').notNull(),
    width: integer('width'),
    height: integer('height'),
    format: text('format').notNull(),
    fileSize: integer('file_size'),
    cacheKey: text('cache_key').notNull(),
    transformerVersion: integer('transformer_version').notNull(),
    lastAccessedAt: text('last_accessed_at')
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
    createdAt: text('created_at')
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
  },
  (t) => ({
    cacheKeyIdx: uniqueIndex('variant_cache_key_idx').on(t.cacheKey),
    imageIdx: index('variant_image_idx').on(t.imageId),
  }),
);

export const appSetting = sqliteTable('app_setting', {
  id: integer('id').primaryKey(),
  smartFolderCoversEnabled: integer('smart_folder_covers_enabled').notNull().default(0),
  updatedAt: text('updated_at').notNull(),
});

export const imageFaceAnalysis = sqliteTable('image_face_analysis', {
  imageId: integer('image_id')
    .primaryKey()
    .references(() => image.id, { onDelete: 'cascade' }),
  sourceSize: integer('source_size').notNull(),
  sourceMtime: integer('source_mtime').notNull(),
  modelVersion: text('model_version').notNull(),
  status: text('status', { enum: ['analyzed', 'no_face', 'error'] }).notNull(),
  facesJson: text('faces_json').notNull(),
  analyzedAt: text('analyzed_at').notNull(),
});

export const authCredential = sqliteTable('auth_credential', {
  id: integer('id').primaryKey(),
  username: text('username').notNull(),
  passwordHash: text('password_hash').notNull(),
  passwordSalt: text('password_salt').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const authSession = sqliteTable(
  'auth_session',
  {
    tokenHash: text('token_hash').primaryKey(),
    createdAt: text('created_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
    expiresAt: text('expires_at').notNull(),
  },
  (t) => ({ expiresIdx: index('auth_session_expires_idx').on(t.expiresAt) }),
);

// ── Scan job ─────────────────────────────────────────────────
export const scanJob = sqliteTable(
  'scan_job',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    libraryId: integer('library_id')
      .notNull()
      .references(() => library.id, { onDelete: 'cascade' }),
    status: text('status', { enum: ['queued', 'running', 'completed', 'failed'] })
      .notNull()
      .default('queued'),
    totalFiles: integer('total_files').notNull().default(0),
    scannedFiles: integer('scanned_files').notNull().default(0),
    imageFiles: integer('image_files').notNull().default(0),
    videoFiles: integer('video_files').notNull().default(0),
    errorCount: integer('error_count').notNull().default(0),
    startedAt: text('started_at'),
    completedAt: text('completed_at'),
    createdAt: text('created_at')
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
  },
  (t) => ({
    libraryIdx: index('scan_job_library_idx').on(t.libraryId),
    statusIdx: index('scan_job_status_idx').on(t.status),
  }),
);

// ── Scan error ───────────────────────────────────────────────
export const scanError = sqliteTable(
  'scan_error',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    scanJobId: integer('scan_job_id')
      .notNull()
      .references(() => scanJob.id, { onDelete: 'cascade' }),
    filePath: text('file_path'),
    errorCode: text('error_code').notNull(),
    errorMessage: text('error_message').notNull(),
    createdAt: text('created_at')
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
  },
  (t) => ({
    jobIdx: index('scan_error_job_idx').on(t.scanJobId),
  }),
);

// ── Deletion audit ───────────────────────────────────────────
export const deletionAudit = sqliteTable(
  'deletion_audit',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    resourceType: text('resource_type', { enum: ['image', 'album'] }).notNull(),
    resourceId: integer('resource_id').notNull(),
    originalPath: text('original_path'),
    status: text('status', { enum: ['success', 'failed'] }).notNull(),
    errorMessage: text('error_message'),
    createdAt: text('created_at')
      .notNull()
      .$defaultFn(() => new Date().toISOString()),
  },
  (t) => ({
    resourceIdx: index('audit_resource_idx').on(t.resourceType, t.resourceId),
  }),
);
