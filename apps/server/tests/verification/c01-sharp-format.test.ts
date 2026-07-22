/**
 * M1-C01: sharp 安装与格式验证
 *
 * 验证目标：
 * - Windows 可处理 JPEG、PNG、WebP
 * - 损坏图片返回受控错误
 * - 480px 缩略图保持比例、不放大小图、EXIF 方向、输出 sRGB
 */
import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { tmpdir } from 'node:os';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

function createTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'albumvault-c01-'));
}

// Helper: create a simple raw RGBA buffer with a colored rectangle
function createTestImage(width: number, height: number): Buffer {
  const channels = 3; // RGB
  const buf = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * channels;
      // Create a gradient pattern
      buf[offset] = Math.floor((x / width) * 255); // R
      buf[offset + 1] = Math.floor((y / height) * 255); // G
      buf[offset + 2] = 128; // B
    }
  }
  return sharp(buf, { raw: { width, height, channels } }).jpeg({ quality: 90 }).toBuffer();
}

describe('M1-C01: sharp installation & format verification', () => {
  describe('sharp imports successfully', () => {
    it('should have a function type', () => {
      expect(typeof sharp).toBe('function');
    });

    it('should report supported formats', () => {
      expect(sharp.format).toBeDefined();
      // JPEG, PNG, WebP should all be supported
      expect(sharp.format.jpeg).toBeDefined();
      expect(sharp.format.png).toBeDefined();
      expect(sharp.format.webp).toBeDefined();
    });

    it('should report sharp/libvips versions', () => {
      expect(sharp.versions).toBeDefined();
      expect(typeof sharp.versions.sharp).toBe('string');
      expect(typeof sharp.versions.vips).toBe('string');
    });
  });

  describe('JPEG processing', () => {
    it('should create a JPEG and read back dimensions', async () => {
      const jpegBuffer = await createTestImage(200, 150);
      const metadata = await sharp(jpegBuffer).metadata();
      expect(metadata.format).toBe('jpeg');
      expect(metadata.width).toBe(200);
      expect(metadata.height).toBe(150);
    });

    it('should process an existing JPEG', async () => {
      const input = await createTestImage(640, 480);
      const output = await sharp(input).resize(320, 240).jpeg({ quality: 85 }).toBuffer();
      const meta = await sharp(output).metadata();
      expect(meta.width).toBe(320);
      expect(meta.height).toBe(240);
    });
  });

  describe('PNG processing', () => {
    it('should create and process PNG with transparency', async () => {
      const channels = 4; // RGBA
      const width = 100;
      const height = 100;
      const buf = Buffer.alloc(width * height * channels);
      // Semi-transparent green pixels
      for (let i = 0; i < buf.length; i += channels) {
        buf[i] = 0; // R
        buf[i + 1] = 255; // G
        buf[i + 2] = 0; // B
        buf[i + 3] = 128; // A (50% transparent)
      }
      const pngBuffer = await sharp(buf, { raw: { width, height, channels } }).png().toBuffer();
      const metadata = await sharp(pngBuffer).metadata();
      expect(metadata.format).toBe('png');
      expect(metadata.width).toBe(width);
      expect(metadata.height).toBe(height);
      expect(metadata.hasAlpha).toBe(true);
    });
  });

  describe('WebP processing', () => {
    it('should create and process WebP', async () => {
      const input = await createTestImage(320, 240);
      const webpBuffer = await sharp(input).webp({ quality: 80 }).toBuffer();
      const metadata = await sharp(webpBuffer).metadata();
      expect(metadata.format).toBe('webp');
      expect(metadata.width).toBe(320);
      expect(metadata.height).toBe(240);
    });
  });

  describe('thumbnail generation', () => {
    it('should generate 480px wide thumbnail preserving aspect ratio', async () => {
      const input = await createTestImage(1200, 800);
      const thumbnail = await sharp(input)
        .resize(480, 480, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer();
      const meta = await sharp(thumbnail).metadata();
      expect(meta.width).toBe(480);
      expect(meta.height).toBe(320); // 800 * (480/1200)
      expect(meta.format).toBe('jpeg');
    });

    it('should generate 480px tall thumbnail for portrait images', async () => {
      const input = await createTestImage(800, 1200);
      const thumbnail = await sharp(input)
        .resize(480, 480, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer();
      const meta = await sharp(thumbnail).metadata();
      expect(meta.width).toBe(320);
      expect(meta.height).toBe(480);
    });

    it('should output sRGB colorspace for thumbnails', async () => {
      const input = await createTestImage(640, 480);
      const thumbnail = await sharp(input)
        .resize(480, 480, { fit: 'inside' })
        .jpeg({ quality: 80 })
        .toBuffer();
      const meta = await sharp(thumbnail).metadata();
      // JPEG from sharp defaults to srgb
      expect(meta.space).toBe('srgb');
    });
  });

  describe('corrupted image handling', () => {
    it('should throw a controlled error for completely random bytes', async () => {
      const corrupted = randomBytes(1024);
      await expect(sharp(corrupted).metadata()).rejects.toThrow();
    });

    it('should throw when trying to decode random bytes', async () => {
      const corrupted = randomBytes(64);
      await expect(sharp(corrupted).toBuffer()).rejects.toThrow();
    });

    it('should throw for an undersized buffer pretending to be an image', async () => {
      // Just a tiny header prefix — not enough data to be any format
      const junk = Buffer.from([0xff, 0xd8, 0x00, 0x00]); // JPEG SOI marker only
      await expect(sharp(junk).metadata()).rejects.toThrow();
    });

    it('should not crash the process on corrupted input', async () => {
      // This should throw but not segfault or crash
      let caught = false;
      try {
        await sharp(randomBytes(64)).toBuffer();
      } catch {
        caught = true;
      }
      expect(caught).toBe(true);
    });
  });

  describe('small image handling', () => {
    it('should NOT upscale images smaller than 480px', async () => {
      // Create a 100x100 image
      const input = await createTestImage(100, 100);
      const thumbnail = await sharp(input)
        .resize(480, 480, { fit: 'inside', withoutEnlargement: true })
        .jpeg()
        .toBuffer();
      const meta = await sharp(thumbnail).metadata();
      expect(meta.width).toBeLessThanOrEqual(100);
      expect(meta.height).toBeLessThanOrEqual(100);
    });

    it('should upscale if withoutEnlargement is false (control)', async () => {
      const input = await createTestImage(100, 100);
      const thumbnail = await sharp(input)
        .resize(480, 480, { fit: 'inside', withoutEnlargement: false })
        .jpeg()
        .toBuffer();
      const meta = await sharp(thumbnail).metadata();
      // withoutEnlargement: false allows upscaling, so 100px → 480px
      expect(meta.width).toBe(480);
      expect(meta.height).toBe(480);
    });
  });
});
