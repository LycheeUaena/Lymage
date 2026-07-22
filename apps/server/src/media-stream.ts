import { createHash } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ERROR_CODES } from '@albumvault/contracts';

const CONTENT_TYPES: Record<string, string> = {
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
  tif: 'image/tiff',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  wmv: 'video/x-ms-wmv',
  flv: 'video/x-flv',
  mpeg: 'video/mpeg',
  mpg: 'video/mpeg',
  ts: 'video/mp2t',
  m2ts: 'video/mp2t',
};

export interface StreamableMedia {
  meta: { filename: string };
  handle: FileHandle;
  mtimeMs: number;
  size: number;
}

export function mediaContentType(filename: string): string {
  const extension = filename.split('.').pop()?.toLowerCase() ?? '';
  return CONTENT_TYPES[extension] ?? 'application/octet-stream';
}

export function parseByteRange(
  header: string,
  fileSize: number,
): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || fileSize <= 0 || (!match[1] && !match[2])) return null;

  if (!match[1]) {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return null;
    return { start: Math.max(0, fileSize - suffixLength), end: fileSize - 1 };
  }

  const start = Number(match[1]);
  let end = match[2] ? Number(match[2]) : fileSize - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= fileSize) return null;
  end = Math.min(end, fileSize - 1);
  return start <= end ? { start, end } : null;
}

export function mediaEtag(mtimeMs: number, size: number): string {
  const hash = createHash('md5')
    .update(`${String(mtimeMs)}:${String(size)}`)
    .digest('hex');
  return `"${hash}"`;
}

export function matchesMediaEtag(header: string, etag: string): boolean {
  if (header.trim() === '*') return true;
  const normalizedEtag = etag.replace(/^W\//, '');
  return header
    .split(',')
    .some((candidate) => candidate.trim().replace(/^W\//, '') === normalizedEtag);
}

export async function streamMediaFile(
  request: FastifyRequest,
  reply: FastifyReply,
  file: StreamableMedia,
) {
  const { meta, handle, mtimeMs, size } = file;
  const contentType = mediaContentType(meta.filename);
  const etag = mediaEtag(mtimeMs, size);
  const lastModified = new Date(mtimeMs).toUTCString();

  reply.header('Accept-Ranges', 'bytes');
  reply.header('ETag', etag);
  reply.header('Last-Modified', lastModified);
  reply.header('Cache-Control', 'public, max-age=0, must-revalidate');

  const ifNoneMatch = request.headers['if-none-match'];
  if (ifNoneMatch && matchesMediaEtag(ifNoneMatch, etag)) {
    await handle.close();
    return reply.status(304).send();
  }

  const ifModifiedSince = request.headers['if-modified-since'];
  if (!ifNoneMatch && ifModifiedSince) {
    const sinceDate = Date.parse(ifModifiedSince);
    const modifiedDate = Date.parse(lastModified);
    if (!Number.isNaN(sinceDate) && !Number.isNaN(modifiedDate) && sinceDate >= modifiedDate) {
      await handle.close();
      return reply.status(304).send();
    }
  }

  const rangeHeader = request.headers.range;
  if (typeof rangeHeader === 'string') {
    const range = parseByteRange(rangeHeader, size);
    if (!range) {
      await handle.close();
      reply.status(416);
      reply.header('Content-Range', `bytes */${String(size)}`);
      return reply.send({
        code: ERROR_CODES.RANGE_NOT_SATISFIABLE,
        message: `Requested range is not satisfiable for file of ${String(size)} bytes`,
        requestId: request.id,
      });
    }

    reply.status(206);
    reply.header('Content-Type', contentType);
    reply.header(
      'Content-Range',
      `bytes ${String(range.start)}-${String(range.end)}/${String(size)}`,
    );
    reply.header('Content-Length', range.end - range.start + 1);
    return reply.send(handle.createReadStream({ ...range, autoClose: true }));
  }

  reply.header('Content-Type', contentType);
  reply.header('Content-Length', size);
  return reply.send(handle.createReadStream({ autoClose: true }));
}
