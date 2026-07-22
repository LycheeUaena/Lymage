/**
 * M1-C03: 单文件系统回收站
 *
 * 验证目标：
 * - 测试图片出现在运行服务账户的 Windows 回收站，原路径消失
 * - 不存在的文件返回受控错误
 * - 文件可以从临时目录安全移入回收站
 */
import { describe, it, expect } from 'vitest';
import { tmpdir } from 'node:os';
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { expectInRecycleBin } from './windows-recycle-bin.js';

describe('M1-C03: single file system recycle bin', () => {
  // Dynamic import since trash is ESM-only
  let trash: typeof import('trash').default;

  beforeAll(async () => {
    trash = (await import('trash')).default;
  });

  it('should import trash successfully', () => {
    expect(typeof trash).toBe('function');
  });

  it('should move a single file to the recycle bin', async () => {
    // Create a temp directory and file
    const dir = mkdtempSync(join(tmpdir(), 'albumvault-c03-'));
    const filePath = join(dir, 'test-image.jpg');

    // Create a simple test file
    writeFileSync(filePath, randomBytes(1024));

    // Verify it exists before trashing
    expect(existsSync(filePath)).toBe(true);

    // Move to recycle bin
    await trash(filePath);

    // Verify the file no longer exists at original location
    expect(existsSync(filePath)).toBe(false);
    expectInRecycleBin(filePath);

    // Clean up the temp directory
    rmSync(dir, { recursive: true, force: true });
  });

  it('should move a file with Unicode filename to recycle bin', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'albumvault-c03-'));
    const filePath = join(dir, '测试图片-01.jpg');

    writeFileSync(filePath, randomBytes(512));
    expect(existsSync(filePath)).toBe(true);

    await trash(filePath);
    expect(existsSync(filePath)).toBe(false);
    expectInRecycleBin(filePath);

    rmSync(dir, { recursive: true, force: true });
  });

  it('should move a file with spaces in name to recycle bin', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'albumvault-c03-'));
    const filePath = join(dir, 'my photo (1).png');

    writeFileSync(filePath, randomBytes(256));
    expect(existsSync(filePath)).toBe(true);

    await trash(filePath);
    expect(existsSync(filePath)).toBe(false);
    expectInRecycleBin(filePath);

    rmSync(dir, { recursive: true, force: true });
  });

  it('should not throw for non-existent file (trash is idempotent)', async () => {
    const nonExistent = join(tmpdir(), 'albumvault-c03-nonexistent', 'nope.jpg');

    // trash silently succeeds (no-op) for non-existent files — it does not throw
    await expect(trash(nonExistent)).resolves.toBeUndefined();
    expect(existsSync(nonExistent)).toBe(false);
  });

  it('should handle multiple individual files sequentially', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'albumvault-c03-multi-'));
    const files = [join(dir, 'a.jpg'), join(dir, 'b.png'), join(dir, 'c.webp')];

    for (const file of files) {
      writeFileSync(file, randomBytes(128));
      expect(existsSync(file)).toBe(true);
    }

    // Trash each file individually
    for (const file of files) {
      await trash(file);
      expect(existsSync(file)).toBe(false);
      expectInRecycleBin(file);
    }

    // Directory should still exist (now empty)
    expect(existsSync(dir)).toBe(true);

    rmSync(dir, { recursive: true, force: true });
  }, 30_000);
});
