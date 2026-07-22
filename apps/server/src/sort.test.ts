import { describe, expect, it } from 'vitest';
import { classifyMediaFile, IMAGE_EXTENSIONS, isImageFile, VIDEO_EXTENSIONS } from './sort.js';

describe('media file classification', () => {
  it('exports the supported video extensions', () => {
    expect([...VIDEO_EXTENSIONS]).toEqual([
      '.mp4',
      '.mov',
      '.m4v',
      '.mkv',
      '.avi',
      '.webm',
      '.wmv',
      '.flv',
      '.mpeg',
      '.mpg',
      '.ts',
      '.m2ts',
    ]);
    expect(IMAGE_EXTENSIONS.has('.jpg')).toBe(true);
  });

  it('classifies images regardless of the video scanning setting', () => {
    expect(classifyMediaFile('cover.JPG', false)).toBe('image');
    expect(classifyMediaFile('cover.HeIf', true)).toBe('image');
    expect(isImageFile('cover.JPG')).toBe(true);
  });

  it('classifies videos case-insensitively only when video scanning is enabled', () => {
    expect(classifyMediaFile('clip.MP4', true)).toBe('video');
    expect(classifyMediaFile('archive.M2Ts', true)).toBe('video');
    expect(classifyMediaFile('clip.MP4', false)).toBeNull();
    expect(classifyMediaFile('notes.txt', true)).toBeNull();
  });
});
