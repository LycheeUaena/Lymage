import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { mkdir, rm, writeFile, readFile as fsReadFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AppConfig } from '@albumvault/config';
import { createConnection, eq, runMigrations } from '@albumvault/db';
import { album, image, imageVariant, library } from '@albumvault/db/schema';
import { buildServer } from './app.js';
import {
  createThumbnailService,
  createDbStore,
  createCacheKey,
  defaultFs,
  TRANSFORMER_VERSION,
  DEFAULT_THUMBNAIL_WIDTH,
  THUMBNAIL_QUALITY,
  ImageNotFoundError,
  SourceMissingError,
  CacheLowSpaceError,
  ImageProcessingError,
  type ThumbnailFs,
  type ThumbnailStore,
  type ImageRow,
  type VariantRow,
} from './thumbnail.js';
import sharp from 'sharp';

const testConfig: AppConfig = {
  port: 0,
  host: '127.0.0.1',
  dataDir: '.',
  logLevel: 'silent',
  scanConcurrencyPerDisk: 2,
};

// ── In-Memory Store for testing ─────────────────────────────────

class InMemoryStore implements ThumbnailStore {
  private readonly images = new Map<number, ImageRow>();
  private readonly variants = new Map<string, VariantRow>();
  private nextVariantId = 1;

  addImage(row: ImageRow): void {
    this.images.set(row.id, { ...row });
  }

  findImageById(id: number): ImageRow | undefined {
    return this.images.get(id);
  }

  updateImageDimensions(id: number, width: number, height: number, format: string): void {
    const row = this.images.get(id);
    if (row) {
      row.width = width;
      row.height = height;
      row.format = format;
      row.updatedAt = new Date().toISOString();
    }
  }

  updateImageSource(id: number, size: number, mtime: number): void {
    const row = this.images.get(id);
    if (row) {
      row.size = size;
      row.mtime = mtime;
      row.width = null;
      row.height = null;
      row.format = null;
      row.status = 'active';
      row.updatedAt = new Date().toISOString();
    }
  }

  markImageError(id: number): void {
    const row = this.images.get(id);
    if (row) {
      row.status = 'error';
      row.updatedAt = new Date().toISOString();
    }
  }

  findVariant(imageId: number, cacheKey: string): VariantRow | undefined {
    return this.variants.get(`${String(imageId)}:${cacheKey}`);
  }

  touchVariant(id: number): void {
    const entry = [...this.variants.values()].find((v) => v.id === id);
    if (entry) {
      entry.lastAccessedAt = new Date().toISOString();
    }
  }

  insertVariant(params: {
    imageId: number;
    cacheKey: string;
    filePath: string;
    width: number;
    height: number;
    format: string;
    fileSize: number;
  }): void {
    const id = this.nextVariantId++;
    const now = new Date().toISOString();
    this.variants.set(`${String(params.imageId)}:${params.cacheKey}`, {
      id,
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
    });
  }

  get variantCount(): number {
    return this.variants.size;
  }
}

// ── Fixtures ────────────────────────────────────────────────────

/** Generate a small test image buffer using sharp */
async function createTestImageBuffer(
  width = 100,
  height = 80,
  format: 'jpeg' | 'png' = 'jpeg',
): Promise<Buffer> {
  const channels = format === 'jpeg' ? 3 : 4;
  const pixels = Buffer.alloc(width * height * channels, 128);
  return sharp(pixels, { raw: { width, height, channels } }).toFormat(format).toBuffer();
}

/** Create an in-memory store with a single test image pointing to a real file. */
async function setupStoreWithImage(
  dir: string,
  imgWidth = 200,
  imgHeight = 150,
  format: 'jpeg' | 'png' = 'jpeg',
): Promise<{ store: InMemoryStore; imageId: number; imagePath: string }> {
  const imagePath = join(dir, `test-${String(Date.now())}.${format}`);
  const buffer = await createTestImageBuffer(imgWidth, imgHeight, format);
  await writeFile(imagePath, buffer);
  const stat = await import('node:fs/promises').then((m) => m.stat(imagePath));

  const store = new InMemoryStore();
  const imageId = 1;
  store.addImage({
    id: imageId,
    albumId: 1,
    filename: `test.${format}`,
    normalizedPath: imagePath,
    size: stat.size,
    mtime: Math.floor(stat.mtimeMs),
    width: null,
    height: null,
    format: null,
    status: 'active',
    sortKey: 'test',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  return { store, imageId, imagePath };
}

// ── Tests ───────────────────────────────────────────────────────

describe('cache key', () => {
  const baseInput = {
    imageId: 1,
    sourceSize: 10_000,
    sourceMtime: 1_234_567_890,
    variantKind: 'thumbnail' as const,
    maxEdge: 480,
    format: 'jpeg' as const,
    quality: THUMBNAIL_QUALITY,
    transformerVersion: TRANSFORMER_VERSION,
  };

  it('produces deterministic keys from the same inputs', () => {
    const a = createCacheKey(baseInput);
    const b = createCacheKey(baseInput);
    expect(a).toBe(b);
  });

  it('changes when any input differs', () => {
    const base = createCacheKey(baseInput);
    expect(createCacheKey({ ...baseInput, imageId: 2 })).not.toBe(base);
    expect(createCacheKey({ ...baseInput, sourceSize: 20_000 })).not.toBe(base);
    expect(createCacheKey({ ...baseInput, sourceMtime: 9_999_999_999 })).not.toBe(base);
    expect(createCacheKey({ ...baseInput, maxEdge: 200 })).not.toBe(base);
    expect(createCacheKey({ ...baseInput, format: 'webp' })).not.toBe(base);
    expect(createCacheKey({ ...baseInput, quality: 80 })).not.toBe(base);
    expect(createCacheKey({ ...baseInput, transformerVersion: 2 })).not.toBe(base);
  });
});

describe('ThumbnailService', () => {
  let cacheDir: string;
  let imageDir: string;

  beforeEach(() => {
    cacheDir = mkdtempSync(join(tmpdir(), 'albumvault-cache-'));
    imageDir = mkdtempSync(join(tmpdir(), 'albumvault-img-'));
  });

  afterEach(async () => {
    await Promise.all([
      rm(cacheDir, { recursive: true, force: true }),
      rm(imageDir, { recursive: true, force: true }),
    ]);
  });

  it('generates a thumbnail for an existing image', async () => {
    const { store, imageId } = await setupStoreWithImage(imageDir);
    const service = createThumbnailService(store, cacheDir);
    const result = await service.getThumbnail(imageId);

    expect(result).toBeDefined();
    expect(result.contentType).toBe('image/jpeg');
    expect(result.width).toBeGreaterThan(0);
    expect(result.height).toBeGreaterThan(0);
    expect(result.buffer.length).toBeGreaterThan(100);
    expect(result.cacheHit).toBe(false);
    expect(result.etag).toMatch(/^"/);
    expect(result.lastModified).toBeTruthy();
  });

  it('returns cached thumbnail on second request', async () => {
    const { store, imageId } = await setupStoreWithImage(imageDir);
    const service = createThumbnailService(store, cacheDir);

    await service.getThumbnail(imageId);
    const cached = await service.getThumbnail(imageId);

    expect(cached.cacheHit).toBe(true);
    expect(cached.buffer.length).toBeGreaterThan(0);
  });

  it('serves a cached thumbnail without resolving an offline source', async () => {
    const { store, imageId } = await setupStoreWithImage(imageDir);
    const warmed = await createThumbnailService(store, cacheDir).getThumbnail(imageId, {
      width: 320,
    });
    const resolver = vi.fn(() => Promise.reject(new Error('CloudDrive offline')));
    const offlineService = createThumbnailService(store, cacheDir, defaultFs, undefined, resolver);

    const cached = await offlineService.getThumbnail(imageId, { width: 320 });

    expect(cached).toMatchObject({ cacheHit: true, etag: warmed.etag });
    expect(cached.buffer).toEqual(warmed.buffer);
    expect(resolver).not.toHaveBeenCalled();
  });

  it('respects custom width and format options', async () => {
    const { store, imageId } = await setupStoreWithImage(imageDir);
    const service = createThumbnailService(store, cacheDir);

    const result = await service.getThumbnail(imageId, { width: 100, format: 'webp' });
    expect(result.contentType).toBe('image/webp');
    expect(result.width).toBeLessThanOrEqual(100);
    expect(result.cacheHit).toBe(false);
  });

  it('constrains portrait thumbnails by their longest edge and outputs sRGB', async () => {
    const { store, imageId } = await setupStoreWithImage(imageDir, 200, 600);
    const result = await createThumbnailService(store, cacheDir).getThumbnail(imageId);
    const metadata = await sharp(result.buffer).metadata();

    expect(Math.max(result.width, result.height)).toBe(DEFAULT_THUMBNAIL_WIDTH);
    expect(metadata.space).toBe('srgb');
  });

  it('does not enlarge images smaller than the thumbnail edge', async () => {
    const { store, imageId } = await setupStoreWithImage(imageDir, 100, 80);
    const result = await createThumbnailService(store, cacheDir).getThumbnail(imageId);

    expect(result.width).toBe(100);
    expect(result.height).toBe(80);
  });

  it('applies EXIF orientation to stored dimensions and thumbnail pixels', async () => {
    const imagePath = join(imageDir, 'oriented.jpg');
    const source = await createTestImageBuffer(80, 40);
    await writeFile(imagePath, await sharp(source).withMetadata({ orientation: 6 }).toBuffer());
    const sourceStat = await defaultFs.lstat(imagePath);
    const store = new InMemoryStore();
    store.addImage({
      id: 1,
      albumId: 1,
      filename: 'oriented.jpg',
      normalizedPath: imagePath,
      size: sourceStat.size,
      mtime: Math.floor(sourceStat.mtimeMs),
      width: null,
      height: null,
      format: null,
      status: 'active',
      sortKey: 'oriented',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const result = await createThumbnailService(store, cacheDir).getThumbnail(1);
    const stored = store.findImageById(1);
    expect(stored).toMatchObject({ width: 40, height: 80, format: 'jpeg' });
    expect(result).toMatchObject({ width: 40, height: 80 });
  });

  it('throws ImageNotFoundError for non-existent image', async () => {
    const store = new InMemoryStore();
    const service = createThumbnailService(store, cacheDir);
    await expect(service.getThumbnail(999)).rejects.toThrow(ImageNotFoundError);
  });

  it('throws SourceMissingError when source file is deleted', async () => {
    const { store, imageId, imagePath } = await setupStoreWithImage(imageDir);
    const service = createThumbnailService(store, cacheDir);

    await rm(imagePath);
    await expect(service.getThumbnail(imageId)).rejects.toThrow(SourceMissingError);
  });

  it('extracts image dimensions lazily during thumbnail generation', async () => {
    const { store, imageId } = await setupStoreWithImage(imageDir);

    // Verify dimensions are null initially
    const before = store.findImageById(imageId);
    if (!before) throw new Error('Expected image fixture');
    expect(before.width).toBeNull();
    expect(before.height).toBeNull();
    expect(before.format).toBeNull();

    // Generate thumbnail (should extract dimensions)
    const service = createThumbnailService(store, cacheDir);
    await service.getThumbnail(imageId);

    // Verify dimensions were stored
    const after = store.findImageById(imageId);
    if (!after) throw new Error('Expected image fixture');
    expect(after.width).toBeGreaterThan(0);
    expect(after.height).toBeGreaterThan(0);
    expect(after.format).toBeTruthy();
  });

  it('cleans up stale temp files on startup', async () => {
    const cacheTempDir = join(cacheDir, 'cache', 'tmp');
    await mkdir(cacheTempDir, { recursive: true });

    // Create a stale .tmp file
    await writeFile(join(cacheTempDir, 'stale.tmp'), 'stale');

    const store = new InMemoryStore();
    const service = createThumbnailService(store, cacheDir);
    const cleaned = await service.cleanupStaleTempFiles();

    expect(cleaned).toBe(1);
  });

  it('stores variant record after generation', async () => {
    const { store, imageId } = await setupStoreWithImage(imageDir);
    const service = createThumbnailService(store, cacheDir);

    await service.getThumbnail(imageId);

    expect(store.variantCount).toBe(1);
  });

  it('invalidates the old key when a scan updates the source size or mtime', async () => {
    const { store, imageId, imagePath } = await setupStoreWithImage(imageDir, 200, 150);
    const service = createThumbnailService(store, cacheDir);
    const first = await service.getThumbnail(imageId);

    await writeFile(imagePath, await createTestImageBuffer(300, 100));
    const changed = await defaultFs.lstat(imagePath);
    store.updateImageSource(imageId, changed.size, Math.floor(changed.mtimeMs));
    const second = await service.getThumbnail(imageId);

    expect(second.cacheHit).toBe(false);
    expect(second.etag).not.toBe(first.etag);
    expect(second).toMatchObject({ width: 300, height: 100 });
    expect(store.variantCount).toBe(2);
  });

  it('marks corrupt images as error and returns a controlled processing failure', async () => {
    const imagePath = join(imageDir, 'corrupt.jpg');
    await writeFile(imagePath, 'not an image');
    const sourceStat = await defaultFs.lstat(imagePath);
    const store = new InMemoryStore();
    store.addImage({
      id: 1,
      albumId: 1,
      filename: 'corrupt.jpg',
      normalizedPath: imagePath,
      size: sourceStat.size,
      mtime: Math.floor(sourceStat.mtimeMs),
      width: null,
      height: null,
      format: null,
      status: 'active',
      sortKey: 'corrupt',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await expect(createThumbnailService(store, cacheDir).getThumbnail(1)).rejects.toThrow(
      ImageProcessingError,
    );
    expect(store.findImageById(1)?.status).toBe('error');
  });

  it('rejects generation below the free-space threshold but still serves cache hits', async () => {
    const { store, imageId } = await setupStoreWithImage(imageDir);
    const warmService = createThumbnailService(store, cacheDir);
    await warmService.getThumbnail(imageId);

    const lowSpaceFs: ThumbnailFs = {
      ...defaultFs,
      statfs: () => Promise.resolve({ bsize: 1, bavail: 99 }),
    };
    const lowSpaceService = createThumbnailService(store, cacheDir, lowSpaceFs, 100);
    expect((await lowSpaceService.getThumbnail(imageId)).cacheHit).toBe(true);

    const { store: uncachedStore, imageId: uncachedId } = await setupStoreWithImage(
      imageDir,
      301,
      201,
    );
    await expect(
      createThumbnailService(uncachedStore, cacheDir, lowSpaceFs, 100).getThumbnail(uncachedId),
    ).rejects.toThrow(CacheLowSpaceError);
  });
});

describe('thumbnail database integration', () => {
  it('persists metadata and a new variant for each live source signature', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-thumbnail-db-'));
    const sourceDir = mkdtempSync(join(tmpdir(), 'albumvault-thumbnail-source-'));
    const sourcePath = join(sourceDir, 'image.jpg');
    const connection = createConnection(dataDir);

    try {
      runMigrations(connection.db, resolve('drizzle/migrations'));
      await writeFile(sourcePath, await createTestImageBuffer(320, 200));
      const sourceStat = await defaultFs.lstat(sourcePath);
      const now = new Date().toISOString();
      const configuredLibrary = connection.db
        .insert(library)
        .values({ name: 'Photos', path: sourceDir, createdAt: now, updatedAt: now })
        .returning()
        .get();
      const configuredAlbum = connection.db
        .insert(album)
        .values({
          libraryId: configuredLibrary.id,
          name: 'Album',
          normalizedPath: sourceDir,
          sortKey: 'album',
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();
      const configuredImage = connection.db
        .insert(image)
        .values({
          albumId: configuredAlbum.id,
          filename: 'image.jpg',
          normalizedPath: sourcePath,
          size: sourceStat.size,
          mtime: Math.floor(sourceStat.mtimeMs),
          sortKey: 'image.jpg',
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();

      const service = createThumbnailService(createDbStore(connection.db), dataDir);
      const first = await service.getThumbnail(configuredImage.id);
      const storedImage = connection.db
        .select()
        .from(image)
        .where(eq(image.id, configuredImage.id))
        .get();
      const firstVariant = connection.db.select().from(imageVariant).get();
      expect(storedImage).toMatchObject({ width: 320, height: 200, format: 'jpeg' });
      expect(firstVariant?.filePath).toContain(join('cache', 'thumbnails'));
      expect(await defaultFs.exists(firstVariant?.filePath ?? '')).toBe(true);

      await writeFile(sourcePath, await createTestImageBuffer(200, 300));
      const changed = await defaultFs.lstat(sourcePath);
      connection.db
        .update(image)
        .set({
          size: changed.size,
          mtime: Math.floor(changed.mtimeMs),
          width: null,
          height: null,
          format: null,
        })
        .where(eq(image.id, configuredImage.id))
        .run();
      const second = await service.getThumbnail(configuredImage.id);
      expect(second.etag).not.toBe(first.etag);
      expect(connection.db.select().from(imageVariant).all()).toHaveLength(2);
      expect(
        connection.db.select().from(image).where(eq(image.id, configuredImage.id)).get(),
      ).toMatchObject({ width: 200, height: 300, format: 'jpeg' });
    } finally {
      connection.close();
      await Promise.all([
        rm(dataDir, { recursive: true, force: true }),
        rm(sourceDir, { recursive: true, force: true }),
      ]);
    }
  });
});

describe('single-flight behavior', () => {
  let cacheDir: string;
  let imageDir: string;

  beforeEach(() => {
    cacheDir = mkdtempSync(join(tmpdir(), 'albumvault-sf-cache-'));
    imageDir = mkdtempSync(join(tmpdir(), 'albumvault-sf-img-'));
  });

  afterEach(async () => {
    await Promise.all([
      rm(cacheDir, { recursive: true, force: true }),
      rm(imageDir, { recursive: true, force: true }),
    ]);
  });

  it('only generates once for concurrent requests for the same key', async () => {
    const { store, imageId } = await setupStoreWithImage(imageDir, 300, 200);
    let cacheWriteCount = 0;
    const countingFs: ThumbnailFs = {
      ...defaultFs,
      writeFile: async (path, data) => {
        cacheWriteCount += 1;
        await writeFile(path, data);
      },
    };
    const service = createThumbnailService(store, cacheDir, countingFs);

    // Launch 5 concurrent requests for the same thumbnail
    const results = await Promise.all(
      Array.from({ length: 5 }, () => service.getThumbnail(imageId)),
    );

    // All should succeed
    expect(results.length).toBe(5);
    results.forEach((r) => {
      expect(r.buffer.length).toBeGreaterThan(0);
    });

    // All 5 concurrent requests were cache misses (they all checked the DB
    // before the first one finished generating). Single-flight prevents
    // duplicate sharp work, not the front-end cache check.
    results.forEach((r) => {
      expect(r.cacheHit).toBe(false);
    });

    // A subsequent serial request should be a cache hit
    const cached = await service.getThumbnail(imageId);
    expect(cached.cacheHit).toBe(true);

    // Verify only one variant record was stored
    expect(store.variantCount).toBe(1);
    expect(cacheWriteCount).toBe(1);
  });
});

describe('ThumbnailFs mock', () => {
  it('uses custom FS implementation', async () => {
    const imageDir = mkdtempSync(join(tmpdir(), 'albumvault-fs-img-'));
    const cacheDir = mkdtempSync(join(tmpdir(), 'albumvault-fs-cache-'));
    const { store, imageId } = await setupStoreWithImage(imageDir);

    const mockFs: ThumbnailFs = {
      readFile: async (path) => fsReadFile(path),
      writeFile: async (path, data) => writeFile(path, data),
      rename: async (oldPath, newPath) => {
        const content = await fsReadFile(oldPath);
        await writeFile(newPath, content);
        await rm(oldPath);
      },
      unlink: async (path) => rm(path),
      mkdir: async (path, opts) => mkdir(path, opts),
      readdir: async (path) => {
        const { readdir } = await import('node:fs/promises');
        return readdir(path);
      },
      statfs: () => Promise.resolve({ bsize: 4096, bavail: 100_000_000 }),
      lstat: async (path) => {
        const { lstat } = await import('node:fs/promises');
        const s = await lstat(path);
        return { size: s.size, mtimeMs: s.mtimeMs };
      },
      exists: async (path) => {
        try {
          await fsReadFile(path);
          return true;
        } catch {
          return false;
        }
      },
    };

    const service = createThumbnailService(store, cacheDir, mockFs);
    const result = await service.getThumbnail(imageId);

    expect(result.cacheHit).toBe(false);
    expect(result.buffer.length).toBeGreaterThan(100);

    await rm(imageDir, { recursive: true, force: true });
    await rm(cacheDir, { recursive: true, force: true });
  });
});

// ── API Integration Tests ───────────────────────────────────────

describe('Thumbnail API', () => {
  let cacheDir: string;
  let imageDir: string;

  /** Build a fresh Fastify instance with a thumbnail route backed by a mock store. */
  async function buildTestApp(
    imagePath: string,
    imageStat: { size: number; mtimeMs: number },
    serviceFs: ThumbnailFs = defaultFs,
    lowSpaceThresholdBytes?: number,
  ) {
    const { registerThumbnailRoutes } = await import('./routes/thumbnail.js');
    const server = buildServer(testConfig);
    const store = new InMemoryStore();
    const imageId = 1;

    store.addImage({
      id: imageId,
      albumId: 1,
      filename: 'test.jpg',
      normalizedPath: imagePath,
      size: imageStat.size,
      mtime: Math.floor(imageStat.mtimeMs),
      width: null,
      height: null,
      format: null,
      status: 'active',
      sortKey: 'test',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const service = createThumbnailService(store, cacheDir, serviceFs, lowSpaceThresholdBytes);
    // Register under /api/v1 prefix to match server routing
    server.register(
      (instance, _opts, done) => {
        registerThumbnailRoutes(instance, service);
        done();
      },
      { prefix: '/api/v1' },
    );

    return { server, store, imageId };
  }

  beforeEach(() => {
    cacheDir = mkdtempSync(join(tmpdir(), 'albumvault-api-cache-'));
    imageDir = mkdtempSync(join(tmpdir(), 'albumvault-api-img-'));
  });

  afterEach(async () => {
    await Promise.all([
      rm(cacheDir, { recursive: true, force: true }),
      rm(imageDir, { recursive: true, force: true }),
    ]);
  });

  it('returns 200 with thumbnail content', async () => {
    const imgPath = join(imageDir, 'test.jpg');
    const buffer = await createTestImageBuffer(400, 300, 'jpeg');
    await writeFile(imgPath, buffer);
    const stat = await import('node:fs/promises').then((m) => m.stat(imgPath));

    const { server, imageId } = await buildTestApp(imgPath, stat);
    const response = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${String(imageId)}/thumbnail`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('image/jpeg');
    expect(response.headers.etag).toBeTruthy();
    expect(response.headers['last-modified']).toBeTruthy();
    expect(Date.parse(String(response.headers['last-modified']))).toBe(
      Math.floor(stat.mtimeMs / 1000) * 1000,
    );
    expect(response.headers['cache-control']).toBe('public, max-age=0, must-revalidate');
    expect(response.rawPayload.length).toBeGreaterThan(100);
  });

  it('returns 304 when ETag matches', async () => {
    const imgPath = join(imageDir, 'etag.jpg');
    const buffer = await createTestImageBuffer(400, 300, 'jpeg');
    await writeFile(imgPath, buffer);
    const stat = await import('node:fs/promises').then((m) => m.stat(imgPath));

    const { server, imageId } = await buildTestApp(imgPath, stat);

    const first = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${String(imageId)}/thumbnail`,
    });

    const etag = first.headers.etag;
    expect(etag).toBeTruthy();

    const second = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${String(imageId)}/thumbnail`,
      headers: { 'if-none-match': String(etag) },
    });

    expect(second.statusCode).toBe(304);

    const weakList = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${String(imageId)}/thumbnail`,
      headers: { 'if-none-match': `"different", W/${String(etag)}` },
    });
    expect(weakList.statusCode).toBe(304);
  });

  it('returns 304 when If-Modified-Since matches Last-Modified', async () => {
    const imgPath = join(imageDir, 'ims.jpg');
    const buffer = await createTestImageBuffer(400, 300, 'jpeg');
    await writeFile(imgPath, buffer);
    const stat = await import('node:fs/promises').then((m) => m.stat(imgPath));

    const { server, imageId } = await buildTestApp(imgPath, stat);

    // First request to get the Last-Modified header
    const first = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${String(imageId)}/thumbnail`,
    });
    expect(first.statusCode).toBe(200);

    const lastModified = first.headers['last-modified'];
    expect(lastModified).toBeTruthy();

    // Second request with matching If-Modified-Since
    const second = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${String(imageId)}/thumbnail`,
      headers: { 'if-modified-since': String(lastModified) },
    });

    expect(second.statusCode).toBe(304);

    const etagTakesPrecedence = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${String(imageId)}/thumbnail`,
      headers: {
        'if-none-match': '"different"',
        'if-modified-since': String(lastModified),
      },
    });
    expect(etagTakesPrecedence.statusCode).toBe(200);
  });

  it('returns 404 for non-existent image', async () => {
    const { registerThumbnailRoutes } = await import('./routes/thumbnail.js');
    const server = buildServer(testConfig);
    const store = new InMemoryStore();
    const service = createThumbnailService(store, cacheDir);
    server.register(
      (instance, _opts, done) => {
        registerThumbnailRoutes(instance, service);
        done();
      },
      { prefix: '/api/v1' },
    );

    const response = await server.inject({
      method: 'GET',
      url: '/api/v1/images/999/thumbnail',
    });

    expect(response.statusCode).toBe(404);
    const body = response.json<{ code: string }>();
    expect(body.code).toBe('NOT_FOUND');
  });

  it('supports webp format via query parameter', async () => {
    const imgPath = join(imageDir, 'webp-test.jpg');
    const buffer = await createTestImageBuffer(400, 300, 'jpeg');
    await writeFile(imgPath, buffer);
    const stat = await import('node:fs/promises').then((m) => m.stat(imgPath));

    const { server, imageId } = await buildTestApp(imgPath, stat);
    const response = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${String(imageId)}/thumbnail?format=webp`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('image/webp');
  });

  it('supports custom width via query parameter', async () => {
    const imgPath = join(imageDir, 'width-test.jpg');
    const buffer = await createTestImageBuffer(400, 300, 'jpeg');
    await writeFile(imgPath, buffer);
    const stat = await import('node:fs/promises').then((m) => m.stat(imgPath));

    const { server, imageId } = await buildTestApp(imgPath, stat);
    const response = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${String(imageId)}/thumbnail?width=100`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.rawPayload.length).toBeGreaterThan(0);
  });

  it('returns 404 when source file is missing', async () => {
    const imgPath = join(imageDir, 'missing-test.jpg');
    const buffer = await createTestImageBuffer(400, 300, 'jpeg');
    await writeFile(imgPath, buffer);
    const stat = await import('node:fs/promises').then((m) => m.stat(imgPath));

    const { server, imageId } = await buildTestApp(imgPath, stat);

    await rm(imageDir, { recursive: true, force: true });

    const response = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${String(imageId)}/thumbnail`,
    });

    expect(response.statusCode).toBe(404);
  });

  it('returns CACHE_LOW_SPACE when a cache miss cannot be generated safely', async () => {
    const imgPath = join(imageDir, 'low-space.jpg');
    await writeFile(imgPath, await createTestImageBuffer(400, 300));
    const sourceStat = await defaultFs.lstat(imgPath);
    const lowSpaceFs: ThumbnailFs = {
      ...defaultFs,
      statfs: () => Promise.resolve({ bsize: 1, bavail: 99 }),
    };
    const { server, imageId } = await buildTestApp(imgPath, sourceStat, lowSpaceFs, 100);

    const response = await server.inject({
      method: 'GET',
      url: `/api/v1/images/${String(imageId)}/thumbnail`,
    });
    expect(response.statusCode).toBe(503);
    expect(response.json<{ code: string }>().code).toBe('CACHE_LOW_SPACE');
  });
});
