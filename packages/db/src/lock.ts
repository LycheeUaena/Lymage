import { closeSync, existsSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';

export interface LockInfo {
  pid: number;
  hostname: string;
  instanceId: string;
  createdAt: string;
}

function isProcessRunning(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }

  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readLock(lockPath: string): LockInfo {
  try {
    return JSON.parse(readFileSync(lockPath, 'utf8')) as LockInfo;
  } catch (error) {
    throw new Error('Instance lock exists but cannot be validated: ' + lockPath, { cause: error });
  }
}

function writeLockAtomically(lockPath: string, lockInfo: LockInfo): void {
  const fd = openSync(lockPath, 'wx');
  try {
    writeFileSync(fd, JSON.stringify(lockInfo, null, 2), 'utf8');
  } finally {
    closeSync(fd);
  }
}

export function acquireLock(dataDir: string): { release: () => void } {
  const lockPath = join(dataDir, 'instance.lock');
  const lockInfo: LockInfo = {
    pid: process.pid,
    hostname: hostname(),
    instanceId: randomUUID(),
    createdAt: new Date().toISOString(),
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeLockAtomically(lockPath, lockInfo);
      return {
        release: () => {
          if (!existsSync(lockPath)) {
            return;
          }
          const current = readLock(lockPath);
          if (current.instanceId === lockInfo.instanceId) {
            unlinkSync(lockPath);
          }
        },
      };
    } catch (error) {
      const fsError = error as NodeJS.ErrnoException;
      if (fsError.code !== 'EEXIST') {
        throw error;
      }

      const existing = readLock(lockPath);
      const sameHost = existing.hostname === hostname();
      if (!sameHost || isProcessRunning(existing.pid)) {
        throw new Error(
          'Instance lock held by another process (PID ' +
            String(existing.pid) +
            ', host ' +
            existing.hostname +
            ')',
          { cause: error },
        );
      }

      if (attempt === 0) {
        try {
          unlinkSync(lockPath);
          continue;
        } catch (unlinkError) {
          throw new Error('Stale instance lock could not be removed: ' + lockPath, {
            cause: unlinkError,
          });
        }
      }
    }
  }

  throw new Error('Could not acquire instance lock: ' + lockPath);
}
