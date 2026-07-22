import { Readable } from 'node:stream';
import type { FileHandle } from 'node:fs/promises';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { mediaContentType, parseByteRange, streamMediaFile } from './media-stream.js';

describe('mediaContentType', () => {
  it.each([
    ['photo.jpg', 'image/jpeg'],
    ['photo.JPEG', 'image/jpeg'],
    ['photo.png', 'image/png'],
    ['photo.webp', 'image/webp'],
    ['photo.gif', 'image/gif'],
    ['photo.bmp', 'image/bmp'],
    ['photo.tiff', 'image/tiff'],
    ['photo.avif', 'image/avif'],
    ['photo.heic', 'image/heic'],
    ['photo.heif', 'image/heif'],
    ['clip.mp4', 'video/mp4'],
    ['clip.mov', 'video/quicktime'],
    ['clip.m4v', 'video/x-m4v'],
    ['clip.webm', 'video/webm'],
    ['clip.mkv', 'video/x-matroska'],
    ['clip.avi', 'video/x-msvideo'],
    ['clip.wmv', 'video/x-ms-wmv'],
    ['clip.flv', 'video/x-flv'],
    ['clip.mpeg', 'video/mpeg'],
    ['clip.mpg', 'video/mpeg'],
    ['clip.ts', 'video/mp2t'],
    ['clip.m2ts', 'video/mp2t'],
    ['unknown.bin', 'application/octet-stream'],
  ])('maps %s to %s', (filename, expected) => {
    expect(mediaContentType(filename)).toBe(expected);
  });
});

describe('parseByteRange', () => {
  it('parses closed, open-ended, and suffix byte ranges', () => {
    expect(parseByteRange('bytes=2-5', 10)).toEqual({ start: 2, end: 5 });
    expect(parseByteRange('bytes=6-', 10)).toEqual({ start: 6, end: 9 });
    expect(parseByteRange('bytes=-4', 10)).toEqual({ start: 6, end: 9 });
    expect(parseByteRange('bytes=-20', 10)).toEqual({ start: 0, end: 9 });
  });

  it.each(['bytes=-', 'bytes=10-', 'bytes=6-2', 'bytes=0-1,4-5', 'items=0-1'])(
    'rejects unsupported or unsatisfiable range %s',
    (range) => {
      expect(parseByteRange(range, 10)).toBeNull();
    },
  );
});

describe('streamMediaFile', () => {
  function createHandle(contents = '0123456789') {
    const close = vi.fn(() => Promise.resolve());
    const createReadStream = vi.fn((options?: { start?: number; end?: number }) => {
      const start = options?.start ?? 0;
      const end = options?.end ?? contents.length - 1;
      return Readable.from(contents.slice(start, end + 1));
    });
    return {
      handle: { close, createReadStream } as unknown as FileHandle,
      close,
      createReadStream,
    };
  }

  it('creates range streams from the already-open handle', async () => {
    const opened = createHandle();
    const server = Fastify();
    server.get('/', (request, reply) =>
      streamMediaFile(request, reply, {
        meta: { filename: 'clip.mp4' },
        handle: opened.handle,
        mtimeMs: 1,
        size: 10,
      }),
    );

    const response = await server.inject({ url: '/', headers: { range: 'bytes=2-5' } });
    expect(response.statusCode).toBe(206);
    expect(response.body).toBe('2345');
    expect(opened.createReadStream).toHaveBeenCalledWith({ start: 2, end: 5, autoClose: true });
    await server.close();
  });

  it.each([
    { headers: { 'if-none-match': '*' }, status: 304 },
    { headers: { range: 'bytes=10-' }, status: 416 },
  ])(
    'closes the handle for a $status response without a stream body',
    async ({ headers, status }) => {
      const opened = createHandle();
      const server = Fastify();
      server.get('/', (request, reply) =>
        streamMediaFile(request, reply, {
          meta: { filename: 'clip.mp4' },
          handle: opened.handle,
          mtimeMs: 1,
          size: 10,
        }),
      );

      const response = await server.inject({ url: '/', headers });
      expect(response.statusCode).toBe(status);
      expect(opened.close).toHaveBeenCalledTimes(1);
      expect(opened.createReadStream).not.toHaveBeenCalled();
      await server.close();
    },
  );
});
