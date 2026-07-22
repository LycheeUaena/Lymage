import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AppConfig } from '@albumvault/config';
import { createConnection, eq, runMigrations } from '@albumvault/db';
import { album, image, imageVariant, library, libraryRoot } from '@albumvault/db/schema';
import {
  MediaPreviewError,
  POSTER_FORMAT,
  POSTER_QSCALE,
  POSTER_TRANSFORMER_VERSION,
  createMediaPreviewService,
  createMediaPreviewStore,
  createPosterCacheKey,
  type MediaPreviewFs,
  type MediaPreviewStore,
  type MediaToolRunner,
} from './media-preview.js';
import { createGalleryService, type GalleryService } from './gallery.js';
import { registerMediaRoutes } from './routes/media.js';
import type { ThumbnailResult, ThumbnailService } from './thumbnail.js';
import { buildServer } from './app.js';

class MemoryFs implements MediaPreviewFs {
  readonly files = new Map<string, Buffer>();
  readonly unlinked: string[] = [];
  renameError: Error | undefined;

  mkdir(): Promise<string> {
    return Promise.resolve('');
  }

  writeFile(path: string, data: Buffer): Promise<void> {
    this.files.set(path, data);
    return Promise.resolve();
  }

  rename(from: string, to: string): Promise<void> {
    if (this.renameError) return Promise.reject(this.renameError);
    const data = this.files.get(from);
    if (!data) return Promise.reject(new Error('missing temporary file'));
    this.files.set(to, data);
    this.files.delete(from);
    return Promise.resolve();
  }

  unlink(path: string): Promise<void> {
    this.unlinked.push(path);
    this.files.delete(path);
    return Promise.resolve();
  }

  readFile(path: string): Promise<Buffer> {
    const data = this.files.get(path);
    if (!data) return Promise.reject(new Error('missing file'));
    return Promise.resolve(data);
  }

  exists(path: string): Promise<boolean> {
    return Promise.resolve(this.files.has(path));
  }
}

function mediaRow(id = 1) {
  return {
    id,
    mediaType: 'video',
    status: 'active',
    size: 10,
    mtime: 20,
    width: null,
    height: null,
    format: null,
    durationMs: null,
  };
}

function createMemoryStore() {
  const media = new Map([[1, mediaRow()]]);
  const variants = new Map<
    string,
    {
      id: number;
      filePath: string;
      width: number | null;
      height: number | null;
      format: string;
      cacheKey: string;
    }
  >();
  let updatedMetadata:
    { width: number; height: number; format: string; durationMs: number } | undefined;
  let nextVariantId = 1;
  const store: MediaPreviewStore = {
    findMedia: (id) => media.get(id),
    findVariant: (id, key) => variants.get(`${String(id)}:${key}`),
    insertVariant: (params) => {
      variants.set(`${String(params.imageId)}:${params.cacheKey}`, {
        id: nextVariantId++,
        filePath: params.filePath,
        width: params.width,
        height: params.height,
        format: params.format,
        cacheKey: params.cacheKey,
      });
    },
    touchVariant: () => undefined,
    updateMediaMetadata: (id, metadata) => {
      updatedMetadata = metadata;
      const current = media.get(id);
      if (current) Object.assign(current, metadata);
    },
  };
  return {
    store,
    media,
    variants,
    get updatedMetadata() {
      return updatedMetadata;
    },
  };
}

function validProbe(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    streams: [{ codec_type: 'video', width: 1920, height: 1080 }],
    format: { duration: '12.345', format_name: 'mov,mp4,m4a,3gp,3g2,mj2' },
    ...overrides,
  });
}

function createRunner(fs: MemoryFs, probeOutput = validProbe()) {
  const calls: { executable: string; args: string[]; timeoutMs: number }[] = [];
  const runner: MediaToolRunner = {
    run(executable, args, timeoutMs) {
      calls.push({ executable, args, timeoutMs });
      if (executable === 'probe') return Promise.resolve({ stdout: probeOutput });
      const outputPath = args.at(-1);
      if (!outputPath) return Promise.reject(new Error('Missing output path'));
      fs.files.set(outputPath, Buffer.from('jpeg-poster'));
      return Promise.resolve({ stdout: '' });
    },
  };
  return { runner, calls };
}

function createService(
  store: MediaPreviewStore,
  fs: MemoryFs,
  runner: MediaToolRunner,
  source = { normalizedPath: 'C:/private/video.mp4', size: 10, mtimeMs: 20 },
  concurrency = 2,
) {
  return createMediaPreviewService(store, 'C:/data', () => Promise.resolve(source), runner, {
    fs,
    ffprobePath: 'probe',
    ffmpegPath: 'ffmpeg',
    timeoutMs: 1234,
    concurrency,
  });
}

describe('video poster cache key', () => {
  it('changes for every source and transform input', () => {
    const base = {
      mediaId: 1,
      sourceSize: 10,
      sourceMtime: 20,
      width: 480,
      format: POSTER_FORMAT,
      qscale: POSTER_QSCALE,
      transformerVersion: POSTER_TRANSFORMER_VERSION,
    };
    const original = createPosterCacheKey(base);

    for (const changed of [
      { mediaId: 2 },
      { sourceSize: 11 },
      { sourceMtime: 21 },
      { width: 320 },
      { format: 'jpeg-v2' },
      { qscale: POSTER_QSCALE + 1 },
      { transformerVersion: POSTER_TRANSFORMER_VERSION + 1 },
    ]) {
      expect(createPosterCacheKey({ ...base, ...changed })).not.toBe(original);
    }
  });
});

describe('MediaPreviewService', () => {
  it('probes source metadata and generates an explicit JPEG atomically', async () => {
    const fs = new MemoryFs();
    const memory = createMemoryStore();
    const { runner, calls } = createRunner(fs);
    const service = createService(memory.store, fs, runner);

    const result = await service.getPoster(1, 480);

    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({
      executable: 'probe',
      args: [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_streams',
        '-show_format',
        'C:/private/video.mp4',
      ],
      timeoutMs: 1234,
    });
    const ffmpegCall = calls.at(1);
    expect(ffmpegCall).toBeDefined();
    if (!ffmpegCall) throw new Error('Expected ffmpeg call');
    expect(ffmpegCall.args).toEqual(
      expect.arrayContaining([
        '-frames:v',
        '1',
        '-f',
        'image2',
        '-vcodec',
        'mjpeg',
        '-q:v',
        String(POSTER_QSCALE),
      ]),
    );
    expect(ffmpegCall.args.at(-1)).toMatch(/\.tmp\.jpg$/);
    expect(result.filePath).toMatch(/\.jpg$/);
    expect(result.filePath).not.toMatch(/\.tmp\.jpg$/);
    expect(memory.updatedMetadata).toEqual({
      width: 1920,
      height: 1080,
      format: 'mov,mp4,m4a,3gp,3g2,mj2',
      durationMs: 12_345,
    });
    expect(result).toMatchObject({
      width: 480,
      height: 270,
      format: 'jpeg',
      durationMs: 12_345,
      cacheHit: false,
      contentType: 'image/jpeg',
      lastModified: new Date(20).toUTCString(),
    });
  });

  it('returns stored duration and poster metadata on a complete cache hit', async () => {
    const fs = new MemoryFs();
    const memory = createMemoryStore();
    const source = { normalizedPath: 'C:/video.mp4', size: 10, mtimeMs: 20 };
    const cacheKey = createPosterCacheKey({
      mediaId: 1,
      sourceSize: source.size,
      sourceMtime: source.mtimeMs,
      width: 320,
      format: POSTER_FORMAT,
      qscale: POSTER_QSCALE,
      transformerVersion: POSTER_TRANSFORMER_VERSION,
    });
    const filePath = join('C:/data', 'cache', 'video-posters', `${cacheKey}.jpg`);
    fs.files.set(filePath, Buffer.from('cached'));
    const storedMedia = memory.media.get(1);
    if (!storedMedia) throw new Error('Expected media fixture');
    Object.assign(storedMedia, {
      width: 1920,
      height: 1080,
      format: 'mp4',
      durationMs: 2500,
    });
    memory.variants.set(`1:${cacheKey}`, {
      id: 3,
      filePath,
      width: 320,
      height: 180,
      format: 'jpeg',
      cacheKey,
    });
    const runner: MediaToolRunner = {
      run: () => Promise.reject(new Error('tools must not run on a cache hit')),
    };

    await expect(
      createService(memory.store, fs, runner, source).getPoster(1, 320),
    ).resolves.toMatchObject({
      buffer: Buffer.from('cached'),
      width: 320,
      height: 180,
      format: 'jpeg',
      durationMs: 2500,
      cacheHit: true,
    });
  });

  it('serves a cached poster without resolving an offline source', async () => {
    const fs = new MemoryFs();
    const memory = createMemoryStore();
    const cacheKey = createPosterCacheKey({
      mediaId: 1,
      sourceSize: 10,
      sourceMtime: 20,
      width: 320,
      format: POSTER_FORMAT,
      qscale: POSTER_QSCALE,
      transformerVersion: POSTER_TRANSFORMER_VERSION,
    });
    const filePath = join('C:/data', 'cache', 'video-posters', `${cacheKey}.jpg`);
    fs.files.set(filePath, Buffer.from('offline-cached'));
    memory.variants.set(`1:${cacheKey}`, {
      id: 4,
      filePath,
      width: 320,
      height: 180,
      format: 'jpeg',
      cacheKey,
    });
    const resolver = vi.fn(() => Promise.reject(new Error('CloudDrive offline')));
    const runner = { run: vi.fn(() => Promise.reject(new Error('tools must not run'))) };
    const service = createMediaPreviewService(memory.store, 'C:/data', resolver, runner, { fs });

    await expect(service.getPoster(1, 320)).resolves.toMatchObject({
      buffer: Buffer.from('offline-cached'),
      cacheHit: true,
    });
    expect(resolver).not.toHaveBeenCalled();
    expect(runner.run).not.toHaveBeenCalled();
  });

  it.each([
    ['database variant is missing', false, true],
    ['poster file is missing', true, false],
  ])('regenerates when the %s', async (_name, hasVariant, hasFile) => {
    const fs = new MemoryFs();
    const memory = createMemoryStore();
    const source = { normalizedPath: 'C:/video.mp4', size: 10, mtimeMs: 20 };
    const cacheKey = createPosterCacheKey({
      mediaId: 1,
      sourceSize: source.size,
      sourceMtime: source.mtimeMs,
      width: 320,
      format: POSTER_FORMAT,
      qscale: POSTER_QSCALE,
      transformerVersion: POSTER_TRANSFORMER_VERSION,
    });
    const filePath = join('C:/data', 'cache', 'video-posters', `${cacheKey}.jpg`);
    if (hasFile) fs.files.set(filePath, Buffer.from('orphan'));
    if (hasVariant) {
      memory.variants.set(`1:${cacheKey}`, {
        id: 1,
        filePath,
        width: 320,
        height: 180,
        format: 'jpeg',
        cacheKey,
      });
    }
    const { runner, calls } = createRunner(fs);

    const result = await createService(memory.store, fs, runner, source).getPoster(1, 320);

    expect(result.cacheHit).toBe(false);
    expect(calls).toHaveLength(2);
    expect(fs.files.get(filePath)).toEqual(Buffer.from('jpeg-poster'));
    expect(memory.variants.has(`1:${cacheKey}`)).toBe(true);
  });

  it('invalidates the poster when source size or mtime changes', async () => {
    const fs = new MemoryFs();
    const memory = createMemoryStore();
    const { runner, calls } = createRunner(fs);
    let source = { normalizedPath: 'C:/video.mp4', size: 10, mtimeMs: 20 };
    const service = createMediaPreviewService(
      memory.store,
      'C:/data',
      () => Promise.resolve(source),
      runner,
      {
        fs,
        ffprobePath: 'probe',
        ffmpegPath: 'ffmpeg',
      },
    );

    const first = await service.getPoster(1, 320);
    source = { ...source, size: 11, mtimeMs: 21 };
    Object.assign(memory.media.get(1)!, { size: 11, mtime: 21 });
    const second = await service.getPoster(1, 320);

    expect(second.cacheKey).not.toBe(first.cacheKey);
    expect(calls).toHaveLength(4);
  });

  it('single-flights the same cache key', async () => {
    const fs = new MemoryFs();
    const memory = createMemoryStore();
    let releaseProbe!: () => void;
    const probeGate = new Promise<void>((resolveGate) => {
      releaseProbe = resolveGate;
    });
    let calls = 0;
    const runner: MediaToolRunner = {
      async run(executable, args) {
        calls += 1;
        if (executable === 'probe') {
          await probeGate;
          return { stdout: validProbe() };
        }
        const outputPath = args.at(-1);
        if (!outputPath) throw new Error('Missing output path');
        fs.files.set(outputPath, Buffer.from('poster'));
        return { stdout: '' };
      },
    };
    const service = createService(memory.store, fs, runner);
    const first = service.getPoster(1, 320);
    const second = service.getPoster(1, 320);
    await Promise.resolve();
    releaseProbe();

    const [a, b] = await Promise.all([first, second]);
    expect(a.cacheKey).toBe(b.cacheKey);
    expect(calls).toBe(2);
  });

  it('limits different-key generations to the configured concurrency', async () => {
    const fs = new MemoryFs();
    const memory = createMemoryStore();
    memory.media.set(2, mediaRow(2));
    memory.media.set(3, mediaRow(3));
    let active = 0;
    let maxActive = 0;
    const runner: MediaToolRunner = {
      async run(executable, args) {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
        active -= 1;
        if (executable === 'probe') return { stdout: validProbe() };
        const outputPath = args.at(-1);
        if (!outputPath) throw new Error('Missing output path');
        fs.files.set(outputPath, Buffer.from('poster'));
        return { stdout: '' };
      },
    };
    const service = createMediaPreviewService(
      memory.store,
      'C:/data',
      (id) => Promise.resolve({ normalizedPath: `C:/${String(id)}.mp4`, size: id, mtimeMs: id }),
      runner,
      { fs, ffprobePath: 'probe', ffmpegPath: 'ffmpeg', concurrency: 2 },
    );

    await Promise.all([service.getPoster(1), service.getPoster(2), service.getPoster(3)]);

    expect(maxActive).toBe(2);
  });

  it.each([
    [
      'missing binary',
      Object.assign(new Error('spawn C:/private/ffprobe ENOENT'), { code: 'ENOENT' }),
    ],
    ['timeout', Object.assign(new Error('C:/private/video.mp4 timed out'), { code: 'ETIMEDOUT' })],
  ])('normalizes %s errors without exposing source paths', async (_name, failure) => {
    const fs = new MemoryFs();
    const memory = createMemoryStore();
    const runner: MediaToolRunner = { run: () => Promise.reject(failure) };

    const promise = createService(memory.store, fs, runner).getPoster(1);

    await expect(promise).rejects.toMatchObject({
      name: 'MediaPreviewError',
      code: 'PREVIEW_UNAVAILABLE',
      statusCode: 503,
      message: 'Video preview is temporarily unavailable',
    });
    await expect(promise).rejects.not.toThrow(/C:\/private/);
  });

  it.each([
    ['malformed probe JSON', '{'],
    [
      'missing video stream',
      JSON.stringify({ streams: [], format: { duration: '1', format_name: 'mp4' } }),
    ],
    [
      'invalid dimensions',
      JSON.stringify({
        streams: [{ codec_type: 'video', width: 0, height: 1080 }],
        format: { duration: '1', format_name: 'mp4' },
      }),
    ],
    [
      'invalid duration',
      JSON.stringify({
        streams: [{ codec_type: 'video', width: 1920, height: 1080 }],
        format: { duration: 'bad', format_name: 'mp4' },
      }),
    ],
    [
      'missing format',
      JSON.stringify({
        streams: [{ codec_type: 'video', width: 1920, height: 1080 }],
        format: { duration: '1' },
      }),
    ],
  ])('normalizes %s', async (_name, probeOutput) => {
    const fs = new MemoryFs();
    const memory = createMemoryStore();
    const { runner } = createRunner(fs, probeOutput);

    await expect(createService(memory.store, fs, runner).getPoster(1)).rejects.toBeInstanceOf(
      MediaPreviewError,
    );
  });

  it.each(['ffmpeg', 'missing-output', 'rename'])(
    'normalizes %s failures and cleans temp files',
    async (stage) => {
      const fs = new MemoryFs();
      const memory = createMemoryStore();
      if (stage === 'rename') fs.renameError = new Error('C:/private/rename failed');
      const runner: MediaToolRunner = {
        run(executable, args) {
          if (executable === 'probe') return Promise.resolve({ stdout: validProbe() });
          if (stage === 'ffmpeg') return Promise.reject(new Error('C:/private/ffmpeg failed'));
          const outputPath = args.at(-1);
          if (stage !== 'missing-output' && outputPath) {
            fs.files.set(outputPath, Buffer.from('poster'));
          }
          return Promise.resolve({ stdout: '' });
        },
      };

      const promise = createService(memory.store, fs, runner).getPoster(1);

      await expect(promise).rejects.toBeInstanceOf(MediaPreviewError);
      expect([...fs.files.keys()].some((path) => path.endsWith('.tmp.jpg'))).toBe(false);
      expect(fs.unlinked.some((path) => path.endsWith('.tmp.jpg'))).toBe(true);
    },
  );

  it('rejects non-video media and invalid widths without running tools', async () => {
    const fs = new MemoryFs();
    const memory = createMemoryStore();
    const storedMedia = memory.media.get(1);
    if (!storedMedia) throw new Error('Expected media fixture');
    Object.assign(storedMedia, { mediaType: 'image' });
    let calls = 0;
    const runner: MediaToolRunner = {
      run: () => {
        calls += 1;
        return Promise.resolve({ stdout: '' });
      },
    };
    const service = createService(memory.store, fs, runner);

    await expect(service.getPoster(1)).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.getPoster(1, 961)).rejects.toMatchObject({ statusCode: 400 });
    expect(calls).toBe(0);
  });
});

describe('database-backed poster metadata', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('stores source metadata separately from the JPEG variant and returns it on cache hits', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-poster-store-'));
    dirs.push(dataDir);
    const connection = createConnection(dataDir);
    runMigrations(connection.db, resolve('drizzle/migrations'));
    const libraryRow = connection.db
      .insert(library)
      .values({ name: 'Video', path: 'C:/video' })
      .returning()
      .get();
    const root = connection.db
      .insert(libraryRoot)
      .values({ libraryId: libraryRow.id, normalizedPath: 'C:/video' })
      .returning()
      .get();
    const albumRow = connection.db
      .insert(album)
      .values({
        libraryId: libraryRow.id,
        libraryRootId: root.id,
        name: 'Set',
        normalizedPath: 'C:/video/set',
        sortKey: 'set',
        depth: 1,
      })
      .returning()
      .get();
    const media = connection.db
      .insert(image)
      .values({
        albumId: albumRow.id,
        filename: 'clip.mp4',
        normalizedPath: 'C:/video/set/clip.mp4',
        size: 10,
        mtime: 20,
        mediaType: 'video',
        sortKey: 'clip.mp4',
      })
      .returning()
      .get();
    const fs = new MemoryFs();
    const { runner, calls } = createRunner(fs);
    const service = createService(createMediaPreviewStore(connection.db), fs, runner);

    const first = await service.getPoster(media.id, 320);
    const storedMedia = connection.db.select().from(image).where(eq(image.id, media.id)).get();
    const variant = connection.db
      .select()
      .from(imageVariant)
      .where(eq(imageVariant.imageId, media.id))
      .get();
    const second = await service.getPoster(media.id, 320);
    const gallery = createGalleryService(connection.db);

    expect(storedMedia).toMatchObject({
      width: 1920,
      height: 1080,
      format: 'mov,mp4,m4a,3gp,3g2,mj2',
      durationMs: 12_345,
    });
    expect(variant).toMatchObject({
      variantKind: 'poster',
      width: 320,
      height: 180,
      format: 'jpeg',
    });
    expect(second).toMatchObject({ cacheHit: true, durationMs: 12_345 });
    expect((await gallery.getMediaMeta(media.id)).durationMs).toBe(12_345);
    expect(calls).toHaveLength(2);
    expect(first.cacheKey).toBe(second.cacheKey);
    connection.close();
  });
});

function thumbnailResult(overrides: Partial<ThumbnailResult> = {}): ThumbnailResult {
  return {
    buffer: Buffer.from('image'),
    width: 100,
    height: 80,
    format: 'jpeg',
    contentType: 'image/jpeg',
    etag: '"image-etag"',
    lastModified: new Date(1000).toUTCString(),
    cacheHit: true,
    ...overrides,
  };
}

describe('unified media thumbnail route', () => {
  function createRouteServer(mediaType: 'image' | 'video') {
    const fastify = Fastify({ logger: false });
    fastify.setErrorHandler((error, request, reply) => {
      const typedError = error as { statusCode?: number; message?: string };
      reply.status(typedError.statusCode ?? 500).send({
        code: 'VALIDATION_ERROR',
        message: typedError.message ?? 'Request failed',
        requestId: request.id,
      });
    });
    let imageCalls = 0;
    let videoCalls = 0;
    const gallery = {
      getMediaMeta: () => Promise.resolve({ id: 1, mediaType }),
    } as unknown as GalleryService;
    const thumbnail = {
      getThumbnail: () => {
        imageCalls += 1;
        return Promise.resolve(thumbnailResult());
      },
      cleanupStaleTempFiles: () => Promise.resolve(0),
    } as ThumbnailService;
    const preview = {
      getPoster: () => {
        videoCalls += 1;
        return Promise.resolve({
          ...thumbnailResult({ buffer: Buffer.from('video'), etag: '"video-etag"' }),
          filePath: 'C:/cache/poster.jpg',
          cacheKey: 'video-etag',
          durationMs: 2000,
        });
      },
    };
    registerMediaRoutes(fastify, gallery, thumbnail, preview);
    return {
      fastify,
      get imageCalls() {
        return imageCalls;
      },
      get videoCalls() {
        return videoCalls;
      },
    };
  }

  it.each([
    ['image', 1, 0, 'image'],
    ['video', 0, 1, 'video'],
  ] as const)(
    'delegates %s thumbnails to the matching service',
    async (mediaType, imageCalls, videoCalls, body) => {
      const route = createRouteServer(mediaType);
      const response = await route.fastify.inject({
        method: 'GET',
        url: '/media/1/thumbnail?width=320',
      });

      expect(response.statusCode).toBe(200);
      expect(response.rawPayload).toEqual(Buffer.from(body));
      expect(route.imageCalls).toBe(imageCalls);
      expect(route.videoCalls).toBe(videoCalls);
      await route.fastify.close();
    },
  );

  it('uses stable cache headers and gives If-None-Match precedence', async () => {
    const route = createRouteServer('video');
    const lastModified = new Date(1000).toUTCString();

    const etag = await route.fastify.inject({
      method: 'GET',
      url: '/media/1/thumbnail',
      headers: {
        'if-none-match': 'W/"other", W/"video-etag"',
        'if-modified-since': new Date(0).toUTCString(),
      },
    });
    const imsIgnored = await route.fastify.inject({
      method: 'GET',
      url: '/media/1/thumbnail',
      headers: { 'if-none-match': '"other"', 'if-modified-since': new Date(2000).toUTCString() },
    });
    const ims = await route.fastify.inject({
      method: 'GET',
      url: '/media/1/thumbnail',
      headers: { 'if-modified-since': new Date(2000).toUTCString() },
    });

    expect(etag.statusCode).toBe(304);
    expect(imsIgnored.statusCode).toBe(200);
    expect(ims.statusCode).toBe(304);
    expect(ims.headers).toMatchObject({
      etag: '"video-etag"',
      'last-modified': lastModified,
      'cache-control': 'public, max-age=0, must-revalidate',
      'content-type': 'image/jpeg',
    });
    await route.fastify.close();
  });

  it('rejects an invalid width before invoking either service', async () => {
    const route = createRouteServer('video');
    const response = await route.fastify.inject({
      method: 'GET',
      url: '/media/1/thumbnail?width=961',
    });

    expect(response.statusCode).toBe(400);
    expect(route.imageCalls).toBe(0);
    expect(route.videoCalls).toBe(0);
    await route.fastify.close();
  });
});

describe('application video resolver', () => {
  it('resolves videos through getMediaForReading and invokes the preview tools', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-app-video-preview-'));
    const rootPath = join(dataDir, 'media');
    const setPath = join(rootPath, 'set');
    const sourcePath = join(setPath, 'clip.mp4');
    await import('node:fs/promises').then(({ mkdir }) => mkdir(setPath, { recursive: true }));
    await writeFile(sourcePath, Buffer.from('dummy video'));
    const connection = createConnection(dataDir);
    runMigrations(connection.db, resolve('drizzle/migrations'));
    const libraryRow = connection.db
      .insert(library)
      .values({ name: 'Video', path: rootPath })
      .returning()
      .get();
    const root = connection.db
      .insert(libraryRoot)
      .values({ libraryId: libraryRow.id, normalizedPath: rootPath })
      .returning()
      .get();
    const albumRow = connection.db
      .insert(album)
      .values({
        libraryId: libraryRow.id,
        libraryRootId: root.id,
        name: 'Set',
        normalizedPath: setPath,
        sortKey: 'set',
        depth: 1,
      })
      .returning()
      .get();
    const sourceStat = await import('node:fs/promises').then(({ stat }) => stat(sourcePath));
    const media = connection.db
      .insert(image)
      .values({
        albumId: albumRow.id,
        filename: 'clip.mp4',
        normalizedPath: sourcePath,
        size: sourceStat.size,
        mtime: Math.floor(sourceStat.mtimeMs),
        mediaType: 'video',
        sortKey: 'clip.mp4',
      })
      .returning()
      .get();
    const toolCalls: string[] = [];
    let toolFailure: Error | undefined;
    const runner: MediaToolRunner = {
      async run(executable, args) {
        toolCalls.push(executable);
        if (toolFailure) throw toolFailure;
        if (executable.includes('ffprobe')) return { stdout: validProbe() };
        const outputPath = args.at(-1);
        if (!outputPath) throw new Error('Missing output path');
        await writeFile(outputPath, Buffer.from('poster'));
        return { stdout: '' };
      },
    };
    const config: AppConfig = {
      port: 0,
      host: '127.0.0.1',
      dataDir,
      logLevel: 'silent',
      scanConcurrencyPerDisk: 2,
    };
    const server = buildServer(config, connection, { mediaToolRunner: runner });

    try {
      const response = await server.inject({
        method: 'GET',
        url: `/api/v1/media/${String(media.id)}/thumbnail?width=320`,
      });
      expect(toolCalls).toHaveLength(2);
      expect(response.statusCode).toBe(200);
      expect(response.rawPayload).toEqual(Buffer.from('poster'));

      toolFailure = new Error(`Could not read private source ${sourcePath}`);
      await writeFile(sourcePath, Buffer.from('changed dummy video source'));
      const changedStat = await import('node:fs/promises').then(({ stat }) => stat(sourcePath));
      connection.db
        .update(image)
        .set({
          size: changedStat.size,
          mtime: Math.floor(changedStat.mtimeMs),
          width: null,
          height: null,
          format: null,
          durationMs: null,
        })
        .where(eq(image.id, media.id))
        .run();
      const unavailable = await server.inject({
        method: 'GET',
        url: `/api/v1/media/${String(media.id)}/thumbnail?width=320`,
      });
      expect(unavailable.statusCode).toBe(503);
      expect(unavailable.json()).toMatchObject({
        code: 'PREVIEW_UNAVAILABLE',
        message: 'An internal server error occurred',
      });
      expect(unavailable.body).not.toContain(sourcePath);
    } finally {
      await server.close();
      connection.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
