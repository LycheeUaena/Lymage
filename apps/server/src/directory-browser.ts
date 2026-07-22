import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { posix, win32 } from 'node:path';
import { ERROR_CODES, type DirectoryEntry, type DirectoryList } from '@albumvault/contracts';
import { shouldSkipPath } from './sort.js';
import { isWindowsPath } from './path.js';

const execFileAsync = promisify(execFile);

export interface DirectoryBrowserFs {
  listRoots(): Promise<DirectoryEntry[]>;
  lstat(path: string): Promise<{ isDirectory(): boolean; isSymbolicLink(): boolean }>;
  realpath(path: string): Promise<string>;
  stat(path: string): Promise<{ isDirectory(): boolean }>;
  readdir(path: string): Promise<Pick<Dirent, 'name' | 'isDirectory' | 'isSymbolicLink'>[]>;
}

export interface DirectoryBrowser {
  listRoots(): Promise<DirectoryEntry[]>;
  listDirectories(path: string): Promise<DirectoryList>;
}

export function createDirectoryBrowser(fs: DirectoryBrowserFs = defaultFs): DirectoryBrowser {
  return {
    async listRoots() {
      return (await fs.listRoots()).sort((left, right) =>
        left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' }),
      );
    },

    async listDirectories(path) {
      try {
        const requestedStats = await fs.lstat(path);
        if (requestedStats.isSymbolicLink()) throw new SymbolicLinkDirectoryError();
        const currentPath = normalizeDisplayPath(await fs.realpath(path));
        const sourceStats = await fs.stat(currentPath);
        if (!sourceStats.isDirectory()) throw new PathNotDirectoryError();
        const entries = await fs.readdir(currentPath);
        const items = entries
          .filter(
            (entry) =>
              entry.isDirectory() && !entry.isSymbolicLink() && !shouldSkipPath(entry.name),
          )
          .map((entry) => ({
            name: entry.name,
            path: joinDisplayPath(currentPath, entry.name),
          }))
          .sort((left, right) =>
            left.name.localeCompare(right.name, undefined, {
              numeric: true,
              sensitivity: 'base',
            }),
          );
        return {
          currentPath,
          parentPath: parentDisplayPath(currentPath),
          items,
        };
      } catch (error: unknown) {
        if (error instanceof DirectoryBrowserError) throw error;
        const fsError = error as NodeJS.ErrnoException;
        if (fsError.code === 'ENOENT') throw new DirectoryNotFoundError();
        if (fsError.code === 'EACCES' || fsError.code === 'EPERM') {
          throw new DirectoryNotAccessibleError();
        }
        throw new DirectoryNotAccessibleError({ cause: error });
      }
    },
  };
}

const defaultFs: DirectoryBrowserFs = {
  listRoots: listWindowsRoots,
  lstat,
  realpath,
  stat,
  readdir: (path) => readdir(path, { withFileTypes: true }),
};

async function listWindowsRoots(): Promise<DirectoryEntry[]> {
  const command =
    'Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Root } | Select-Object Name,Root | ConvertTo-Json -Compress';
  const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-Command', command], {
    windowsHide: true,
  });
  return parseWindowsRoots(stdout);
}

export function parseWindowsRoots(stdout: string): DirectoryEntry[] {
  const parsed: unknown = JSON.parse(stdout.trim() || '[]');
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  return rows.flatMap((row) => {
    if (!row || typeof row !== 'object') return [];
    const record = row as { Name?: unknown; Root?: unknown };
    if (typeof record.Name !== 'string' || typeof record.Root !== 'string') return [];
    return [{ name: `${record.Name}:`, path: normalizeDisplayPath(record.Root) }];
  });
}

function normalizeDisplayPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, (suffix) => (path.length <= 3 ? suffix : ''));
}

function joinDisplayPath(parent: string, name: string): string {
  return normalizeDisplayPath(
    isWindowsPath(parent) ? win32.join(parent, name) : posix.join(parent, name),
  );
}

function parentDisplayPath(path: string): string | null {
  const implementation = isWindowsPath(path) ? win32 : posix;
  const parent = normalizeDisplayPath(implementation.dirname(path));
  return parent === normalizeDisplayPath(path) ? null : parent;
}

class DirectoryBrowserError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly statusCode: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'DirectoryBrowserError';
  }
}

export class DirectoryNotFoundError extends DirectoryBrowserError {
  constructor() {
    super('Directory not found', ERROR_CODES.NOT_FOUND, 404);
  }
}

export class DirectoryNotAccessibleError extends DirectoryBrowserError {
  constructor(options?: ErrorOptions) {
    super('Directory is not accessible', ERROR_CODES.DIRECTORY_NOT_ACCESSIBLE, 403, options);
  }
}

export class PathNotDirectoryError extends DirectoryBrowserError {
  constructor() {
    super('Path is not a directory', ERROR_CODES.PATH_NOT_DIRECTORY, 400);
  }
}

export class SymbolicLinkDirectoryError extends DirectoryBrowserError {
  constructor() {
    super('Symbolic links are not supported', ERROR_CODES.SYMBOLIC_LINK_UNSUPPORTED, 400);
  }
}
