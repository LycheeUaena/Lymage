/**
 * M1-C02: 高分辨率图片验证
 *
 * 验证目标：
 * - 20-50 MP 图片生成 480 px 缩略图
 * - 无异常内存增长或进程崩溃
 * - 多张大图顺序处理时内存稳定
 */
import { describe, it, expect } from 'vitest';
import sharp from 'sharp';

/**
 * Create a synthetic single-color image at the given dimensions.
 * Uses JPEG output to keep memory overhead low while matching real-world pixel counts.
 */
async function createLargeImage(width: number, height: number): Promise<Buffer> {
  // Create via raw pixel buffer — sharp uses efficient streaming internally
  // We create a single-row buffer and ask sharp to extend it (much less memory)
  const channels = 3; // RGB
  const row = Buffer.alloc(width * channels);
  for (let x = 0; x < width; x++) {
    const offset = x * channels;
    // Simple colored pattern — each row is generated fresh
    row[offset] = Math.floor((x / width) * 200) + 30; // R gradient
    row[offset + 1] = 80; // G fixed
    row[offset + 2] = Math.floor((x / width) * 100) + 80; // B gradient
  }

  return sharp(row, {
    raw: {
      width,
      height: 1,
      channels,
    },
  })
    .resize(width, height, {
      fit: 'fill',
      kernel: 'nearest', // Simple pixel replication, very fast
    })
    .jpeg({ quality: 30 })
    .toBuffer();
}

function getMemoryMB(): number {
  const usage = process.memoryUsage();
  return Math.round(usage.rss / (1024 * 1024));
}

describe('M1-C02: high-resolution image verification', () => {
  describe('20 MP image (~5472×3648)', () => {
    it('should generate a 20 MP synthetic image', async () => {
      const buffer = await createLargeImage(5472, 3648);
      const meta = await sharp(buffer).metadata();
      expect(meta.width).toBe(5472);
      expect(meta.height).toBe(3648);
      expect(meta.format).toBe('jpeg');
    }, 30000);

    it('should generate 480px thumbnail from 20 MP within reasonable time', async () => {
      const buffer = await createLargeImage(5472, 3648);
      const start = Date.now();
      const thumbnail = await sharp(buffer)
        .resize(480, 480, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer();
      const elapsed = Date.now() - start;
      const meta = await sharp(thumbnail).metadata();
      expect(meta.width).toBe(480);
      expect(meta.height).toBe(320); // 5472×3648 → 480×320
      // Should complete within 10 seconds
      expect(elapsed).toBeLessThan(10000);
    }, 30000);
  });

  describe('50 MP image (~10000×5000)', () => {
    it('should generate a 50 MP synthetic image', async () => {
      const buffer = await createLargeImage(10000, 5000);
      const meta = await sharp(buffer).metadata();
      expect(meta.width).toBe(10000);
      expect(meta.height).toBe(5000);
    }, 60000);

    it('should generate 480px thumbnail from 50 MP without crashing', async () => {
      const buffer = await createLargeImage(10000, 5000);
      const thumbnail = await sharp(buffer)
        .resize(480, 480, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer();
      const meta = await sharp(thumbnail).metadata();
      // 10000×5000 → 480×240
      expect(meta.width).toBe(480);
      expect(meta.height).toBe(240);
      expect(meta.format).toBe('jpeg');
    }, 60000);

    it('should handle 50 MP with multiple output formats', async () => {
      const buffer = await createLargeImage(10000, 5000);
      // Verify PNG output works too
      const thumbnail = await sharp(buffer)
        .resize(480, 480, { fit: 'inside', withoutEnlargement: true })
        .png({ compressionLevel: 1 })
        .toBuffer();
      const meta = await sharp(thumbnail).metadata();
      expect(meta.width).toBe(480);
      expect(meta.format).toBe('png');
    }, 60000);
  });

  describe('memory observation', () => {
    it('should log memory before and after processing large images', async () => {
      const beforeMB = getMemoryMB();
      console.log('[C02] Memory before large image processing:', beforeMB, 'MB');

      // Process a 20 MP image
      const buffer = await createLargeImage(5472, 3648);
      const thumbnail = await sharp(buffer)
        .resize(480, 480, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer();

      const afterMB = getMemoryMB();
      console.log('[C02] Memory after processing:', afterMB, 'MB');
      console.log('[C02] Memory delta:', afterMB - beforeMB, 'MB');

      // Verify we got valid output
      const meta = await sharp(thumbnail).metadata();
      expect(meta.width).toBe(480);
      expect(meta.format).toBe('jpeg');

      // No hard assertion on memory — just observing
      // On a healthy system, the delta should be reasonable (< 500 MB)
      expect(afterMB - beforeMB).toBeLessThan(500);
    }, 30000);
  });

  describe('pipeline backpressure', () => {
    it('should process multiple large images sequentially without memory growth', async () => {
      const initialMB = getMemoryMB();
      console.log('[C02] Initial memory:', initialMB, 'MB');

      const peaks: number[] = [];

      // Process 3 medium-large images (12 MP each) sequentially
      for (let i = 0; i < 3; i++) {
        const buffer = await createLargeImage(4000, 3000);
        await sharp(buffer)
          .resize(480, 480, { fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 80 })
          .toBuffer();
        peaks.push(getMemoryMB());
        console.log('[C02] After image', i + 1, 'memory:', peaks[peaks.length - 1]!, 'MB');
      }

      const finalMB = getMemoryMB();
      console.log('[C02] Final memory:', finalMB, 'MB');
      console.log('[C02] Memory growth over 3 images:', finalMB - initialMB, 'MB');

      // Memory should not grow unbounded — delta should be < 300 MB
      expect(finalMB - initialMB).toBeLessThan(300);
    }, 60000);
  });
});
