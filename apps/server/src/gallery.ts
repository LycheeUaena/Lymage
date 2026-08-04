import { eq, type AlbumVaultDatabase } from '@albumvault/db';
import { and, or, asc, desc, gt, lt, like, type SQL } from 'drizzle-orm';
import { album, image, library, libraryRoot } from '@albumvault/db/schema';
import {
  ERROR_CODES,
  type AlbumListItem,
  type AlbumDetail,
  type AlbumImageItem,
  type MediaPage,
  type MediaItem,
  decodeCursor,
  encodeCursor,
} from '@albumvault/contracts';
import { open, realpath, stat, type FileHandle } from 'node:fs/promises';
import { isPathUnderRoot } from './path.js';
import { trashCapabilityDto } from './trash-capability.js';

// ── Types ───────────────────────────────────────────────────────

export interface AlbumListOptions {
  cursor?: string;
  limit: number;
  search?: string;
  sort: 'name' | 'updatedAt' | 'imageCount';
  order: 'asc' | 'desc';
}

export interface AlbumListResult {
  items: AlbumListItem[];
  nextCursor: string | null;
}

export interface AlbumImagesOptions {
  cursor?: string;
  limit: number;
}

export interface AlbumImagesResult {
  items: AlbumImageItem[];
  nextCursor: string | null;
}

export interface FavoriteMediaOptions {
  cursor?: string;
  limit: number;
  folderId?: number;
}

export interface ImageMeta {
  id: number;
  albumId: number;
  filename: string;
  width: number | null;
  height: number | null;
  format: string | null;
  status: string;
  sortKey: string;
  createdAt: string;
  updatedAt: string;
}

export interface ImageFileInfo {
  meta: ImageMeta;
  normalizedPath: string;
  mtimeMs: number;
  size: number;
}

export interface MediaFileInfo {
  meta: MediaItem;
  normalizedPath: string;
  mtimeMs: number;
  size: number;
}

export interface MediaStreamInfo {
  meta: MediaItem;
  handle: FileHandle;
  mtimeMs: number;
  size: number;
}

export interface ImageStreamInfo extends Omit<MediaStreamInfo, 'meta'> {
  meta: ImageMeta;
}

export interface GalleryFileSystem {
  realpath: typeof realpath;
  stat: typeof stat;
  open: typeof open;
}

// ── Error classes ───────────────────────────────────────────────

class GalleryError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'GalleryError';
  }
}

export class AlbumNotFoundError extends GalleryError {
  constructor(id: number) {
    super(`Album ${String(id)} not found`, ERROR_CODES.NOT_FOUND, 404);
    this.name = 'AlbumNotFoundError';
  }
}

export class ImageNotFoundError extends GalleryError {
  constructor(id: number) {
    super(`Image ${String(id)} not found`, ERROR_CODES.NOT_FOUND, 404);
    this.name = 'ImageNotFoundError';
  }
}

export class ImageNotAccessibleError extends GalleryError {
  constructor(id: number, reason: string) {
    super(`Image ${String(id)} is not accessible: ${reason}`, ERROR_CODES.PERMISSION_DENIED, 403);
    this.name = 'ImageNotAccessibleError';
  }
}

export class ImagePathEscapeError extends GalleryError {
  constructor() {
    super(
      'Image path is outside its configured library roots',
      ERROR_CODES.PATH_OUTSIDE_LIBRARY,
      403,
    );
    this.name = 'ImagePathEscapeError';
  }
}

export class ImageSourceMissingError extends GalleryError {
  constructor(id: number) {
    super(`Source file for image ${String(id)} is missing`, ERROR_CODES.SOURCE_MISSING, 404);
    this.name = 'ImageSourceMissingError';
  }
}

export class InvalidCursorError extends GalleryError {
  constructor() {
    super('Cursor is invalid for this request', ERROR_CODES.VALIDATION_ERROR, 400);
    this.name = 'InvalidCursorError';
  }
}

// ── Service ─────────────────────────────────────────────────────

export class FavoriteUnsupportedMediaError extends GalleryError {
  constructor(id: number) {
    super(`Media ${String(id)} is not an image and cannot be favorited`, ERROR_CODES.VALIDATION_ERROR, 400);
    this.name = 'FavoriteUnsupportedMediaError';
  }
}

export interface GalleryService {
  listAlbums(options: AlbumListOptions): Promise<AlbumListResult>;
  getAlbum(id: number): Promise<AlbumDetail>;
  getAlbumImages(albumId: number, options: AlbumImagesOptions): Promise<AlbumImagesResult>;
  listFavoriteMedia(options: FavoriteMediaOptions): Promise<MediaPage>;
  setMediaFavorite(id: number, isFavorite: boolean): Promise<MediaItem>;
  getMediaMeta(id: number): Promise<MediaItem>;
  getMediaForReading(id: number): Promise<MediaFileInfo>;
  openMediaForStreaming(id: number): Promise<MediaStreamInfo>;
  getImageMeta(id: number): Promise<ImageMeta>;
  getImageForReading(id: number): Promise<ImageFileInfo>;
  openImageForStreaming(id: number): Promise<ImageStreamInfo>;
}

export function createGalleryService(
  db: AlbumVaultDatabase,
  fileSystem: GalleryFileSystem = { realpath, stat, open },
): GalleryService {
  function getSortColumn(sort: string) {
    switch (sort) {
      case 'name':
        return album.name;
      case 'imageCount':
        return album.imageCount;
      default:
        return album.updatedAt;
    }
  }

  function readCursor(cursor: string): { lastId: number; lastSortKey: string } {
    try {
      const decoded = decodeCursor(cursor);
      if (decoded.lastSortKey === undefined) throw new InvalidCursorError();
      return { lastId: decoded.lastId, lastSortKey: decoded.lastSortKey };
    } catch (error) {
      if (error instanceof InvalidCursorError) throw error;
      throw new InvalidCursorError();
    }
  }

  function toMediaMeta(row: typeof image.$inferSelect, trashCapability: string): MediaItem {
    return {
      id: row.id,
      albumId: row.albumId,
      filename: row.filename,
      width: row.width,
      height: row.height,
      mediaType: row.mediaType,
      durationMs: row.durationMs,
      format: row.format,
      status: row.status,
      sortKey: row.sortKey,
      isFavorite: row.isFavorite === 1,
      ...trashCapabilityDto(trashCapability),
    };
  }

  function toImageMeta(row: typeof image.$inferSelect): ImageMeta {
    return {
      id: row.id,
      albumId: row.albumId,
      filename: row.filename,
      width: row.width,
      height: row.height,
      format: row.format,
      status: row.status,
      sortKey: row.sortKey,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  function loadReadableMedia(id: number, requiredType?: 'image') {
    const rows = db
      .select({
        media: image,
        libraryId: album.libraryId,
        libraryEnabled: library.enabled,
        trashCapability: library.trashCapability,
        rootPath: libraryRoot.normalizedPath,
      })
      .from(image)
      .innerJoin(album, eq(image.albumId, album.id))
      .innerJoin(library, eq(album.libraryId, library.id))
      .leftJoin(libraryRoot, eq(libraryRoot.libraryId, album.libraryId))
      .where(eq(image.id, id))
      .all();
    const first = rows[0];
    if (!first || (requiredType && first.media.mediaType !== requiredType)) {
      throw new ImageNotFoundError(id);
    }
    if (first.media.status !== 'active' || first.libraryEnabled !== 1) {
      const reason =
        first.media.status !== 'active'
          ? `status is '${first.media.status}'`
          : 'library is disabled';
      throw new ImageNotAccessibleError(id, reason);
    }
    return {
      row: first.media,
      trashCapability: first.trashCapability,
      roots: rows.flatMap(({ rootPath }) => (rootPath === null ? [] : [rootPath])),
    };
  }

  async function resolveReadableSource(id: number, normalizedPath: string, roots: string[]) {
    if (roots.length === 0) throw new ImagePathEscapeError();
    let sourcePath: string;
    try {
      sourcePath = await fileSystem.realpath(normalizedPath);
    } catch (error: unknown) {
      mapFileError(id, error);
    }
    const realRoots = await Promise.all(
      roots.map(async (root) => {
        try {
          return await fileSystem.realpath(root);
        } catch {
          return null;
        }
      }),
    );
    if (!realRoots.some((root) => root !== null && isPathUnderRoot(sourcePath, root))) {
      throw new ImagePathEscapeError();
    }
    return sourcePath;
  }

  function mapFileError(id: number, error: unknown): never {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new ImageSourceMissingError(id);
    if (code === 'EACCES' || code === 'EPERM') {
      throw new ImageNotAccessibleError(id, 'permission denied');
    }
    throw error;
  }

  async function getForReading(id: number, requiredType?: 'image') {
    const { row, roots, trashCapability } = loadReadableMedia(id, requiredType);
    const sourcePath = await resolveReadableSource(id, row.sourcePath ?? row.normalizedPath, roots);
    let sourceStat;
    try {
      sourceStat = await fileSystem.stat(sourcePath);
    } catch (error: unknown) {
      mapFileError(id, error);
    }
    if (!sourceStat.isFile()) throw new ImageSourceMissingError(id);
    return {
      row,
      info: {
        meta: toMediaMeta(row, trashCapability),
        normalizedPath: sourcePath,
        mtimeMs: sourceStat.mtimeMs,
        size: sourceStat.size,
      },
    };
  }

  async function openForStreaming(id: number, requiredType?: 'image') {
    const { row, roots, trashCapability } = loadReadableMedia(id, requiredType);
    const sourcePath = await resolveReadableSource(id, row.sourcePath ?? row.normalizedPath, roots);
    let handle: FileHandle;
    try {
      handle = await fileSystem.open(sourcePath, 'r');
    } catch (error: unknown) {
      mapFileError(id, error);
    }
    try {
      const sourceStat = await handle.stat();
      if (!sourceStat.isFile()) throw new ImageSourceMissingError(id);
      return {
        row,
        info: {
          meta: toMediaMeta(row, trashCapability),
          handle,
          mtimeMs: sourceStat.mtimeMs,
          size: sourceStat.size,
        },
      };
    } catch (error) {
      await handle.close().catch(() => undefined);
      if (error instanceof ImageSourceMissingError) throw error;
      mapFileError(id, error);
    }
  }

  return {
    async listAlbums(options): Promise<AlbumListResult> {
      await Promise.resolve();
      const queryLimit = options.limit;
      const fetchLimit = queryLimit + 1; // Fetch one extra to determine nextCursor
      const orderDir = options.order === 'asc' ? asc : desc;

      // Build conditions
      const conditions: SQL[] = [eq(album.status, 'active')];

      // Search filter
      if (options.search) {
        conditions.push(like(album.name, `%${options.search}%`));
      }

      // Cursor condition
      if (options.cursor) {
        const decoded = readCursor(options.cursor);
        const sortCol = getSortColumn(options.sort);
        const cursorValue =
          options.sort === 'imageCount' ? Number(decoded.lastSortKey) : decoded.lastSortKey;
        if (options.sort === 'imageCount' && !Number.isInteger(cursorValue)) {
          throw new InvalidCursorError();
        }

        if (options.order === 'asc') {
          const cursorCondition = or(
            gt(sortCol, cursorValue),
            and(eq(sortCol, cursorValue), gt(album.id, decoded.lastId)),
          );
          if (cursorCondition) conditions.push(cursorCondition);
        } else {
          const cursorCondition = or(
            lt(sortCol, cursorValue),
            and(eq(sortCol, cursorValue), lt(album.id, decoded.lastId)),
          );
          if (cursorCondition) conditions.push(cursorCondition);
        }
      }

      const rows = db
        .select({
          id: album.id,
          name: album.name,
          imageCount: album.imageCount,
          coverImageId: album.coverImageId,
          coverMediaType: album.coverMediaType,
          updatedAt: album.updatedAt,
        })
        .from(album)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(orderDir(getSortColumn(options.sort)), orderDir(album.id))
        .limit(fetchLimit)
        .all();

      // Determine nextCursor
      let nextCursor: string | null = null;
      if (rows.length > queryLimit) {
        const last = rows.at(queryLimit - 1);
        if (!last) throw new InvalidCursorError();
        const lastSortValue =
          options.sort === 'name'
            ? last.name
            : options.sort === 'imageCount'
              ? last.imageCount
              : last.updatedAt;
        nextCursor = encodeCursor(last.id, String(lastSortValue));
        rows.pop(); // Remove the extra item
      }

      return {
        items: rows.map(({ coverMediaType, ...row }) => ({
          ...row,
          coverImageId: coverMediaType === 'image' ? row.coverImageId : null,
        })),
        nextCursor,
      };
    },

    async getAlbum(id): Promise<AlbumDetail> {
      await Promise.resolve();
      const row = db.select().from(album).where(eq(album.id, id)).get();
      if (!row) throw new AlbumNotFoundError(id);

      return {
        id: row.id,
        name: row.name,
        imageCount: row.imageCount,
        coverImageId: row.coverMediaType === 'image' ? row.coverImageId : null,
        libraryId: row.libraryId,
        status: row.status,
        sortKey: row.sortKey,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    },

    async getAlbumImages(albumId, options): Promise<AlbumImagesResult> {
      await Promise.resolve();
      const queryLimit = options.limit;
      const fetchLimit = queryLimit + 1;

      // Verify album exists
      const albumRow = db.select({ id: album.id }).from(album).where(eq(album.id, albumId)).get();
      if (!albumRow) throw new AlbumNotFoundError(albumId);

      // Build cursor condition
      const conditions: SQL[] = [
        eq(image.albumId, albumId),
        eq(image.status, 'active'),
        eq(image.mediaType, 'image'),
      ];

      if (options.cursor) {
        const decoded = readCursor(options.cursor);
        const cursorCondition = or(
          gt(image.sortKey, decoded.lastSortKey),
          and(eq(image.sortKey, decoded.lastSortKey), gt(image.id, decoded.lastId)),
        );
        if (cursorCondition) conditions.push(cursorCondition);
      }

      const rows = db
        .select({
          id: image.id,
          albumId: image.albumId,
          filename: image.filename,
          width: image.width,
          height: image.height,
          format: image.format,
          status: image.status,
          sortKey: image.sortKey,
        })
        .from(image)
        .where(and(...conditions))
        .orderBy(asc(image.sortKey), asc(image.id))
        .limit(fetchLimit)
        .all();

      // Determine nextCursor
      let nextCursor: string | null = null;
      if (rows.length > queryLimit) {
        const last = rows.at(queryLimit - 1);
        if (!last) throw new InvalidCursorError();
        nextCursor = encodeCursor(last.id, last.sortKey);
        rows.pop();
      }

      return { items: rows, nextCursor };
    },

    async listFavoriteMedia(options): Promise<MediaPage> {
      await Promise.resolve();
      const conditions: SQL[] = [
        eq(image.isFavorite, 1),
        eq(image.status, 'active'),
        eq(image.mediaType, 'image'),
        eq(album.status, 'active'),
        eq(library.enabled, 1),
      ];
      if (options.folderId !== undefined) conditions.push(eq(image.albumId, options.folderId));
      if (options.cursor) {
        const decoded = readCursor(options.cursor);
        const cursorCondition = or(
          lt(image.updatedAt, decoded.lastSortKey),
          and(eq(image.updatedAt, decoded.lastSortKey), lt(image.id, decoded.lastId)),
        );
        if (cursorCondition) conditions.push(cursorCondition);
      }
      const rows = db
        .select({ media: image, trashCapability: library.trashCapability })
        .from(image)
        .innerJoin(album, eq(image.albumId, album.id))
        .innerJoin(library, eq(album.libraryId, library.id))
        .where(and(...conditions))
        .orderBy(desc(image.updatedAt), desc(image.id))
        .limit(options.limit + 1)
        .all();
      const page = rows.slice(0, options.limit);
      const last = page.at(-1);
      return {
        items: page.map(({ media, trashCapability }) => toMediaMeta(media, trashCapability)),
        nextCursor:
          rows.length > options.limit && last ? encodeCursor(last.media.id, last.media.updatedAt) : null,
      };
    },

    async setMediaFavorite(id, isFavorite): Promise<MediaItem> {
      await Promise.resolve();
      const result = db
        .select({ media: image, trashCapability: library.trashCapability })
        .from(image)
        .innerJoin(album, eq(image.albumId, album.id))
        .innerJoin(library, eq(album.libraryId, library.id))
        .where(eq(image.id, id))
        .get();
      if (!result) throw new ImageNotFoundError(id);
      if (result.media.mediaType !== 'image') throw new FavoriteUnsupportedMediaError(id);
      const updatedAt = new Date().toISOString();
      db.update(image)
        .set({ isFavorite: isFavorite ? 1 : 0, updatedAt })
        .where(eq(image.id, id))
        .run();
      return toMediaMeta(
        { ...result.media, isFavorite: isFavorite ? 1 : 0, updatedAt },
        result.trashCapability,
      );
    },

    async getMediaMeta(id): Promise<MediaItem> {
      await Promise.resolve();
      const result = db
        .select({ media: image, trashCapability: library.trashCapability })
        .from(image)
        .innerJoin(album, eq(image.albumId, album.id))
        .innerJoin(library, eq(album.libraryId, library.id))
        .where(eq(image.id, id))
        .get();
      if (!result) throw new ImageNotFoundError(id);
      return toMediaMeta(result.media, result.trashCapability);
    },

    async getMediaForReading(id): Promise<MediaFileInfo> {
      return (await getForReading(id)).info;
    },

    async openMediaForStreaming(id): Promise<MediaStreamInfo> {
      return (await openForStreaming(id)).info;
    },

    async getImageMeta(id): Promise<ImageMeta> {
      await Promise.resolve();
      const row = db.select().from(image).where(eq(image.id, id)).get();
      if (row?.mediaType !== 'image') throw new ImageNotFoundError(id);
      return toImageMeta(row);
    },

    async getImageForReading(id): Promise<ImageFileInfo> {
      const { info, row } = await getForReading(id, 'image');
      return { ...info, meta: toImageMeta(row) };
    },

    async openImageForStreaming(id): Promise<ImageStreamInfo> {
      const { info, row } = await openForStreaming(id, 'image');
      return { ...info, meta: toImageMeta(row) };
    },
  };
}
