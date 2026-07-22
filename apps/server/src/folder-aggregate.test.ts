import { describe, expect, it } from 'vitest';
import { calculateFolderAggregate } from './folder-aggregate.js';

describe('calculateFolderAggregate', () => {
  it('ignores stale counts and covers from children without visible media', () => {
    expect(
      calculateFolderAggregate(
        true,
        [{ id: 10, mediaType: 'video' }],
        [
          {
            imageCount: 99,
            videoCount: 88,
            mediaCount: 0,
            coverMediaId: 777,
            coverMediaType: 'image',
          },
        ],
      ),
    ).toEqual({
      directImageCount: 0,
      directVideoCount: 1,
      directMediaCount: 1,
      imageCount: 0,
      videoCount: 1,
      mediaCount: 1,
      childFolderCount: 0,
      coverMediaId: 10,
      coverMediaType: 'video',
    });
  });

  it('uses the ordered inputs for the four-level cover priority', () => {
    const children = [
      {
        imageCount: 0,
        videoCount: 1,
        mediaCount: 1,
        coverMediaId: 40,
        coverMediaType: 'video' as const,
      },
      {
        imageCount: 1,
        videoCount: 0,
        mediaCount: 1,
        coverMediaId: 20,
        coverMediaType: 'image' as const,
      },
      {
        imageCount: 1,
        videoCount: 0,
        mediaCount: 1,
        coverMediaId: 21,
        coverMediaType: 'image' as const,
      },
    ];

    expect(
      calculateFolderAggregate(
        true,
        [
          { id: 10, mediaType: 'image' },
          { id: 30, mediaType: 'video' },
        ],
        children,
      ).coverMediaId,
    ).toBe(10);
    expect(
      calculateFolderAggregate(true, [{ id: 30, mediaType: 'video' }], children).coverMediaId,
    ).toBe(20);
    expect(
      calculateFolderAggregate(true, [{ id: 30, mediaType: 'video' }], [children[0]!]).coverMediaId,
    ).toBe(30);
    expect(calculateFolderAggregate(true, [], [children[0]!]).coverMediaId).toBe(40);
  });

  it('selects the first same-priority cover without sorting inside the helper', () => {
    expect(
      calculateFolderAggregate(
        true,
        [
          { id: 2, mediaType: 'image' },
          { id: 1, mediaType: 'image' },
        ],
        [],
      ).coverMediaId,
    ).toBe(2);
  });
});
