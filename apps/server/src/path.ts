import { access, constants, realpath, stat } from 'node:fs/promises';
import { posix, win32 } from 'node:path';
import { ERROR_CODES, type ErrorCode } from '@albumvault/contracts';

export interface PathFs {
  realpath(path: string): Promise<string>;
  stat(path: string): Promise<{
    isDirectory(): boolean;
  }>;
  access(path: string, mode?: number): Promise<void>;
}

export interface PathValidationResult {
  valid: boolean;
  code?: ErrorCode;
  error?: string;
  normalizedPath?: string;
}

export function isWindowsPath(path: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('\\\\') || path.startsWith('//');
}

/**
 * Normalize a filesystem path for consistent comparison.
 * - Lowercase drive letter on Windows (C: -> c:)
 * - Use forward slashes
 * - Remove trailing slash
 * - Apply Unicode NFC normalization
 */
export function normalizePath(raw: string): string {
  const unicodePath = raw.normalize('NFC');
  const windowsPath = isWindowsPath(unicodePath);
  let normalized = (windowsPath ? win32.normalize(unicodePath) : posix.normalize(unicodePath))
    .replace(/\\/g, '/')
    .normalize('NFC');

  if (windowsPath) normalized = normalized.toLowerCase();

  const isRoot = normalized === '/' || /^[a-z]:\/$/.test(normalized);
  if (!isRoot) normalized = normalized.replace(/\/+$/, '');

  return normalized;
}

/**
 * Validate that a path can be used as a library root.
 * - Must be an absolute path
 * - Must exist
 * - Must be a directory
 * - Must be readable
 * - Resolve an explicitly selected mount or alias to its canonical target
 */
export async function validateRootPath(
  raw: string,
  fs: PathFs = { realpath, stat, access },
): Promise<PathValidationResult> {
  const inputPath = normalizePath(raw);

  // Must be absolute
  const windowsPath = isWindowsPath(inputPath);
  if (!(windowsPath ? win32.isAbsolute(inputPath) : posix.isAbsolute(inputPath))) {
    return {
      valid: false,
      code: ERROR_CODES.VALIDATION_ERROR,
      error: 'Path must be absolute',
    };
  }

  // Resolve only the explicitly selected root. Descendant traversal still skips links.
  let normalizedPath: string;
  let stats;
  try {
    normalizedPath = normalizePath(await fs.realpath(inputPath));
    stats = await fs.stat(normalizedPath);
  } catch (error: unknown) {
    const err = error as NodeJS.ErrnoException;
    if (err.code === 'ENOENT') {
      return {
        valid: false,
        code: ERROR_CODES.DIRECTORY_NOT_ACCESSIBLE,
        error: 'Path does not exist',
      };
    }
    if (err.code === 'EACCES' || err.code === 'EPERM') {
      return {
        valid: false,
        code: ERROR_CODES.DIRECTORY_NOT_ACCESSIBLE,
        error: 'Permission denied',
      };
    }
    return {
      valid: false,
      code: ERROR_CODES.DIRECTORY_NOT_ACCESSIBLE,
      error: `Cannot access path: ${err.message}`,
    };
  }

  // Must be a directory
  if (!stats.isDirectory()) {
    return {
      valid: false,
      code: ERROR_CODES.PATH_NOT_DIRECTORY,
      error: 'Path is not a directory',
    };
  }

  // Must be readable
  try {
    await fs.access(normalizedPath, constants.R_OK);
  } catch {
    return {
      valid: false,
      code: ERROR_CODES.DIRECTORY_NOT_ACCESSIBLE,
      error: 'Path is not readable',
    };
  }

  return {
    valid: true,
    normalizedPath,
  };
}

/**
 * Check if a path is contained within a root directory.
 * Both paths should be normalized before calling this function.
 */
export function isPathUnderRoot(path: string, root: string): boolean {
  const normalizedPath = normalizePath(path);
  const normalizedRoot = normalizePath(root);

  // Exact match
  if (normalizedPath === normalizedRoot) {
    return true;
  }

  // Must start with root + separator
  return normalizedPath.startsWith(normalizedRoot + '/');
}
