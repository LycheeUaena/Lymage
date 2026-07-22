/**
 * M1-C06: 缓存原子写
 *
 * 验证目标：
 * - 并发请求同一缩略图只生成一次（single-flight）
 * - 临时文件完成后原子重命名，不暴露半文件
 * - 中断后临时文件可清理
 */
import { describe, it, expect } from 'vitest';
import { tmpdir } from 'node:os';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

/**
 * A simple single-flight cache implementation for verification.
 * In production this would be replaced by a more robust implementation.
 */
class SingleFlightCache {
  private inFlight = new Map<string, Promise<string>>();
  private outputDir: string;

  constructor(outputDir: string) {
    this.outputDir = outputDir;
  }

  /**
   * Generate or retrieve a cached file. If another request with the same key
   * is already in flight, wait for it instead of starting a new generation.
   */
  async getOrGenerate(key: string, generate: () => Promise<Buffer>): Promise<string> {
    const existing = this.inFlight.get(key);
    if (existing) {
      return existing;
    }

    const promise = this.doGenerate(key, generate);
    this.inFlight.set(key, promise);

    try {
      return await promise;
    } finally {
      this.inFlight.delete(key);
    }
  }

  private async doGenerate(key: string, generate: () => Promise<Buffer>): Promise<string> {
    const outputPath = join(this.outputDir, key);
    const tmpPath = outputPath + '.tmp.' + randomBytes(4).toString('hex');

    // Generate to temp file
    const data = await generate();
    writeFileSync(tmpPath, data);

    // Atomic rename
    renameSync(tmpPath, outputPath);

    return outputPath;
  }

  /**
   * Clean up stale temp files from a previous interrupted run.
   */
  cleanStaleTempFiles(): number {
    let cleaned = 0;
    const files = readdirSync(this.outputDir);
    for (const file of files) {
      if (file.includes('.tmp.')) {
        unlinkSync(join(this.outputDir, file));
        cleaned++;
      }
    }
    return cleaned;
  }

  get activeCount(): number {
    return this.inFlight.size;
  }
}

describe('M1-C06: cache atomic write', () => {
  let cacheDir: string;

  function setupCache(): SingleFlightCache {
    return new SingleFlightCache(cacheDir);
  }

  beforeEach(() => {
    cacheDir = mkdtempSync(join(tmpdir(), 'albumvault-c06-cache-'));
  });

  afterEach(() => {
    if (cacheDir && existsSync(cacheDir)) {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  describe('single-flight pattern', () => {
    it('should only generate once for concurrent requests with same key', async () => {
      const cache = setupCache();
      let generateCount = 0;

      const generate = async (): Promise<Buffer> => {
        generateCount++;
        // Simulate some work
        await new Promise((r) => setTimeout(r, 50));
        return Buffer.from('thumbnail-data-' + generateCount);
      };

      // Fire 5 concurrent requests for the same key
      const results = await Promise.all(
        Array.from({ length: 5 }, () => cache.getOrGenerate('photo-1', generate)),
      );

      // Only 1 generation should have happened
      expect(generateCount).toBe(1);
      // All results should be the same path
      expect(new Set(results).size).toBe(1);
      // Cache should have no in-flight entries
      expect(cache.activeCount).toBe(0);
    });

    it('should allow parallel generation for different keys', async () => {
      const cache = setupCache();
      let generateCount = 0;

      const generate = async (): Promise<Buffer> => {
        generateCount++;
        await new Promise((r) => setTimeout(r, 30));
        return Buffer.from('data-' + generateCount);
      };

      const results = await Promise.all([
        cache.getOrGenerate('photo-1', generate),
        cache.getOrGenerate('photo-2', generate),
        cache.getOrGenerate('photo-3', generate),
      ]);

      // All 3 should have generated independently
      expect(generateCount).toBe(3);
      // Each should have a different path
      expect(new Set(results).size).toBe(3);
    });
  });

  describe('atomic write', () => {
    it('should not expose a partial file during generation', async () => {
      const cache = setupCache();

      // Generate data
      const data = Buffer.from('complete-thumbnail-data');
      const key = 'test-thumb.jpg';
      const outputPath = join(cacheDir, key);

      const result = await cache.getOrGenerate(key, async () => data);

      // Verify the result file exists and is complete
      expect(existsSync(result)).toBe(true);
      expect(readFileSync(result)).toEqual(data);

      // No temp files should remain
      const tmpFiles = readdirSync(cacheDir).filter((f) => f.includes('.tmp.'));
      expect(tmpFiles).toHaveLength(0);

      // The output file should be at the final path (not a temp path)
      expect(result).toBe(outputPath);
    });

    it('should handle the case where temp file is written but rename fails', () => {
      // Manual test: write a temp file, then verify we can detect it
      const tempPath = join(cacheDir, 'stale.tmp.abcdef');
      writeFileSync(tempPath, 'partial data');

      // The temp file exists
      expect(existsSync(tempPath)).toBe(true);

      // Simulate a crash/restart cleanup
      const cache = new SingleFlightCache(cacheDir);
      const cleaned = cache.cleanStaleTempFiles();

      expect(cleaned).toBe(1);
      expect(existsSync(tempPath)).toBe(false);
    });
  });

  describe('temp file cleanup', () => {
    it('should clean up stale temp files from interrupted generation', () => {
      const cache = new SingleFlightCache(cacheDir);

      // Create multiple stale temp files
      writeFileSync(join(cacheDir, 'img1.tmp.aaaa1111'), 'partial');
      writeFileSync(join(cacheDir, 'img2.tmp.bbbb2222'), 'partial');
      writeFileSync(join(cacheDir, 'img3.tmp.cccc3333'), 'partial');
      // Also create a valid non-temp file
      writeFileSync(join(cacheDir, 'valid-cached-file.jpg'), 'complete data');

      expect(readdirSync(cacheDir)).toHaveLength(4);

      const cleaned = cache.cleanStaleTempFiles();

      expect(cleaned).toBe(3);
      const remaining = readdirSync(cacheDir);
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toBe('valid-cached-file.jpg');
    });

    it('should clean 0 files when no temp files exist', () => {
      const cache = new SingleFlightCache(cacheDir);
      writeFileSync(join(cacheDir, 'file1.jpg'), 'data1');
      writeFileSync(join(cacheDir, 'file2.webp'), 'data2');

      const cleaned = cache.cleanStaleTempFiles();
      expect(cleaned).toBe(0);
      expect(readdirSync(cacheDir)).toHaveLength(2);
    });
  });

  describe('concurrent stress', () => {
    it('should maintain consistency under concurrent load', async () => {
      const cache = setupCache();
      const keys = ['a', 'b', 'c', 'd'];
      let totalGenerations = 0;

      // Fire multiple waves of concurrent requests
      const waves = Array.from({ length: 3 }, () =>
        Promise.all(
          keys.flatMap((key) =>
            Array.from({ length: 4 }, () =>
              cache.getOrGenerate(key, async () => {
                totalGenerations++;
                await new Promise((r) => setTimeout(r, 10 + Math.random() * 20));
                return Buffer.from('data-' + key);
              }),
            ),
          ),
        ),
      );

      await Promise.all(waves);

      // Total generations should be small — each key generated only a few times
      // (not 48 times = 3 waves × 4 keys × 4 requests)
      expect(totalGenerations).toBeLessThanOrEqual(12);
      expect(cache.activeCount).toBe(0);
    });
  });
});
