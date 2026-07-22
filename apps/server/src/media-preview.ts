import { execFile as execFileCallback } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ERROR_CODES } from '@albumvault/contracts';
import { eq, type AlbumVaultDatabase } from '@albumvault/db';
import { image, imageVariant } from '@albumvault/db/schema';
import { and } from 'drizzle-orm';

const execFile = promisify(execFileCallback);

export const POSTER_FORMAT = 'jpeg';
export const POSTER_QSCALE = 3;
export const POSTER_TRANSFORMER_VERSION = 1;
export const DEFAULT_POSTER_WIDTH = 480;
export const MAX_POSTER_WIDTH = 960;
export const DEFAULT_PREVIEW_CONCURRENCY = 2;
const DEFAULT_TIMEOUT_MS = 15_000;

export interface MediaToolRunner {
  run(
    executable: string,
    args: string[],
    timeoutMs: number,
  ): Promise<{ stdout: string; stderr?: string }>;
}

export const defaultMediaToolRunner: MediaToolRunner = {
  async run(executable, args, timeoutMs) {
    const result = await execFile(executable, args, {
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
      timeout: timeoutMs,
    });
    return { stdout: result.stdout, stderr: result.stderr };
  },
};

export interface MediaPreviewFs {
  mkdir(path: string, options?: { recursive?: boolean }): Promise<unknown>;
  writeFile(path: string, data: Buffer): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
  readFile(path: string): Promise<Buffer>;
  exists(path: string): Promise<boolean>;
}

const defaultFs: MediaPreviewFs = {
  mkdir: async (path, options) => mkdir(path, options),
  writeFile,
  rename,
  unlink,
  readFile,
  exists: async (path) => {
    try {
      await access(path, constants.F_OK);
      return true;
    } catch {
      return false;
    }
  },
};

export interface MediaPreviewRow {
  id: number;
  mediaType: string;
  status: string;
  size: number;
  mtime: number;
  width: number | null;
  height: number | null;
  format: string | null;
  durationMs: number | null;
}

export interface PosterVariantRow {
  id: number;
  filePath: string;
  width: number | null;
  height: number | null;
  format: string;
  cacheKey: string;
}

export interface MediaPreviewStore {
  findMedia(id: number): MediaPreviewRow | undefined;
  findVariant(id: number, cacheKey: string): PosterVariantRow | undefined;
  insertVariant(params: {
    imageId: number;
    cacheKey: string;
    filePath: string;
    width: number;
    height: number;
    format: string;
    fileSize: number;
    variantKind?: 'poster';
  }): void;
  touchVariant(id: number): void;
  updateMediaMetadata(
    id: number,
    params: { width: number; height: number; format: string; durationMs: number },
  ): void;
}

export interface MediaSource {
  normalizedPath: string;
  size: number;
  mtimeMs: number;
}

export interface PosterResult {
  buffer: Buffer;
  width: number;
  height: number;
  format: string;
  contentType: string;
  etag: string;
  lastModified: string;
  filePath: string;
  cacheKey: string;
  durationMs: number | null;
  cacheHit: boolean;
}

export interface PosterCacheKeyInput {
  mediaId: number;
  sourceSize: number;
  sourceMtime: number;
  width: number;
  format: string;
  qscale: number;
  transformerVersion: number;
}

export function createPosterCacheKey(input: PosterCacheKeyInput): string {
  return createHash('sha256')
    .update(
      [
        input.mediaId,
        input.sourceSize,
        input.sourceMtime,
        input.width,
        input.format,
        input.qscale,
        input.transformerVersion,
      ].join('\0'),
    )
    .digest('hex');
}

export class MediaPreviewError extends Error {
  readonly code = ERROR_CODES.PREVIEW_UNAVAILABLE;
  readonly statusCode = 503;

  constructor(options?: ErrorOptions) {
    super('Video preview is temporarily unavailable', options);
    this.name = 'MediaPreviewError';
  }
}

class MediaPreviewNotFoundError extends Error {
  readonly code = ERROR_CODES.NOT_FOUND;
  readonly statusCode = 404;

  constructor() {
    super('Media not found');
    this.name = 'MediaPreviewNotFoundError';
  }
}

class InvalidPosterOptionsError extends Error {
  readonly code = ERROR_CODES.VALIDATION_ERROR;
  readonly statusCode = 400;

  constructor() {
    super('Invalid thumbnail parameters');
    this.name = 'InvalidPosterOptionsError';
  }
}

interface ProbeMetadata {
  width: number;
  height: number;
  format: string;
  durationMs: number;
}

class SingleFlight<T> {
  private readonly active = new Map<string, Promise<T>>();

  execute(key: string, operation: () => Promise<T>): Promise<T> {
    const existing = this.active.get(key);
    if (existing) return existing;
    const promise = operation().finally(() => this.active.delete(key));
    this.active.set(key, promise);
    return promise;
  }
}

class Semaphore {
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly limit: number) {}

  async execute<T>(operation: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.active += 1;
    try {
      return await operation();
    } finally {
      this.active -= 1;
      this.waiting.shift()?.();
    }
  }
}

export function createMediaPreviewStore(db: AlbumVaultDatabase): MediaPreviewStore {
  return {
    findMedia(id) {
      const row = db.select().from(image).where(eq(image.id, id)).get();
      return row
        ? {
            id: row.id,
            mediaType: row.mediaType,
            status: row.status,
            size: row.size,
            mtime: row.mtime,
            width: row.width,
            height: row.height,
            format: row.format,
            durationMs: row.durationMs,
          }
        : undefined;
    },
    findVariant(id, cacheKey) {
      const row = db
        .select()
        .from(imageVariant)
        .where(and(eq(imageVariant.imageId, id), eq(imageVariant.cacheKey, cacheKey)))
        .get();
      return row
        ? {
            id: row.id,
            filePath: row.filePath,
            width: row.width,
            height: row.height,
            format: row.format,
            cacheKey: row.cacheKey,
          }
        : undefined;
    },
    touchVariant(id) {
      db.update(imageVariant)
        .set({ lastAccessedAt: new Date().toISOString() })
        .where(eq(imageVariant.id, id))
        .run();
    },
    insertVariant(params) {
      const now = new Date().toISOString();
      db.insert(imageVariant)
        .values({
          imageId: params.imageId,
          variantKind: 'poster',
          filePath: params.filePath,
          width: params.width,
          height: params.height,
          format: params.format,
          fileSize: params.fileSize,
          cacheKey: params.cacheKey,
          transformerVersion: POSTER_TRANSFORMER_VERSION,
          lastAccessedAt: now,
          createdAt: now,
        })
        .onConflictDoUpdate({
          target: imageVariant.cacheKey,
          set: {
            variantKind: 'poster',
            filePath: params.filePath,
            width: params.width,
            height: params.height,
            format: params.format,
            fileSize: params.fileSize,
            lastAccessedAt: now,
            transformerVersion: POSTER_TRANSFORMER_VERSION,
          },
        })
        .run();
    },
    updateMediaMetadata(id, params) {
      db.update(image)
        .set({ ...params, updatedAt: new Date().toISOString() })
        .where(eq(image.id, id))
        .run();
    },
  };
}

export interface MediaPreviewOptions {
  fs?: MediaPreviewFs;
  ffprobePath?: string;
  ffmpegPath?: string;
  timeoutMs?: number;
  concurrency?: number;
}

export function createMediaPreviewService(
  store: MediaPreviewStore,
  dataDir: string,
  sourceResolver: (id: number) => Promise<MediaSource>,
  runner: MediaToolRunner = defaultMediaToolRunner,
  options: MediaPreviewOptions = {},
) {
  const fs = options.fs ?? defaultFs;
  const ffprobePath = options.ffprobePath ?? 'ffprobe';
  const ffmpegPath = options.ffmpegPath ?? 'ffmpeg';
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const concurrency = options.concurrency ?? DEFAULT_PREVIEW_CONCURRENCY;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError('Preview concurrency must be a positive integer');
  }
  const posterRoot = join(dataDir, 'cache', 'video-posters');
  const generationFlight = new SingleFlight<PosterResult>();
  const generationSemaphore = new Semaphore(concurrency);

  function posterKey(id: number, width: number, size: number, mtimeMs: number): string {
    return createPosterCacheKey({
      mediaId: id,
      sourceSize: size,
      sourceMtime: mtimeMs,
      width,
      format: POSTER_FORMAT,
      qscale: POSTER_QSCALE,
      transformerVersion: POSTER_TRANSFORMER_VERSION,
    });
  }

  async function readCachedPoster(
    id: number,
    requestedWidth: number,
    cacheKey: string,
    outputPath: string,
    durationMs: number | null,
    mtimeMs: number,
  ): Promise<PosterResult | null> {
    const existing = store.findVariant(id, cacheKey);
    if (existing?.filePath !== outputPath || !(await fs.exists(outputPath))) return null;
    try {
      const buffer = await fs.readFile(outputPath);
      store.touchVariant(existing.id);
      return createResult({
        buffer,
        width: existing.width ?? requestedWidth,
        height: existing.height ?? 0,
        filePath: outputPath,
        cacheKey,
        durationMs,
        mtimeMs,
        cacheHit: true,
      });
    } catch {
      return null;
    }
  }

  return {
    async getPoster(id: number, requestedWidth = DEFAULT_POSTER_WIDTH): Promise<PosterResult> {
      if (
        !Number.isInteger(requestedWidth) ||
        requestedWidth < 16 ||
        requestedWidth > MAX_POSTER_WIDTH
      ) {
        throw new InvalidPosterOptionsError();
      }
      const media = store.findMedia(id);
      if (media?.status !== 'active' || media.mediaType !== 'video') {
        throw new MediaPreviewNotFoundError();
      }

      let sourceMtime = media.mtime;
      let cacheKey = posterKey(id, requestedWidth, media.size, sourceMtime);
      let outputPath = join(posterRoot, `${cacheKey}.jpg`);
      const storedPoster = await readCachedPoster(
        id,
        requestedWidth,
        cacheKey,
        outputPath,
        media.durationMs,
        sourceMtime,
      );
      if (storedPoster) return storedPoster;

      const resolvedSource = await sourceResolver(id);
      sourceMtime = Math.floor(resolvedSource.mtimeMs);
      const source = { ...resolvedSource, mtimeMs: sourceMtime };
      cacheKey = posterKey(id, requestedWidth, source.size, sourceMtime);
      outputPath = join(posterRoot, `${cacheKey}.jpg`);
      const livePoster = await readCachedPoster(
        id,
        requestedWidth,
        cacheKey,
        outputPath,
        media.durationMs,
        sourceMtime,
      );
      if (livePoster) return livePoster;

      return generationFlight.execute(cacheKey, () =>
        generationSemaphore.execute(() =>
          generatePoster(id, requestedWidth, source, cacheKey, outputPath),
        ),
      );
    },
  };

  async function generatePoster(
    id: number,
    requestedWidth: number,
    source: MediaSource,
    cacheKey: string,
    outputPath: string,
  ): Promise<PosterResult> {
    const temporaryPath = join(posterRoot, `${cacheKey}.tmp.jpg`);
    let outputCreated = false;
    try {
      await fs.mkdir(posterRoot, { recursive: true });
      await fs.unlink(temporaryPath).catch(() => undefined);
      const probeResult = await runner.run(
        ffprobePath,
        [
          '-v',
          'error',
          '-print_format',
          'json',
          '-show_streams',
          '-show_format',
          source.normalizedPath,
        ],
        timeoutMs,
      );
      const metadata = parseProbeMetadata(probeResult.stdout);
      const posterDimensions = scaleDimensions(metadata.width, metadata.height, requestedWidth);

      await runner.run(
        ffmpegPath,
        [
          '-y',
          '-ss',
          '1',
          '-i',
          source.normalizedPath,
          '-frames:v',
          '1',
          '-f',
          'image2',
          '-vcodec',
          'mjpeg',
          '-q:v',
          String(POSTER_QSCALE),
          '-vf',
          `scale='min(${String(requestedWidth)},iw)':-2`,
          temporaryPath,
        ],
        timeoutMs,
      );
      if (!(await fs.exists(temporaryPath))) throw new Error('Poster output was not created');
      await fs.rename(temporaryPath, outputPath);
      outputCreated = true;
      const buffer = await fs.readFile(outputPath);
      store.insertVariant({
        imageId: id,
        cacheKey,
        filePath: outputPath,
        width: posterDimensions.width,
        height: posterDimensions.height,
        format: POSTER_FORMAT,
        fileSize: buffer.length,
        variantKind: 'poster',
      });
      store.updateMediaMetadata(id, metadata);
      return createResult({
        buffer,
        ...posterDimensions,
        filePath: outputPath,
        cacheKey,
        durationMs: metadata.durationMs,
        mtimeMs: source.mtimeMs,
        cacheHit: false,
      });
    } catch (error) {
      if (outputCreated) await fs.unlink(outputPath).catch(() => undefined);
      if (error instanceof MediaPreviewError) throw error;
      throw new MediaPreviewError({ cause: error });
    } finally {
      await fs.unlink(temporaryPath).catch(() => undefined);
    }
  }
}

function parseProbeMetadata(stdout: string): ProbeMetadata {
  const parsed = JSON.parse(stdout) as {
    streams?: { codec_type?: unknown; width?: unknown; height?: unknown }[];
    format?: { duration?: unknown; format_name?: unknown };
  };
  const stream = parsed.streams?.find((candidate) => candidate.codec_type === 'video');
  const width = Number(stream?.width);
  const height = Number(stream?.height);
  const durationSeconds = Number(parsed.format?.duration);
  const format = parsed.format?.format_name;
  if (
    !Number.isInteger(width) ||
    width < 1 ||
    !Number.isInteger(height) ||
    height < 1 ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds < 0 ||
    typeof format !== 'string' ||
    format.length === 0
  ) {
    throw new Error('Invalid ffprobe output');
  }
  return { width, height, format, durationMs: Math.round(durationSeconds * 1000) };
}

function scaleDimensions(sourceWidth: number, sourceHeight: number, requestedWidth: number) {
  const width = Math.min(sourceWidth, requestedWidth);
  const scaledHeight = (sourceHeight * width) / sourceWidth;
  const height = Math.max(2, Math.round(scaledHeight / 2) * 2);
  return { width, height };
}

function createResult(params: {
  buffer: Buffer;
  width: number;
  height: number;
  filePath: string;
  cacheKey: string;
  durationMs: number | null;
  mtimeMs: number;
  cacheHit: boolean;
}): PosterResult {
  return {
    ...params,
    format: POSTER_FORMAT,
    contentType: 'image/jpeg',
    etag: `"${params.cacheKey}"`,
    lastModified: new Date(params.mtimeMs).toUTCString(),
  };
}
