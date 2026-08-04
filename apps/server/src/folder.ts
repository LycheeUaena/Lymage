import { and, asc, eq, getTableColumns, gt, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { AlbumVaultDatabase } from '@albumvault/db';
import { album, image, library, libraryRoot } from '@albumvault/db/schema';
import {
  ERROR_CODES,
  decodeCursor,
  encodeCursor,
  type AlbumImagesResponse,
  type BrowseLibrary,
  type Folder,
  type FolderDetail,
  type FolderFavoriteStatus,
  type FolderPage,
  type FolderSearchResponse,
  type FolderSiblingList,
  type LibraryRootEntry,
  type MediaPage,
} from '@albumvault/contracts';
import { trashCapabilityDto } from './trash-capability.js';
import type { BrowseCache } from './browse-cache.js';

export interface FolderPageOptions {
  cursor?: string;
  limit: number;
}

export interface FolderService {
  searchFolders(query: string, limit: number): FolderSearchResponse;
  listRoots(libraryId: number): LibraryRootEntry[];
  listTopFolders(libraryId: number, options: FolderPageOptions): FolderPage;
  listBrowseLibraries(): BrowseLibrary[];
  getFolder(id: number): FolderDetail;
  listSiblings(id: number): FolderSiblingList;
  listRootFolders(rootId: number, options: FolderPageOptions): FolderPage;
  listChildren(id: number, options: FolderPageOptions): FolderPage;
  listDirectImages(id: number, options: FolderPageOptions): AlbumImagesResponse;
  listDirectMedia(id: number, options: FolderPageOptions): MediaPage;
  getFavoriteStatus(id: number): FolderFavoriteStatus;
  setFavorite(id: number, isFavorite: boolean): FolderFavoriteStatus;
}

export function createFolderService(db: AlbumVaultDatabase, cache?: BrowseCache): FolderService {
  function readFavoriteStatus(id: number): FolderFavoriteStatus {
    requireFolder(db, id);
    const result = db
      .select({
        totalImages: sql<number>`count(*)`,
        favoriteImages: sql<number>`coalesce(sum(case when ${image.isFavorite} = 1 then 1 else 0 end), 0)`,
      })
      .from(image)
      .where(
        and(
          eq(image.albumId, id),
          eq(image.status, 'active'),
          eq(image.mediaType, 'image'),
        ),
      )
      .get();
    const totalImages = Number(result?.totalImages ?? 0);
    const favoriteImages = Number(result?.favoriteImages ?? 0);
    return {
      folderId: id,
      totalImages,
      favoriteImages,
      allFavorited: totalImages > 0 && favoriteImages === totalImages,
    };
  }

  function setFolderFavorite(id: number, isFavorite: boolean): FolderFavoriteStatus {
    const folder = requireFolder(db, id);
    db.update(image)
      .set({ isFavorite: isFavorite ? 1 : 0, updatedAt: new Date().toISOString() })
      .where(
        and(
          eq(image.albumId, id),
          eq(image.status, 'active'),
          eq(image.mediaType, 'image'),
        ),
      )
      .run();
    cache?.invalidateFolders(folder.libraryId, [id]);
    return readFavoriteStatus(id);
  }

  const uncached: FolderService = {
    searchFolders(query, limit) {
      const normalizedQuery = query.trim();
      if (!normalizedQuery) return { items: [] };

      const rows = db
        .select(getTableColumns(album))
        .from(album)
        .innerJoin(library, eq(album.libraryId, library.id))
        .where(
          and(
            eq(library.enabled, 1),
            eq(album.status, 'active'),
            gt(album.mediaCount, 0),
            sql`instr(lower(${album.name}), lower(${normalizedQuery})) > 0`,
          ),
        )
        .orderBy(asc(album.sortKey), asc(album.id))
        .limit(limit)
        .all();

      return { items: rows.map(toFolder) };
    },

    listRoots(libraryId) {
      requireEnabledLibrary(db, libraryId);

      const roots = db
        .select()
        .from(libraryRoot)
        .where(eq(libraryRoot.libraryId, libraryId))
        .orderBy(asc(libraryRoot.normalizedPath), asc(libraryRoot.id))
        .all();
      const topFolders = db
        .select(getTableColumns(album))
        .from(album)
        .innerJoin(
          libraryRoot,
          and(eq(album.libraryRootId, libraryRoot.id), eq(libraryRoot.libraryId, libraryId)),
        )
        .where(
          and(
            eq(album.libraryId, libraryId),
            isNull(album.parentId),
            eq(album.status, 'active'),
            gt(album.mediaCount, 0),
          ),
        )
        .orderBy(asc(album.sortKey), asc(album.id))
        .all();
      const foldersByRoot = new Map<number, typeof topFolders>();
      for (const folder of topFolders) {
        if (folder.libraryRootId === null) continue;
        const grouped = foldersByRoot.get(folder.libraryRootId) ?? [];
        grouped.push(folder);
        foldersByRoot.set(folder.libraryRootId, grouped);
      }

      return roots.map((root, index) => {
        const rootFolders = foldersByRoot.get(root.id) ?? [];
        return {
          id: root.id,
          libraryId,
          name: `存储位置 ${String(index + 1)}`,
          childFolderCount: rootFolders.length,
          imageCount: rootFolders.reduce((total, folder) => total + folder.imageCount, 0),
          coverImageId:
            rootFolders.find(
              (folder) => folder.coverMediaType === 'image' && folder.coverImageId !== null,
            )?.coverImageId ?? null,
        };
      });
    },

    listTopFolders(libraryId, options) {
      requireEnabledLibrary(db, libraryId);

      const conditions: SQL[] = [
        eq(album.libraryId, libraryId),
        isNull(album.parentId),
        eq(album.status, 'active'),
        gt(album.mediaCount, 0),
      ];
      if (options.cursor !== undefined) {
        const cursor = decodeTopFolderCursor(options.cursor);
        const cursorCondition = or(
          gt(album.sortKey, cursor.sortKey),
          and(eq(album.sortKey, cursor.sortKey), gt(album.libraryRootId, cursor.libraryRootId)),
          and(
            eq(album.sortKey, cursor.sortKey),
            eq(album.libraryRootId, cursor.libraryRootId),
            gt(album.id, cursor.id),
          ),
        );
        if (!cursorCondition) throw new InvalidFolderCursorError();
        conditions.push(cursorCondition);
      }
      const rows = db
        .select(getTableColumns(album))
        .from(album)
        .innerJoin(
          libraryRoot,
          and(eq(album.libraryRootId, libraryRoot.id), eq(libraryRoot.libraryId, libraryId)),
        )
        .where(and(...conditions))
        .orderBy(asc(album.sortKey), asc(album.libraryRootId), asc(album.id))
        .limit(options.limit + 1)
        .all();
      const hasMore = rows.length > options.limit;
      const page = rows.slice(0, options.limit);
      const last = page.at(-1);
      return {
        items: page.map(toFolder),
        nextCursor: hasMore && last ? encodeTopFolderCursor(last) : null,
      };
    },

    listBrowseLibraries() {
      const enabledLibraries = db
        .select({ id: library.id, name: library.name })
        .from(library)
        .where(eq(library.enabled, 1))
        .orderBy(asc(library.id))
        .all();
      if (enabledLibraries.length === 0) return [];

      const topFolders = db
        .select({
          libraryId: album.libraryId,
          imageCount: album.imageCount,
          videoCount: album.videoCount,
          mediaCount: album.mediaCount,
          coverMediaId: album.coverImageId,
          coverMediaType: album.coverMediaType,
        })
        .from(album)
        .innerJoin(
          libraryRoot,
          and(eq(album.libraryRootId, libraryRoot.id), eq(libraryRoot.libraryId, album.libraryId)),
        )
        .where(
          and(
            inArray(
              album.libraryId,
              enabledLibraries.map(({ id }) => id),
            ),
            isNull(album.parentId),
            eq(album.status, 'active'),
            gt(album.mediaCount, 0),
          ),
        )
        .orderBy(asc(album.libraryId), asc(album.sortKey), asc(album.normalizedPath), asc(album.id))
        .all();
      const foldersByLibrary = new Map<number, (typeof topFolders)[number][]>();
      for (const folder of topFolders) {
        const folders = foldersByLibrary.get(folder.libraryId) ?? [];
        folders.push(folder);
        foldersByLibrary.set(folder.libraryId, folders);
      }

      return enabledLibraries.map(({ id, name }) => {
        const folders = foldersByLibrary.get(id) ?? [];
        const imageCover = folders.find(
          (folder) => folder.coverMediaType === 'image' && folder.coverMediaId !== null,
        );
        const videoCover = folders.find(
          (folder) => folder.coverMediaType === 'video' && folder.coverMediaId !== null,
        );
        const cover = imageCover ?? videoCover;
        return {
          id,
          name,
          imageCount: folders.reduce((total, folder) => total + folder.imageCount, 0),
          videoCount: folders.reduce((total, folder) => total + folder.videoCount, 0),
          mediaCount: folders.reduce((total, folder) => total + folder.mediaCount, 0),
          coverMediaId: cover?.coverMediaId ?? null,
          coverMediaType: cover?.coverMediaType ?? null,
        };
      });
    },

    getFolder(id) {
      const row = requireFolder(db, id);
      const configuredLibrary = db
        .select({ trashCapability: library.trashCapability })
        .from(library)
        .where(and(eq(library.id, row.libraryId), eq(library.enabled, 1)))
        .get();
      if (!configuredLibrary) throw new FolderLibraryNotFoundError(row.libraryId);
      const breadcrumb: { id: number; name: string }[] = [];
      const visited = new Set<number>();
      let current: typeof row | undefined = row;
      while (current) {
        if (visited.has(current.id)) throw new FolderHierarchyError(current.id);
        visited.add(current.id);
        breadcrumb.unshift({ id: current.id, name: current.name });
        current = current.parentId
          ? db.select().from(album).where(eq(album.id, current.parentId)).get()
          : undefined;
      }
      return {
        ...toFolder(row),
        breadcrumb,
        canTrash:
          configuredLibrary.trashCapability === 'available' ||
          configuredLibrary.trashCapability === 'direct',
      };
    },

    listSiblings(id) {
      const row = requireFolder(db, id);
      const parentCondition =
        row.parentId === null ? isNull(album.parentId) : eq(album.parentId, row.parentId);
      const items = db
        .select()
        .from(album)
        .where(
          and(
            eq(album.libraryRootId, requireLibraryRootId(row)),
            parentCondition,
            eq(album.status, 'active'),
            gt(album.mediaCount, 0),
          ),
        )
        .orderBy(asc(album.sortKey), asc(album.id))
        .all()
        .map(toFolder);
      return { items, selectedId: id };
    },

    listRootFolders(rootId, options) {
      requireEnabledRoot(db, rootId);
      return listFolders(
        db,
        [
          eq(album.libraryRootId, rootId),
          isNull(album.parentId),
          eq(album.status, 'active'),
          gt(album.mediaCount, 0),
        ],
        options,
      );
    },

    listChildren(id, options) {
      requireFolder(db, id);
      return listFolders(
        db,
        [eq(album.parentId, id), eq(album.status, 'active'), gt(album.mediaCount, 0)],
        options,
      );
    },

    listDirectImages(id, options) {
      requireFolder(db, id);
      const { cursor, limit } = options;
      const conditions: SQL[] = [
        eq(image.albumId, id),
        eq(image.status, 'active'),
        eq(image.mediaType, 'image'),
      ];
      if (cursor !== undefined) {
        const decoded = readFolderCursor(cursor);
        const cursorCondition = or(
          gt(image.sortKey, decoded.lastSortKey),
          and(eq(image.sortKey, decoded.lastSortKey), gt(image.id, decoded.lastId)),
        );
        if (!cursorCondition) throw new InvalidFolderCursorError();
        conditions.push(cursorCondition);
      }
      const rows = db
        .select()
        .from(image)
        .where(and(...conditions))
        .orderBy(asc(image.sortKey), asc(image.id))
        .limit(limit + 1)
        .all();
      const hasMore = rows.length > limit;
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page.map((row) => ({
          id: row.id,
          albumId: row.albumId,
          filename: row.filename,
          width: row.width,
          height: row.height,
          format: row.format,
          status: row.status,
          sortKey: row.sortKey,
        })),
        nextCursor: hasMore && last ? encodeCursor(last.id, last.sortKey) : null,
      };
    },

    listDirectMedia(id, options) {
      const folder = requireFolder(db, id);
      const configuredLibrary = db
        .select({ trashCapability: library.trashCapability })
        .from(library)
        .where(and(eq(library.id, folder.libraryId), eq(library.enabled, 1)))
        .get();
      if (!configuredLibrary) throw new FolderLibraryNotFoundError(folder.libraryId);
      const trashCapability = trashCapabilityDto(configuredLibrary.trashCapability);
      const conditions: SQL[] = [eq(image.albumId, id), eq(image.status, 'active')];
      if (options.cursor !== undefined) {
        const decoded = readMediaCursor(options.cursor);
        const laterInSameType = and(
          eq(image.mediaType, decoded.mediaType),
          or(
            gt(image.sortKey, decoded.sortKey),
            and(eq(image.sortKey, decoded.sortKey), gt(image.id, decoded.id)),
          ),
        );
        const cursorCondition =
          decoded.mediaType === 'image'
            ? or(laterInSameType, eq(image.mediaType, 'video'))
            : laterInSameType;
        if (!cursorCondition) throw new InvalidFolderCursorError();
        conditions.push(cursorCondition);
      }
      const rows = db
        .select()
        .from(image)
        .where(and(...conditions))
        .orderBy(
          sql`case when ${image.mediaType} = 'image' then 0 else 1 end`,
          asc(image.sortKey),
          asc(image.id),
        )
        .limit(options.limit + 1)
        .all();
      const page = rows.slice(0, options.limit);
      const last = page.at(-1);
      return {
        items: page.map((row) => ({
          id: row.id,
          albumId: row.albumId,
          filename: row.filename,
          mediaType: row.mediaType,
          width: row.width,
          height: row.height,
          durationMs: row.durationMs,
          format: row.format,
          status: row.status,
          sortKey: row.sortKey,
          isFavorite: row.isFavorite === 1,
          ...trashCapability,
        })),
        nextCursor:
          rows.length > options.limit && last ? encodeMediaCursor(last) : null,
      };
    },

    getFavoriteStatus(id) {
      return readFavoriteStatus(id);
    },

    setFavorite(id, isFavorite) {
      return setFolderFavorite(id, isFavorite);
    },
  };
  if (!cache) return uncached;

  return {
    searchFolders: (query, limit) => uncached.searchFolders(query, limit),
    listRoots: (libraryId) => {
      requireEnabledLibrary(db, libraryId);
      return cache.getOrCreate({ operation: 'library-roots', libraryId, folderId: null }, () =>
        uncached.listRoots(libraryId),
      );
    },
    listTopFolders: (libraryId, options) => {
      requireEnabledLibrary(db, libraryId);
      return cache.getOrCreate(
        { operation: 'library-top-folders', libraryId, folderId: null, parameters: options },
        () => uncached.listTopFolders(libraryId, options),
      );
    },
    listBrowseLibraries: () =>
      cache.getOrCreate({ operation: 'browse-libraries', libraryId: null, folderId: null }, () =>
        uncached.listBrowseLibraries(),
      ),
    getFolder: (id) => {
      requireFolder(db, id);
      return cache.getOrCreate({ operation: 'folder-detail', libraryId: null, folderId: id }, () =>
        uncached.getFolder(id),
      );
    },
    listSiblings: (id) => {
      requireFolder(db, id);
      return cache.getOrCreate(
        { operation: 'folder-siblings', libraryId: null, folderId: id },
        () => uncached.listSiblings(id),
      );
    },
    listRootFolders: (rootId, options) => {
      const root = requireEnabledRoot(db, rootId);
      return cache.getOrCreate(
        {
          operation: 'library-root-folders',
          libraryId: root.libraryId,
          folderId: null,
          parameters: { rootId, ...options },
        },
        () => uncached.listRootFolders(rootId, options),
      );
    },
    listChildren: (id, options) => {
      requireFolder(db, id);
      return cache.getOrCreate(
        { operation: 'folder-children', libraryId: null, folderId: id, parameters: options },
        () => uncached.listChildren(id, options),
      );
    },
    listDirectImages: (id, options) => {
      requireFolder(db, id);
      return cache.getOrCreate(
        { operation: 'folder-images', libraryId: null, folderId: id, parameters: options },
        () => uncached.listDirectImages(id, options),
      );
    },
    listDirectMedia: (id, options) => {
      requireFolder(db, id);
      return cache.getOrCreate(
        { operation: 'folder-media', libraryId: null, folderId: id, parameters: options },
        () => uncached.listDirectMedia(id, options),
      );
    },
    getFavoriteStatus: (id) => uncached.getFavoriteStatus(id),
    setFavorite: (id, isFavorite) => uncached.setFavorite(id, isFavorite),
  };
}

interface TopFolderCursor {
  sortKey: string;
  libraryRootId: number;
  id: number;
}

function encodeTopFolderCursor(row: typeof album.$inferSelect): string {
  return Buffer.from(
    JSON.stringify([row.sortKey, requireLibraryRootId(row), row.id]),
    'utf8',
  ).toString('base64url');
}

function decodeTopFolderCursor(cursor: string): TopFolderCursor {
  try {
    const data: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      !Array.isArray(data) ||
      data.length !== 3 ||
      typeof data[0] !== 'string' ||
      !Number.isInteger(data[1]) ||
      Number(data[1]) < 1 ||
      !Number.isInteger(data[2]) ||
      Number(data[2]) < 1
    ) {
      throw new InvalidFolderCursorError();
    }
    return { sortKey: data[0], libraryRootId: Number(data[1]), id: Number(data[2]) };
  } catch (error) {
    if (error instanceof InvalidFolderCursorError) throw error;
    throw new InvalidFolderCursorError();
  }
}

function readFolderCursor(cursor: string): { lastId: number; lastSortKey: string } {
  try {
    const decoded = decodeCursor(cursor);
    if (decoded.lastSortKey === undefined) throw new Error('Cursor is missing a sort key');
    return { lastId: decoded.lastId, lastSortKey: decoded.lastSortKey };
  } catch {
    throw new InvalidFolderCursorError();
  }
}

interface MediaCursor {
  mediaType: 'image' | 'video';
  sortKey: string;
  id: number;
}

function encodeMediaCursor(row: typeof image.$inferSelect): string {
  return Buffer.from(JSON.stringify([row.mediaType, row.sortKey, row.id]), 'utf8').toString('base64url');
}

function readMediaCursor(cursor: string): MediaCursor {
  try {
    const decoded: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      !Array.isArray(decoded) ||
      (decoded[0] !== 'image' && decoded[0] !== 'video') ||
      typeof decoded[1] !== 'string' ||
      !Number.isInteger(decoded[2]) ||
      decoded[2] < 1
    ) {
      throw new Error('Invalid media cursor');
    }
    return { mediaType: decoded[0], sortKey: decoded[1], id: decoded[2] };
  } catch {
    throw new InvalidFolderCursorError();
  }
}

function listFolders(
  db: AlbumVaultDatabase,
  baseConditions: SQL[],
  options: FolderPageOptions,
): FolderPage {
  const conditions = [...baseConditions];
  if (options.cursor !== undefined) {
    const decoded = readFolderCursor(options.cursor);
    const cursorCondition = or(
      gt(album.sortKey, decoded.lastSortKey),
      and(eq(album.sortKey, decoded.lastSortKey), gt(album.id, decoded.lastId)),
    );
    if (!cursorCondition) throw new InvalidFolderCursorError();
    conditions.push(cursorCondition);
  }
  const rows = db
    .select()
    .from(album)
    .where(and(...conditions))
    .orderBy(asc(album.sortKey), asc(album.id))
    .limit(options.limit + 1)
    .all();
  const hasMore = rows.length > options.limit;
  const page = rows.slice(0, options.limit);
  const last = page.at(-1);
  return {
    items: page.map(toFolder),
    nextCursor: hasMore && last ? encodeCursor(last.id, last.sortKey) : null,
  };
}

function requireFolder(db: AlbumVaultDatabase, id: number) {
  const row = db
    .select(getTableColumns(album))
    .from(album)
    .innerJoin(library, eq(album.libraryId, library.id))
    .where(and(eq(album.id, id), eq(album.status, 'active'), eq(library.enabled, 1)))
    .get();
  if (!row) throw new FolderNotFoundError(id);
  return row;
}

function requireEnabledLibrary(db: AlbumVaultDatabase, id: number): void {
  const row = db
    .select({ id: library.id })
    .from(library)
    .where(and(eq(library.id, id), eq(library.enabled, 1)))
    .get();
  if (!row) throw new FolderLibraryNotFoundError(id);
}

function requireEnabledRoot(db: AlbumVaultDatabase, id: number): { libraryId: number } {
  const row = db
    .select({ libraryId: libraryRoot.libraryId })
    .from(libraryRoot)
    .innerJoin(library, eq(libraryRoot.libraryId, library.id))
    .where(and(eq(libraryRoot.id, id), eq(library.enabled, 1)))
    .get();
  if (!row) throw new LibraryRootNotFoundError(id);
  return row;
}

function requireLibraryRootId(row: typeof album.$inferSelect): number {
  if (row.libraryRootId === null) throw new FolderHierarchyError(row.id);
  return row.libraryRootId;
}

function toFolder(row: typeof album.$inferSelect): Folder {
  return {
    id: row.id,
    libraryId: row.libraryId,
    libraryRootId: requireLibraryRootId(row),
    parentId: row.parentId,
    name: row.name,
    depth: row.depth,
    directImageCount: row.directImageCount,
    directVideoCount: row.directVideoCount,
    directMediaCount: row.directMediaCount,
    imageCount: row.imageCount,
    videoCount: row.videoCount,
    mediaCount: row.mediaCount,
    childFolderCount: row.childFolderCount,
    coverImageId: row.coverMediaType === 'image' ? row.coverImageId : null,
    coverMediaId: row.coverImageId,
    coverMediaType: row.coverMediaType,
    status: row.status,
    updatedAt: row.updatedAt,
  };
}

class FolderServiceError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'FolderServiceError';
  }
}

export class FolderNotFoundError extends FolderServiceError {
  constructor(id: number) {
    super(`Folder ${String(id)} not found`, ERROR_CODES.NOT_FOUND, 404);
  }
}

export class FolderLibraryNotFoundError extends FolderServiceError {
  constructor(id: number) {
    super(`Library ${String(id)} not found`, ERROR_CODES.NOT_FOUND, 404);
  }
}

export class LibraryRootNotFoundError extends FolderServiceError {
  constructor(id: number) {
    super(`Library root ${String(id)} not found`, ERROR_CODES.NOT_FOUND, 404);
  }
}

export class InvalidFolderCursorError extends FolderServiceError {
  constructor() {
    super('Invalid folder cursor', ERROR_CODES.VALIDATION_ERROR, 400);
  }
}

export class FolderHierarchyError extends FolderServiceError {
  constructor(id: number) {
    super(`Folder ${String(id)} has invalid hierarchy metadata`, ERROR_CODES.INTERNAL_ERROR, 500);
  }
}
