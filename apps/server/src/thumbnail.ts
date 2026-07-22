import { eq, type AlbumVaultDatabase } from '@albumvault/db';
import { and } from 'drizzle-orm';
import { image, imageVariant } from '@albumvault/db/schema';
import { ERROR_CODES } from '@albumvault/contracts';
import sharp from 'sharp';
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  statfs,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

// ── Constants ───────────────────────────────────────────────────

export const TRANSFORMER_VERSION = 1;
export const DEFAULT_THUMBNAIL_WIDTH = 480;
export const MAX_THUMBNAIL_WIDTH = 960;
export const THUMBNAIL_QUALITY = 85;
export const LOW_SPACE_THRESHOLD_BYTES = 500 * 1024 * 1024; // 500 MB
const CACHE_DIR = 'cache';
const THUMBNAIL_DIR = 'thumbnails';
const TEMP_DIR = 'tmp';
const TEMP_SUFFIX = '.tmp';

// Source images may be replaced between scans. The libvips operation cache can
// retain a memory-mapped source on Windows after a pipeline has completed.
sharp.cache(false);

const MIME_TYPES: Record<string, string> = {
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  png: 'image/png',
};

// ── Public interfaces ──────────────────────────────────────────

export interface ThumbnailOptions {
  width?: number;
  format?: 'jpeg' | 'webp' | 'png';
}

export interface ThumbnailResult {
  buffer: Buffer;
  width: number;
  height: number;
  format: string;
  contentType: string;
  etag: string;
  lastModified: string;
  cacheHit: boolean;
}

export interface ThumbnailService {
  getThumbnail(imageId: number, options?: ThumbnailOptions): Promise<ThumbnailResult>;
  cleanupStaleTempFiles(): Promise<number>;
}

export interface ImageDimensions {
  width: number;
  height: number;
  format: string;
}

export interface ThumbnailSource {
  normalizedPath: string;
  size: number;
  mtimeMs: number;
}

export type ThumbnailSourceResolver = (imageId: number) => Promise<ThumbnailSource>;

/** Image row data needed by the thumbnail service. */
export interface ImageRow {
  id: number;
  albumId: number;
  filename: string;
  normalizedPath: string;
  size: number;
  mtime: number;
  width: number | null;
  height: number | null;
  format: string | null;
  status: string;
  sortKey: string;
  createdAt: string;
  updatedAt: string;
}

/** Variant row data needed by the thumbnail service. */
export interface VariantRow {
  id: number;
  imageId: number;
  variantKind: string;
  filePath: string;
  width: number | null;
  height: number | null;
  format: string;
  fileSize: number | null;
  cacheKey: string;
  transformerVersion: number;
  lastAccessedAt: string;
  createdAt: string;
}

/**
 * Database abstraction for the thumbnail service.
 * Enables testability without a real SQLite connection.
 */
export interface ThumbnailStore {
  findImageById(id: number): ImageRow | undefined;
  updateImageDimensions(id: number, width: number, height: number, format: string): void;
  updateImageSource(id: number, size: number, mtime: number): void;
  markImageError(id: number): void;
  findVariant(imageId: number, cacheKey: string): VariantRow | undefined;
  touchVariant(id: number): void;
  insertVariant(params: {
    imageId: number;
    cacheKey: string;
    filePath: string;
    width: number;
    height: number;
    format: string;
    fileSize: number;
  }): void;
}

// ── Default store backed by real DB ────────────────────────────

export function createDbStore(db: AlbumVaultDatabase): ThumbnailStore {
  return {
    findImageById(id: number): ImageRow | undefined {
      const row = db.select().from(image).where(eq(image.id, id)).get();
      return row ?? undefined;
    },

    updateImageDimensions(id: number, width: number, height: number, format: string): void {
      db.update(image)
        .set({ width, height, format, status: 'active', updatedAt: new Date().toISOString() })
        .where(eq(image.id, id))
        .run();
    },

    updateImageSource(id: number, size: number, mtime: number): void {
      db.update(image)
        .set({
          size,
          mtime,
          width: null,
          height: null,
          format: null,
          status: 'active',
          updatedAt: new Date().toISOString(),
        })
        .where(eq(image.id, id))
        .run();
    },

    markImageError(id: number): void {
      db.update(image)
        .set({ status: 'error', updatedAt: new Date().toISOString() })
        .where(eq(image.id, id))
        .run();
    },

    findVariant(imageId: number, cacheKey: string): VariantRow | undefined {
      const row = db
        .select()
        .from(imageVariant)
        .where(and(eq(imageVariant.imageId, imageId), eq(imageVariant.cacheKey, cacheKey)))
        .get();
      return row ?? undefined;
    },

    touchVariant(id: number): void {
      db.update(imageVariant)
        .set({ lastAccessedAt: new Date().toISOString() })
        .where(eq(imageVariant.id, id))
        .run();
    },

    insertVariant(params: {
      imageId: number;
      cacheKey: string;
      filePath: string;
      width: number;
      height: number;
      format: string;
      fileSize: number;
    }): void {
      const now = new Date().toISOString();
      db.transaction((tx) => {
        tx.insert(imageVariant)
          .values({
            imageId: params.imageId,
            variantKind: 'thumbnail',
            filePath: params.filePath,
            width: params.width,
            height: params.height,
            format: params.format,
            fileSize: params.fileSize,
            cacheKey: params.cacheKey,
            transformerVersion: TRANSFORMER_VERSION,
            lastAccessedAt: now,
            createdAt: now,
          })
          .onConflictDoUpdate({
            target: imageVariant.cacheKey,
            set: {
              filePath: params.filePath,
              width: params.width,
              height: params.height,
              format: params.format,
              fileSize: params.fileSize,
              lastAccessedAt: now,
              transformerVersion: TRANSFORMER_VERSION,
            },
          })
          .run();
      });
    },
  };
}

// ── File system abstraction for testing ─────────────────────────

export interface ThumbnailFs {
  readFile(path: string): Promise<Buffer>;
  writeFile(path: string, data: Buffer): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  unlink(path: string): Promise<void>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>;
  readdir(path: string): Promise<string[]>;
  statfs(path: string): Promise<{ bsize: number; bavail: number }>;
  lstat(path: string): Promise<{ size: number; mtimeMs: number }>;
  exists(path: string): Promise<boolean>;
}

export const defaultFs: ThumbnailFs = {
  readFile,
  writeFile,
  rename,
  unlink,
  mkdir,
  readdir,
  statfs: async (p: string) => {
    const s = await statfs(p);
    return { bsize: s.bsize, bavail: s.bavail };
  },
  lstat: async (p: string) => {
    const s = await lstat(p);
    return { size: s.size, mtimeMs: s.mtimeMs };
  },
  exists: async (p: string) => {
    const { access } = await import('node:fs/promises');
    try {
      await access(p, constants.F_OK);
      return true;
    } catch {
      return false;
    }
  },
};

// ── Cache key ───────────────────────────────────────────────────

export interface CacheKeyInput {
  imageId: number;
  sourceSize: number;
  sourceMtime: number;
  variantKind: 'thumbnail';
  maxEdge: number;
  format: 'jpeg' | 'webp' | 'png';
  quality: number;
  transformerVersion: number;
}

export function createCacheKey(input: CacheKeyInput): string {
  const data = [
    String(input.imageId),
    String(input.sourceSize),
    String(input.sourceMtime),
    input.variantKind,
    String(input.maxEdge),
    input.format,
    String(input.quality),
    String(input.transformerVersion),
  ].join('\0');
  return createHash('sha256').update(data).digest('hex');
}

function etagFromKey(cacheKey: string): string {
  return `"${cacheKey}"`;
}

// ── Single-flight ───────────────────────────────────────────────

interface GenerationResult {
  buffer: Buffer;
  width: number;
  height: number;
}

class SingleFlight<T> {
  private readonly inFlight = new Map<string, Promise<T>>();

  async execute(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const promise = fn().finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    return promise;
  }
}

// ── Error classes ───────────────────────────────────────────────

class ThumbnailServiceError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'ThumbnailServiceError';
  }
}

export class ImageNotFoundError extends ThumbnailServiceError {
  constructor(id: number) {
    super(`Image ${String(id)} not found`, ERROR_CODES.NOT_FOUND, 404);
    this.name = 'ImageNotFoundError';
  }
}

export class SourceMissingError extends ThumbnailServiceError {
  constructor(imageId: number) {
    super(
      `Source file for image ${String(imageId)} no longer exists`,
      ERROR_CODES.SOURCE_MISSING,
      404,
    );
    this.name = 'SourceMissingError';
  }
}

export class CacheLowSpaceError extends ThumbnailServiceError {
  constructor(freeBytes: number) {
    super(
      `Insufficient disk space for thumbnail cache (${String(freeBytes)} bytes free)`,
      ERROR_CODES.CACHE_LOW_SPACE,
      503,
    );
    this.name = 'CacheLowSpaceError';
  }
}

export class ImageProcessingError extends ThumbnailServiceError {
  constructor(id: number, options?: ErrorOptions) {
    super(`Image ${String(id)} could not be processed`, ERROR_CODES.INTERNAL_ERROR, 500);
    this.name = 'ImageProcessingError';
    if (options?.cause !== undefined) this.cause = options.cause;
  }
}

export class SourceChangedError extends ThumbnailServiceError {
  constructor(id: number) {
    super(
      `Image ${String(id)} changed while its thumbnail was generated`,
      ERROR_CODES.CONFLICT,
      409,
    );
    this.name = 'SourceChangedError';
  }
}

// ── Service factory ─────────────────────────────────────────────

export function createThumbnailService(
  store: ThumbnailStore,
  dataDir: string,
  fs: ThumbnailFs = defaultFs,
  lowSpaceThresholdBytes = LOW_SPACE_THRESHOLD_BYTES,
  sourceResolver?: ThumbnailSourceResolver,
): ThumbnailService {
  const generationFlight = new SingleFlight<GenerationResult>();
  const metadataFlight = new SingleFlight<ImageDimensions>();
  const cacheRoot = join(dataDir, CACHE_DIR);
  const thumbnailRoot = join(cacheRoot, THUMBNAIL_DIR);
  const tempRoot = join(cacheRoot, TEMP_DIR);

  function cacheFilePath(cacheKey: string, format: string): string {
    const extension = format === 'jpeg' ? 'jpg' : format;
    return join(thumbnailRoot, cacheKey.slice(0, 2), `${cacheKey}.${extension}`);
  }

  async function ensureCacheDirs(targetPath?: string): Promise<void> {
    await Promise.all([
      fs.mkdir(tempRoot, { recursive: true }),
      fs.mkdir(targetPath ? join(thumbnailRoot, targetPath.slice(0, 2)) : thumbnailRoot, {
        recursive: true,
      }),
    ]);
  }

  async function checkDiskSpace(): Promise<void> {
    try {
      await ensureCacheDirs();
      const stats = await fs.statfs(cacheRoot);
      const freeBytes = BigInt(stats.bsize) * BigInt(stats.bavail);
      if (freeBytes < BigInt(lowSpaceThresholdBytes)) {
        throw new CacheLowSpaceError(Number(freeBytes));
      }
    } catch (error) {
      if (error instanceof CacheLowSpaceError) throw error;
      // If we can't check disk space, proceed permissively
    }
  }

  /** Extract dimensions from a source image file using sharp. */
  async function extractAndStoreDimensions(
    imageRow: ImageRow,
    sourcePath: string,
  ): Promise<ImageDimensions> {
    const metadataPipeline = sharp(sourcePath, { failOn: 'error' });
    try {
      const metadata = await metadataPipeline.metadata();
      const swapsDimensions =
        metadata.orientation !== undefined &&
        metadata.orientation >= 5 &&
        metadata.orientation <= 8;
      const dims: ImageDimensions = {
        width: swapsDimensions ? (metadata.height ?? 0) : (metadata.width ?? 0),
        height: swapsDimensions ? (metadata.width ?? 0) : (metadata.height ?? 0),
        format: metadata.format ?? 'unknown',
      };

      if (dims.width < 1 || dims.height < 1 || dims.format === 'unknown') {
        throw new Error('Image metadata is incomplete');
      }

      store.updateImageDimensions(imageRow.id, dims.width, dims.height, dims.format);
      return dims;
    } catch (error: unknown) {
      store.markImageError(imageRow.id);
      throw new ImageProcessingError(imageRow.id, { cause: error });
    } finally {
      metadataPipeline.destroy();
    }
  }

  /** Generate a thumbnail buffer using sharp. */
  async function generateThumbnailBuffer(
    sourcePath: string,
    width: number,
    format: string,
  ): Promise<{ buffer: Buffer; width: number; height: number }> {
    const pipeline = sharp(sourcePath, { failOn: 'error' }).rotate().toColorspace('srgb');

    pipeline.resize(width, width, {
      fit: 'inside',
      withoutEnlargement: true,
    });

    if (format === 'jpeg') {
      pipeline.jpeg({ quality: THUMBNAIL_QUALITY });
    } else if (format === 'webp') {
      pipeline.webp({ quality: THUMBNAIL_QUALITY });
    } else if (format === 'png') {
      pipeline.png();
    }

    let buffer: Buffer;
    try {
      buffer = await pipeline.toBuffer();
    } finally {
      pipeline.destroy();
    }
    const meta = await sharp(buffer).metadata();

    return {
      buffer,
      width: meta.width ?? 0,
      height: meta.height ?? 0,
    };
  }

  /** Atomically write a buffer to a cache file. */
  async function atomicWrite(targetPath: string, buffer: Buffer): Promise<void> {
    const tempPath = join(tempRoot, `${randomUUID()}${TEMP_SUFFIX}`);
    try {
      await fs.writeFile(tempPath, buffer);
      await fs.rename(tempPath, targetPath);
    } catch (error) {
      try {
        await fs.unlink(tempPath);
      } catch {
        // Ignore cleanup errors
      }
      throw error;
    }
  }

  async function readCachedThumbnail(
    imageId: number,
    cacheKey: string,
    width: number,
    contentType: string,
    sourceMtime: number,
  ): Promise<ThumbnailResult | null> {
    const existingVariant = store.findVariant(imageId, cacheKey);
    if (!existingVariant) return null;
    try {
      if (!(await fs.exists(existingVariant.filePath))) return null;
      const fileData = await fs.readFile(existingVariant.filePath);
      store.touchVariant(existingVariant.id);
      return {
        buffer: fileData,
        width: existingVariant.width ?? width,
        height: existingVariant.height ?? 0,
        format: existingVariant.format,
        contentType: MIME_TYPES[existingVariant.format] ?? contentType,
        etag: etagFromKey(cacheKey),
        lastModified: new Date(sourceMtime).toUTCString(),
        cacheHit: true,
      };
    } catch {
      return null;
    }
  }

  return {
    async getThumbnail(imageId, options = {}): Promise<ThumbnailResult> {
      const width = options.width ?? DEFAULT_THUMBNAIL_WIDTH;
      const format = options.format ?? 'jpeg';
      const contentType = MIME_TYPES[format] ?? 'image/jpeg';

      if (width < 16 || width > MAX_THUMBNAIL_WIDTH || !(format in MIME_TYPES)) {
        throw new ThumbnailServiceError(
          'Invalid thumbnail parameters',
          ERROR_CODES.VALIDATION_ERROR,
          400,
        );
      }

      // 1. Look up the image record
      const imageRow = store.findImageById(imageId);
      if (!imageRow) throw new ImageNotFoundError(imageId);

      // 2. Serve a variant keyed by the latest completed scan without touching the source.
      let sourceMtime = imageRow.mtime;
      let cacheKey = createCacheKey({
        imageId,
        sourceSize: imageRow.size,
        sourceMtime,
        variantKind: 'thumbnail',
        maxEdge: width,
        format,
        quality: THUMBNAIL_QUALITY,
        transformerVersion: TRANSFORMER_VERSION,
      });
      const storedVariant = await readCachedThumbnail(
        imageId,
        cacheKey,
        width,
        contentType,
        sourceMtime,
      );
      if (storedVariant) return storedVariant;

      // 3. Cache miss: read the live source signature before generating.
      let sourcePath = imageRow.normalizedPath;
      let sourceStat: { size: number; mtimeMs: number };
      if (sourceResolver) {
        const source = await sourceResolver(imageId);
        sourcePath = source.normalizedPath;
        sourceStat = source;
      } else {
        try {
          sourceStat = await fs.lstat(sourcePath);
        } catch {
          throw new SourceMissingError(imageId);
        }
      }
      sourceMtime = Math.floor(sourceStat.mtimeMs);
      const sourceChanged = imageRow.size !== sourceStat.size || imageRow.mtime !== sourceMtime;
      if (sourceChanged) store.updateImageSource(imageId, sourceStat.size, sourceMtime);

      // 4. Rebuild the key from the live source in case scan metadata was stale.
      cacheKey = createCacheKey({
        imageId,
        sourceSize: sourceStat.size,
        sourceMtime,
        variantKind: 'thumbnail',
        maxEdge: width,
        format,
        quality: THUMBNAIL_QUALITY,
        transformerVersion: TRANSFORMER_VERSION,
      });
      const cachedPath = cacheFilePath(cacheKey, format);
      const etag = etagFromKey(cacheKey);
      const lastModified = new Date(sourceMtime).toUTCString();

      // 5. A live signature can already have a variant when stored metadata lagged behind.
      const liveVariant = await readCachedThumbnail(
        imageId,
        cacheKey,
        width,
        contentType,
        sourceMtime,
      );
      if (liveVariant) return liveVariant;

      // 6. Extract missing or invalidated source metadata as an isolated task.
      if (sourceChanged || !imageRow.width || !imageRow.height || !imageRow.format) {
        await metadataFlight.execute(`metadata:${cacheKey}`, () =>
          extractAndStoreDimensions(imageRow, sourcePath),
        );
      }

      // 7. Check disk space before generating.
      await checkDiskSpace();

      // 8. Single-flight generation.
      const generationResult = await generationFlight.execute(cacheKey, async () => {
        const result = await generateThumbnailBuffer(sourcePath, width, format);

        const afterGeneration = await fs.lstat(sourcePath);
        if (
          afterGeneration.size !== sourceStat.size ||
          Math.floor(afterGeneration.mtimeMs) !== sourceMtime
        ) {
          throw new SourceChangedError(imageId);
        }

        // 9. Atomically write to cache
        await ensureCacheDirs(cacheKey);
        await atomicWrite(cachedPath, result.buffer);

        // 10. Record in the database only after the atomic rename.
        try {
          store.insertVariant({
            imageId,
            cacheKey,
            filePath: cachedPath,
            width: result.width,
            height: result.height,
            format,
            fileSize: result.buffer.length,
          });
        } catch (error: unknown) {
          await fs.unlink(cachedPath).catch(() => undefined);
          throw error;
        }

        return result;
      });

      return {
        buffer: generationResult.buffer,
        width: generationResult.width,
        height: generationResult.height,
        format,
        contentType,
        etag,
        lastModified,
        cacheHit: false,
      };
    },

    async cleanupStaleTempFiles(): Promise<number> {
      let cleaned = 0;
      try {
        const entries = await fs.readdir(tempRoot);
        for (const entry of entries) {
          if (entry.endsWith(TEMP_SUFFIX)) {
            try {
              await fs.unlink(join(tempRoot, entry));
              cleaned++;
            } catch {
              // If file is locked or already deleted, skip
            }
          }
        }
      } catch {
        // Directory may not exist yet
      }
      return cleaned;
    },
  };
}
