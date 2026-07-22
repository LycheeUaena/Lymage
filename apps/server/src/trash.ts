import trash from 'trash';
import { ERROR_CODES } from '@albumvault/contracts';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export type TrashMover = (path: string) => Promise<void>;

export class TrashUnavailableError extends Error {
  readonly code = ERROR_CODES.TRASH_UNAVAILABLE;
  readonly statusCode = 503;

  constructor(_path?: string, cause?: unknown) {
    super('System trash is unavailable for this source', { cause });
    this.name = 'TrashUnavailableError';
  }
}

export class TrashSourceBusyError extends Error {
  readonly code = ERROR_CODES.SOURCE_BUSY;
  readonly statusCode = 409;

  constructor(cause?: unknown) {
    super('Source is busy and could not be moved to the system trash', { cause });
    this.name = 'TrashSourceBusyError';
  }
}

export class TrashPermissionDeniedError extends Error {
  readonly code = ERROR_CODES.PERMISSION_DENIED;
  readonly statusCode = 403;

  constructor(cause?: unknown) {
    super('Permission denied while moving the source to the system trash', { cause });
    this.name = 'TrashPermissionDeniedError';
  }
}

export interface TrashService {
  moveToTrash(path: string): Promise<void>;
}

export interface TrashProbeFs {
  mkdir(path: string, options: { recursive: true }): Promise<unknown>;
  writeFile(path: string, data: string): Promise<unknown>;
  rm(path: string, options: { recursive: true; force: true }): Promise<unknown>;
}

export interface TrashCapabilityResult {
  capability: 'available' | 'direct' | 'unavailable' | 'unknown';
  reason: string | null;
}

export function isCloudDrivePath(path: string): boolean {
  const normalized = path.replace(/\\/g, '/').toLowerCase();
  return (
    normalized.startsWith('clouddrive:/') ||
    /(^|\/)clouddrive(?:\/|$)/.test(normalized)
  );
}

export function createTrashService(move: TrashMover = trash): TrashService {
  return {
    async moveToTrash(path: string): Promise<void> {
      if (path.startsWith('\\\\') || path.startsWith('//')) {
        throw new TrashUnavailableError(path);
      }
      try {
        await move(path);
      } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'EBUSY' || code === 'ETXTBSY') throw new TrashSourceBusyError(error);
        if (code === 'EACCES' || code === 'EPERM') throw new TrashPermissionDeniedError(error);
        throw new TrashUnavailableError(path, error);
      }
    },
  };
}

/**
 * Probe whether the system trash is available for a given root path.
 * Creates a test file in the root, attempts to move it to trash, then cleans up.
 */
export async function probeTrashCapability(
  trashService: TrashService,
  rootPath: string,
  fs: TrashProbeFs = { mkdir, writeFile, rm },
): Promise<TrashCapabilityResult> {
  const testDir = join(rootPath, '.albumvault-trash-test-' + randomUUID());
  const testFile = join(testDir, 'test.txt');

  try {
    // Create test directory and file
    await fs.mkdir(testDir, { recursive: true });
    await fs.writeFile(testFile, 'trash capability test');

    // Try to move to trash
    await trashService.moveToTrash(testFile);

    // Clean up the test directory if it still exists
    try {
      await fs.rm(testDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }

    return { capability: 'available', reason: null };
  } catch (error) {
    // Clean up
    try {
      await fs.rm(testDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }

    const cause = error instanceof TrashUnavailableError ? error.cause : error;
    const reason = cause instanceof Error ? cause.message : String(cause);
    return { capability: 'unavailable', reason };
  }
}
