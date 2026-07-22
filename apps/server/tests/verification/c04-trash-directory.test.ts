/**
 * M1-C04: 整目录系统回收站
 *
 * 验证目标：
 * - 含多张图片的测试目录整体进入回收站，不逐文件产生半完成状态
 * - 空目录也可以安全回收
 */
import { describe, it, expect } from 'vitest';
import { tmpdir } from 'node:os';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { expectInRecycleBin } from './windows-recycle-bin.js';

describe('M1-C04: whole directory system recycle bin', () => {
  let trash: typeof import('trash').default;

  beforeAll(async () => {
    trash = (await import('trash')).default;
  });

  it('should move a directory with multiple files to recycle bin', async () => {
    // Create a directory with several test images
    const dir = mkdtempSync(join(tmpdir(), 'albumvault-c04-multi-'));
    const subDir = join(dir, 'Album-Test');
    mkdirSync(subDir);

    const files = [
      join(subDir, 'cover.jpg'),
      join(subDir, 'photo-01.png'),
      join(subDir, 'photo-02.webp'),
      join(subDir, 'notes.txt'), // Non-image file too
    ];

    for (const file of files) {
      writeFileSync(file, randomBytes(512));
      expect(existsSync(file)).toBe(true);
    }

    // Verify the directory exists
    expect(existsSync(subDir)).toBe(true);

    // Move the whole directory to recycle bin (can be slow on Windows)
    await trash(subDir);

    // Verify the directory no longer exists
    expect(existsSync(subDir)).toBe(false);
    expectInRecycleBin(subDir);

    // Verify all files gone (not partial)
    for (const file of files) {
      expect(existsSync(file)).toBe(false);
    }

    // Clean up parent temp dir
    rmSync(dir, { recursive: true, force: true });
  }, 15000);

  it('should move an empty directory to recycle bin', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'albumvault-c04-empty-'));
    const emptyDir = join(dir, 'Empty-Album');
    mkdirSync(emptyDir);

    expect(existsSync(emptyDir)).toBe(true);

    await trash(emptyDir);

    expect(existsSync(emptyDir)).toBe(false);
    expectInRecycleBin(emptyDir);

    rmSync(dir, { recursive: true, force: true });
  }, 15000);

  it('should move a directory with Unicode name to recycle bin', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'albumvault-c04-unicode-'));
    const unicodeDir = join(dir, '套图-测试-03');
    mkdirSync(unicodeDir);

    writeFileSync(join(unicodeDir, '图片 01.jpg'), randomBytes(256));
    writeFileSync(join(unicodeDir, '图片 02.png'), randomBytes(256));
    expect(existsSync(unicodeDir)).toBe(true);

    await trash(unicodeDir);

    expect(existsSync(unicodeDir)).toBe(false);
    expectInRecycleBin(unicodeDir);

    rmSync(dir, { recursive: true, force: true });
  }, 15000);

  it('should move a deeply nested directory to recycle bin', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'albumvault-c04-nested-'));
    const nested = join(dir, 'Parent', 'Child', 'Grandchild');
    mkdirSync(nested, { recursive: true });

    writeFileSync(join(nested, 'deep.jpg'), randomBytes(256));
    writeFileSync(join(dir, 'Parent', 'Child', 'shallow.png'), randomBytes(256));

    // Move the top-level parent
    await trash(join(dir, 'Parent'));

    // All should be gone
    expect(existsSync(join(dir, 'Parent'))).toBe(false);
    expectInRecycleBin(join(dir, 'Parent'));

    rmSync(dir, { recursive: true, force: true });
  }, 15000);
});
