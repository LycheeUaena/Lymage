import { describe, it, expect } from 'vitest';
import { acquireLock, type LockInfo } from './lock.js';
import { hostname, tmpdir } from 'node:os';
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

describe('acquireLock', () => {
  it('should create a lock file and release it', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-lock-'));
    const lock = acquireLock(dataDir);
    const lockPath = join(dataDir, 'instance.lock');

    expect(existsSync(lockPath)).toBe(true);
    const content = JSON.parse(readFileSync(lockPath, 'utf8')) as LockInfo;
    expect(content.pid).toBe(process.pid);
    expect(content.instanceId).toBeTruthy();

    lock.release();
    expect(existsSync(lockPath)).toBe(false);
  });

  it('should atomically reject another live instance', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-lock-live-'));
    const lock = acquireLock(dataDir);

    expect(() => acquireLock(dataDir)).toThrow('Instance lock held by another process');
    lock.release();
  });

  it('should replace a stale lock whose local process no longer exists', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-lock-stale-'));
    const lockPath = join(dataDir, 'instance.lock');
    writeFileSync(
      lockPath,
      JSON.stringify({
        pid: 2_147_483_647,
        hostname: hostname(),
        instanceId: 'stale',
        createdAt: new Date(0).toISOString(),
      }),
    );

    const lock = acquireLock(dataDir);
    const current = JSON.parse(readFileSync(lockPath, 'utf8')) as LockInfo;
    expect(current.instanceId).not.toBe('stale');
    lock.release();
  });

  it('should not remove a lock replaced by another owner', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'albumvault-lock-owner-'));
    const lockPath = join(dataDir, 'instance.lock');
    const lock = acquireLock(dataDir);
    const replacement: LockInfo = {
      pid: process.pid,
      hostname: hostname(),
      instanceId: 'replacement',
      createdAt: new Date().toISOString(),
    };
    writeFileSync(lockPath, JSON.stringify(replacement));

    lock.release();
    expect(existsSync(lockPath)).toBe(true);
  });
});
