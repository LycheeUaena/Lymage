import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, relative, resolve } from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';

const CONTENT_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function safeFilePath(root: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  const candidate = resolve(root, decoded.replace(/^[/\\]+/, ''));
  const fromRoot = relative(root, candidate);
  if (fromRoot.startsWith('..') || resolve(root, fromRoot) !== candidate) {
    return null;
  }
  return candidate;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

function sendFile(reply: FastifyReply, path: string, cache: boolean): FastifyReply {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Cache-Control', cache ? 'public, max-age=31536000, immutable' : 'no-cache');
  reply.type(CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream');
  return reply.send(createReadStream(path));
}

export async function tryServeWebApp(
  request: FastifyRequest,
  reply: FastifyReply,
  webRoot: string,
): Promise<boolean> {
  if ((request.method !== 'GET' && request.method !== 'HEAD') || request.url.startsWith('/api/')) {
    return false;
  }

  const root = resolve(webRoot);
  const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
  const requested = pathname === '/' ? resolve(root, 'index.html') : safeFilePath(root, pathname);

  if (requested && (await isFile(requested))) {
    sendFile(reply, requested, pathname.startsWith('/assets/'));
    return true;
  }

  if (!extname(pathname)) {
    const indexPath = resolve(root, 'index.html');
    if (await isFile(indexPath)) {
      sendFile(reply, indexPath, false);
      return true;
    }
  }

  return false;
}
