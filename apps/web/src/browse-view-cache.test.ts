import { describe, expect, it } from 'vitest';
import { createBrowseViewCache } from './browse-view-cache.js';

describe('browse view cache', () => {
  it('restores a previously visited route immediately without sharing mutable arrays', () => {
    const cache = createBrowseViewCache<{ folderId: number; children: number[] }>();
    const original = { folderId: 10, children: [11, 12] };

    cache.write('/browse/3/folder/10', original);
    original.children.push(13);

    const restored = cache.read('/browse/3/folder/10');
    expect(restored).toEqual({ folderId: 10, children: [11, 12] });
    restored?.children.push(14);
    expect(cache.read('/browse/3/folder/10')).toEqual({ folderId: 10, children: [11, 12] });
  });

  it('can invalidate stale snapshots after a destructive operation', () => {
    const cache = createBrowseViewCache<{ items: number[] }>();
    cache.write('/browse/3', { items: [1] });
    cache.write('/browse/3/folder/1', { items: [2] });

    cache.clear();

    expect(cache.read('/browse/3')).toBeUndefined();
    expect(cache.read('/browse/3/folder/1')).toBeUndefined();
  });
});
