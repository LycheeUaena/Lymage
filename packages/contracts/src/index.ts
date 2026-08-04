import { Type, type Static } from '@sinclair/typebox';

export const API_VERSION = 'v1';

export const ERROR_CODES = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  PATH_OUTSIDE_LIBRARY: 'PATH_OUTSIDE_LIBRARY',
  SOURCE_MISSING: 'SOURCE_MISSING',
  SOURCE_BUSY: 'SOURCE_BUSY',
  PERMISSION_DENIED: 'PERMISSION_DENIED',
  TRASH_UNAVAILABLE: 'TRASH_UNAVAILABLE',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  CACHE_LOW_SPACE: 'CACHE_LOW_SPACE',
  RANGE_NOT_SATISFIABLE: 'RANGE_NOT_SATISFIABLE',
  PREVIEW_UNAVAILABLE: 'PREVIEW_UNAVAILABLE',
  LOCAL_ACCESS_REQUIRED: 'LOCAL_ACCESS_REQUIRED',
  FOLDER_NOT_LEAF: 'FOLDER_NOT_LEAF',
  DIRECTORY_NOT_ACCESSIBLE: 'DIRECTORY_NOT_ACCESSIBLE',
  PATH_NOT_DIRECTORY: 'PATH_NOT_DIRECTORY',
  SYMBOLIC_LINK_UNSUPPORTED: 'SYMBOLIC_LINK_UNSUPPORTED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  AUTH_REQUIRED: 'AUTH_REQUIRED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  AUTH_NOT_CONFIGURED: 'AUTH_NOT_CONFIGURED',
  TOO_MANY_ATTEMPTS: 'TOO_MANY_ATTEMPTS',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

// ── Library schemas ────────────────────────────────────────────

export const LibraryInputSchema = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 100 }),
    type: Type.Union([Type.Literal('album'), Type.Literal('random')]),
    roots: Type.Array(Type.String({ minLength: 1 }), { minItems: 1, uniqueItems: true }),
    recursive: Type.Optional(Type.Boolean({ default: true })),
    scanVideos: Type.Optional(Type.Boolean({ default: false })),
    excludePatterns: Type.Optional(Type.Array(Type.String())),
    enabled: Type.Optional(Type.Boolean({ default: true })),
  },
  { additionalProperties: false },
);

export type LibraryInput = Static<typeof LibraryInputSchema>;

export const LibraryPatchSchema = Type.Object(
  {
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
    type: Type.Optional(Type.Union([Type.Literal('album'), Type.Literal('random')])),
    roots: Type.Optional(
      Type.Array(Type.String({ minLength: 1 }), { minItems: 1, uniqueItems: true }),
    ),
    recursive: Type.Optional(Type.Boolean()),
    scanVideos: Type.Optional(Type.Boolean()),
    excludePatterns: Type.Optional(Type.Array(Type.String())),
    enabled: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false, minProperties: 1 },
);

export type LibraryPatch = Static<typeof LibraryPatchSchema>;

export const LibrarySchema = Type.Composite(
  [
    LibraryInputSchema,
    Type.Object({
      id: Type.Number(),
      scanVideos: Type.Boolean({ default: false }),
      trashCapability: Type.Union([
        Type.Literal('available'),
        Type.Literal('direct'),
        Type.Literal('unavailable'),
        Type.Literal('unknown'),
      ]),
      trashUnavailableReason: Type.Union([Type.String(), Type.Null()]),
      createdAt: Type.String({ format: 'date-time' }),
      updatedAt: Type.String({ format: 'date-time' }),
    }),
  ],
  { additionalProperties: false },
);

export type Library = Static<typeof LibrarySchema>;

export const LibraryListSchema = Type.Object(
  {
    items: Type.Array(LibrarySchema),
  },
  { additionalProperties: false },
);

export type LibraryList = Static<typeof LibraryListSchema>;

export const AppSettingsSchema = Type.Object(
  { smartFolderCoversEnabled: Type.Boolean() },
  { additionalProperties: false },
);
export type AppSettings = Static<typeof AppSettingsSchema>;

export const AppSettingsPatchSchema = Type.Object(
  { smartFolderCoversEnabled: Type.Optional(Type.Boolean()) },
  { additionalProperties: false, minProperties: 1 },
);
export type AppSettingsPatch = Static<typeof AppSettingsPatchSchema>;

export const UpdateStateSchema = Type.Union([
  Type.Literal('unsupported'),
  Type.Literal('idle'),
  Type.Literal('checking'),
  Type.Literal('available'),
  Type.Literal('downloading'),
  Type.Literal('ready'),
  Type.Literal('applying'),
  Type.Literal('error'),
]);

export const UpdateStatusSchema = Type.Object(
  {
    currentVersion: Type.String(),
    state: UpdateStateSchema,
    latestVersion: Type.Union([Type.String(), Type.Null()]),
    notes: Type.Union([Type.String(), Type.Null()]),
    publishedAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
    downloadSize: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
    error: Type.Union([Type.String(), Type.Null()]),
  },
  { additionalProperties: false },
);
export type UpdateStatus = Static<typeof UpdateStatusSchema>;
export const AuthStatusSchema = Type.Object(
  {
    localAccess: Type.Boolean(),
    requiresLogin: Type.Boolean(),
    authenticated: Type.Boolean(),
    configured: Type.Boolean(),
    username: Type.Union([Type.String(), Type.Null()]),
  },
  { additionalProperties: false },
);
export type AuthStatus = Static<typeof AuthStatusSchema>;

export const LoginInputSchema = Type.Object(
  {
    username: Type.String({ minLength: 1, maxLength: 64 }),
    password: Type.String({ minLength: 1, maxLength: 200 }),
  },
  { additionalProperties: false },
);
export type LoginInput = Static<typeof LoginInputSchema>;

export const CredentialInputSchema = Type.Object(
  {
    username: Type.String({ minLength: 1, maxLength: 64 }),
    password: Type.String({ minLength: 8, maxLength: 200 }),
  },
  { additionalProperties: false },
);
export type CredentialInput = Static<typeof CredentialInputSchema>;

export const SmartCoverProgressSchema = Type.Object(
  {
    status: Type.Union([Type.Literal('idle'), Type.Literal('running')]),
    processedFolders: Type.Integer({ minimum: 0 }),
    totalFolders: Type.Integer({ minimum: 0 }),
    currentLibraryId: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
    analyzedImages: Type.Integer({ minimum: 0 }),
    reusedAnalyses: Type.Integer({ minimum: 0 }),
    inheritedFolders: Type.Integer({ minimum: 0 }),
    skippedFolders: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
export type SmartCoverProgress = Static<typeof SmartCoverProgressSchema>;

export const BrowseLibrarySchema = Type.Object(
  {
    id: Type.Integer({ minimum: 1 }),
    name: Type.String(),
    imageCount: Type.Integer({ minimum: 0 }),
    videoCount: Type.Integer({ minimum: 0 }),
    mediaCount: Type.Integer({ minimum: 0 }),
    coverMediaId: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
    coverMediaType: Type.Union([Type.Literal('image'), Type.Literal('video'), Type.Null()]),
  },
  { additionalProperties: false },
);

export type BrowseLibrary = Static<typeof BrowseLibrarySchema>;

export const BrowseLibraryListSchema = Type.Object(
  { items: Type.Array(BrowseLibrarySchema) },
  { additionalProperties: false },
);

// ── Folder navigation schemas ───────────────────────────────────

export const FolderStatusSchema = Type.Union([
  Type.Literal('active'),
  Type.Literal('missing'),
  Type.Literal('trashed'),
]);

export const FolderSchema = Type.Object(
  {
    id: Type.Integer({ minimum: 1 }),
    libraryId: Type.Integer({ minimum: 1 }),
    libraryRootId: Type.Integer({ minimum: 1 }),
    parentId: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
    name: Type.String(),
    depth: Type.Integer({ minimum: 1 }),
    directImageCount: Type.Integer({ minimum: 0 }),
    directVideoCount: Type.Integer({ minimum: 0 }),
    directMediaCount: Type.Integer({ minimum: 0 }),
    imageCount: Type.Integer({ minimum: 0 }),
    videoCount: Type.Integer({ minimum: 0 }),
    mediaCount: Type.Integer({ minimum: 0 }),
    childFolderCount: Type.Integer({ minimum: 0 }),
    coverImageId: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
    coverMediaId: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
    coverMediaType: Type.Union([Type.Literal('image'), Type.Literal('video'), Type.Null()]),
    status: FolderStatusSchema,
    updatedAt: Type.String({ format: 'date-time' }),
  },
  { additionalProperties: false },
);

export type Folder = Static<typeof FolderSchema>;

export const FolderSearchQuerySchema = Type.Object(
  {
    query: Type.String({ minLength: 1, maxLength: 200 }),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
  },
  { additionalProperties: false },
);

export type FolderSearchQuery = Static<typeof FolderSearchQuerySchema>;

export const FolderSearchResponseSchema = Type.Object(
  {
    items: Type.Array(FolderSchema),
  },
  { additionalProperties: false },
);

export type FolderSearchResponse = Static<typeof FolderSearchResponseSchema>;

export const FolderBreadcrumbItemSchema = Type.Object(
  {
    id: Type.Integer({ minimum: 1 }),
    name: Type.String(),
  },
  { additionalProperties: false },
);

export const FolderDetailSchema = Type.Composite(
  [
    FolderSchema,
    Type.Object(
      {
        breadcrumb: Type.Array(FolderBreadcrumbItemSchema),
        canTrash: Type.Boolean(),
      },
      { additionalProperties: false },
    ),
  ],
  { additionalProperties: false },
);

export type FolderDetail = Static<typeof FolderDetailSchema>;

export const FolderPageSchema = Type.Object(
  {
    items: Type.Array(FolderSchema),
    nextCursor: Type.Union([Type.String(), Type.Null()]),
  },
  { additionalProperties: false },
);

export type FolderPage = Static<typeof FolderPageSchema>;

export const FolderSiblingListSchema = Type.Object(
  {
    items: Type.Array(FolderSchema),
    selectedId: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);

export type FolderSiblingList = Static<typeof FolderSiblingListSchema>;

export const LibraryRootEntrySchema = Type.Object(
  {
    id: Type.Integer({ minimum: 1 }),
    libraryId: Type.Integer({ minimum: 1 }),
    name: Type.String(),
    childFolderCount: Type.Integer({ minimum: 0 }),
    imageCount: Type.Integer({ minimum: 0 }),
    coverImageId: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
  },
  { additionalProperties: false },
);

export const LibraryRootListSchema = Type.Object(
  { items: Type.Array(LibraryRootEntrySchema) },
  { additionalProperties: false },
);

export type LibraryRootEntry = Static<typeof LibraryRootEntrySchema>;

export const FolderParamsSchema = Type.Object(
  { id: Type.Integer({ minimum: 1 }) },
  { additionalProperties: false },
);

export const FolderPageQuerySchema = Type.Object(
  {
    cursor: Type.Optional(Type.String()),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
  },
  { additionalProperties: false },
);

export type FolderPageQuery = Static<typeof FolderPageQuerySchema>;

// ── Local server directory picker schemas ──────────────────────

export const DirectoryEntrySchema = Type.Object(
  {
    name: Type.String(),
    path: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);

export const DirectoryRootListSchema = Type.Object(
  { items: Type.Array(DirectoryEntrySchema) },
  { additionalProperties: false },
);

export const DirectoryListQuerySchema = Type.Object(
  { path: Type.String({ minLength: 1 }) },
  { additionalProperties: false },
);

export const DirectoryListSchema = Type.Object(
  {
    currentPath: Type.String(),
    parentPath: Type.Union([Type.String(), Type.Null()]),
    items: Type.Array(DirectoryEntrySchema),
  },
  { additionalProperties: false },
);

export type DirectoryEntry = Static<typeof DirectoryEntrySchema>;
export type DirectoryList = Static<typeof DirectoryListSchema>;

export const SystemCapabilitiesSchema = Type.Object(
  { canRevealMedia: Type.Boolean() },
  { additionalProperties: false },
);

export type SystemCapabilities = Static<typeof SystemCapabilitiesSchema>;

export const ErrorSchema = Type.Object(
  {
    code: Type.Union(Object.values(ERROR_CODES).map((code) => Type.Literal(code))),
    message: Type.String(),
    requestId: Type.String(),
    details: Type.Optional(Type.Unknown()),
  },
  { additionalProperties: false },
);

// ── ScanJob schemas ────────────────────────────────────────────

export const ScanStatusSchema = Type.Union([
  Type.Literal('queued'),
  Type.Literal('running'),
  Type.Literal('completed'),
  Type.Literal('failed'),
]);

export const ScanJobSchema = Type.Object(
  {
    id: Type.Integer({ minimum: 1 }),
    libraryId: Type.Integer({ minimum: 1 }),
    status: ScanStatusSchema,
    totalFiles: Type.Integer({ default: 0 }),
    scannedFiles: Type.Integer({ default: 0 }),
    imageFiles: Type.Integer({ default: 0 }),
    videoFiles: Type.Integer({ default: 0 }),
    errorCount: Type.Integer({ default: 0 }),
    startedAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
    completedAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
    createdAt: Type.String({ format: 'date-time' }),
  },
  { additionalProperties: false },
);

export type ScanJob = Static<typeof ScanJobSchema>;

export const CreateScanJobSchema = Type.Object(
  {
    libraryId: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);

export type CreateScanJob = Static<typeof CreateScanJobSchema>;

export const ScanJobListSchema = Type.Array(ScanJobSchema);

export const ScanErrorSchema = Type.Object(
  {
    id: Type.Integer({ minimum: 1 }),
    scanJobId: Type.Integer({ minimum: 1 }),
    filePath: Type.Union([Type.String(), Type.Null()]),
    errorCode: Type.String(),
    errorMessage: Type.String(),
    createdAt: Type.String({ format: 'date-time' }),
  },
  { additionalProperties: false },
);

export const ScanErrorListSchema = Type.Object(
  {
    items: Type.Array(ScanErrorSchema),
  },
  { additionalProperties: false },
);

export type ScanError = Static<typeof ScanErrorSchema>;

// ── Image schemas ───────────────────────────────────────────────

export const MediaTypeSchema = Type.Union([Type.Literal('image'), Type.Literal('video')]);

export type MediaType = Static<typeof MediaTypeSchema>;

export const MediaItemSchema = Type.Object(
  {
    id: Type.Integer({ minimum: 1 }),
    albumId: Type.Integer({ minimum: 1 }),
    filename: Type.String(),
    mediaType: MediaTypeSchema,
    width: Type.Union([Type.Integer(), Type.Null()]),
    height: Type.Union([Type.Integer(), Type.Null()]),
    durationMs: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]),
    format: Type.Union([Type.String(), Type.Null()]),
    status: Type.String(),
    sortKey: Type.String(),
    isFavorite: Type.Boolean(),
    canTrash: Type.Boolean(),
    trashUnavailableReason: Type.Union([Type.String(), Type.Null()]),
  },
  { additionalProperties: false },
);

export type MediaItem = Static<typeof MediaItemSchema>;

export const MediaPageSchema = Type.Object(
  {
    items: Type.Array(MediaItemSchema),
    nextCursor: Type.Union([Type.String(), Type.Null()]),
  },
  { additionalProperties: false },
);

export type MediaPage = Static<typeof MediaPageSchema>;

export const MediaPageQuerySchema = Type.Object(
  {
    cursor: Type.Optional(Type.String()),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
    folderId: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  { additionalProperties: false },
);

export type MediaPageQuery = Static<typeof MediaPageQuerySchema>;

export const MediaParamsSchema = Type.Object(
  {
    id: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);

export const MediaFavoriteBodySchema = Type.Object(
  {
    isFavorite: Type.Boolean(),
  },
  { additionalProperties: false },
);

export const FolderFavoriteStatusSchema = Type.Object(
  {
    folderId: Type.Integer({ minimum: 1 }),
    totalImages: Type.Integer({ minimum: 0 }),
    favoriteImages: Type.Integer({ minimum: 0 }),
    allFavorited: Type.Boolean(),
  },
  { additionalProperties: false },
);

export type FolderFavoriteStatus = Static<typeof FolderFavoriteStatusSchema>;

export const ImageSchema = Type.Object(
  {
    id: Type.Integer({ minimum: 1 }),
    albumId: Type.Integer({ minimum: 1 }),
    filename: Type.String(),
    width: Type.Union([Type.Integer(), Type.Null()]),
    height: Type.Union([Type.Integer(), Type.Null()]),
    format: Type.Union([Type.String(), Type.Null()]),
    status: Type.String(),
    sortKey: Type.String(),
    createdAt: Type.String({ format: 'date-time' }),
    updatedAt: Type.String({ format: 'date-time' }),
  },
  { additionalProperties: false },
);

export type Image = Static<typeof ImageSchema>;

// ── Deletion schemas ────────────────────────────────────────────

export const DeletionResultSchema = Type.Object(
  {
    resourceId: Type.Integer({ minimum: 1 }),
    status: Type.Literal('trashed'),
    alreadyTrashed: Type.Boolean(),
    trashedAt: Type.String({ format: 'date-time' }),
  },
  { additionalProperties: false },
);

export type DeletionResult = Static<typeof DeletionResultSchema>;

export const BatchDeleteMediaBodySchema = Type.Object(
  {
    ids: Type.Array(Type.Integer({ minimum: 1 }), { minItems: 1, maxItems: 200 }),
  },
  { additionalProperties: false },
);

export const BatchDeleteMediaResultSchema = Type.Object(
  {
    succeeded: Type.Array(Type.Integer({ minimum: 1 })),
    failed: Type.Array(
      Type.Object(
        {
          id: Type.Integer({ minimum: 1 }),
          code: Type.String(),
          message: Type.String(),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export type BatchDeleteMediaResult = Static<typeof BatchDeleteMediaResultSchema>;

// ── Thumbnail schemas ───────────────────────────────────────────

export const ThumbnailQuerySchema = Type.Object(
  {
    width: Type.Optional(Type.Integer({ minimum: 16, maximum: 960 })),
    format: Type.Optional(
      Type.Union([Type.Literal('jpeg'), Type.Literal('webp'), Type.Literal('png')]),
    ),
  },
  { additionalProperties: false },
);

export type ThumbnailQuery = Static<typeof ThumbnailQuerySchema>;

export const ThumbnailParamsSchema = Type.Object(
  {
    id: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);

export type ThumbnailParams = Static<typeof ThumbnailParamsSchema>;

// ── Album API schemas ────────────────────────────────────────────

export const AlbumListQuerySchema = Type.Object(
  {
    cursor: Type.Optional(Type.String()),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
    search: Type.Optional(Type.String({ maxLength: 200 })),
    sort: Type.Optional(
      Type.Union([Type.Literal('name'), Type.Literal('updatedAt'), Type.Literal('imageCount')]),
    ),
    order: Type.Optional(Type.Union([Type.Literal('asc'), Type.Literal('desc')])),
  },
  { additionalProperties: false },
);

export type AlbumListQuery = Static<typeof AlbumListQuerySchema>;

export const AlbumListItemSchema = Type.Object(
  {
    id: Type.Integer({ minimum: 1 }),
    name: Type.String(),
    imageCount: Type.Integer(),
    coverImageId: Type.Union([Type.Integer(), Type.Null()]),
    updatedAt: Type.String({ format: 'date-time' }),
  },
  { additionalProperties: false },
);

export type AlbumListItem = Static<typeof AlbumListItemSchema>;

export const AlbumListResponseSchema = Type.Object(
  {
    items: Type.Array(AlbumListItemSchema),
    nextCursor: Type.Union([Type.String(), Type.Null()]),
  },
  { additionalProperties: false },
);

export type AlbumListResponse = Static<typeof AlbumListResponseSchema>;

export const AlbumDetailParamsSchema = Type.Object(
  {
    id: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);

export const AlbumDetailSchema = Type.Composite(
  [
    AlbumListItemSchema,
    Type.Object({
      libraryId: Type.Integer({ minimum: 1 }),
      status: Type.String(),
      sortKey: Type.String(),
      createdAt: Type.String({ format: 'date-time' }),
    }),
  ],
  { additionalProperties: false },
);

export type AlbumDetail = Static<typeof AlbumDetailSchema>;

export const AlbumImagesParamsSchema = Type.Object(
  {
    id: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);

export const AlbumImagesQuerySchema = Type.Object(
  {
    cursor: Type.Optional(Type.String()),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
  },
  { additionalProperties: false },
);

export type AlbumImagesQuery = Static<typeof AlbumImagesQuerySchema>;

export const AlbumImageItemSchema = Type.Object(
  {
    id: Type.Integer({ minimum: 1 }),
    albumId: Type.Integer({ minimum: 1 }),
    filename: Type.String(),
    width: Type.Union([Type.Integer(), Type.Null()]),
    height: Type.Union([Type.Integer(), Type.Null()]),
    format: Type.Union([Type.String(), Type.Null()]),
    status: Type.String(),
    sortKey: Type.String(),
  },
  { additionalProperties: false },
);

export type AlbumImageItem = Static<typeof AlbumImageItemSchema>;

export const AlbumImagesResponseSchema = Type.Object(
  {
    items: Type.Array(AlbumImageItemSchema),
    nextCursor: Type.Union([Type.String(), Type.Null()]),
  },
  { additionalProperties: false },
);

export type AlbumImagesResponse = Static<typeof AlbumImagesResponseSchema>;

// ── Image metadata & original schemas ────────────────────────────

export const ImageParamsSchema = Type.Object(
  {
    id: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
);

export const ImageOriginalResponseHeadersSchema = Type.Object(
  {
    'content-type': Type.String(),
    'content-length': Type.Integer(),
    'accept-ranges': Type.String(),
    etag: Type.String(),
    'last-modified': Type.String(),
    'cache-control': Type.String(),
  },
  { additionalProperties: true },
);

// ── Cursor utilities ─────────────────────────────────────────────

export function encodeCursor(lastId: number, lastSortKey?: string): string {
  const data: [number] | [number, string] =
    lastSortKey !== undefined ? [lastId, lastSortKey] : [lastId];
  const json = JSON.stringify(data);
  return Buffer.from(json, 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): { lastId: number; lastSortKey?: string } {
  const json = Buffer.from(cursor, 'base64url').toString('utf8');
  const data = JSON.parse(json) as unknown;
  if (!Array.isArray(data) || data.length < 1 || data.length > 2) {
    throw new Error('Invalid cursor');
  }
  const values: unknown[] = data;
  const lastId = values[0];
  if (typeof lastId !== 'number' || !Number.isInteger(lastId) || lastId < 1) {
    throw new Error('Invalid cursor: id must be a positive integer');
  }
  let lastSortKey: string | undefined;
  if (values.length === 2) {
    const candidate = values[1];
    if (typeof candidate !== 'string') {
      throw new Error('Invalid cursor: sort key must be a string');
    }
    lastSortKey = candidate;
  }
  return { lastId, lastSortKey };
}
