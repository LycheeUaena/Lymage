import { describe, expect, it } from 'vitest';
import { justifiedRows } from './justified-layout.js';

describe('justifiedRows', () => {
  it('fills complete rows while preserving item order and equal row heights', () => {
    const rows = justifiedRows(
      [{ aspectRatio: 1 }, { aspectRatio: 2 }, { aspectRatio: 1 }, { aspectRatio: 1 }],
      800,
      { targetHeight: 200, gap: 10 },
    );

    expect(rows).toHaveLength(2);
    expect(rows[0]?.items.map(({ width }) => Math.round(width))).toEqual([195, 390, 195]);
    expect(rows[0]?.items.every((item) => item.height === rows[0]?.height)).toBe(true);
    expect(rows[1]?.items).toEqual([{ width: 200, height: 200 }]);
  });

  it('uses a fallback ratio for invalid dimensions and returns one item per row on narrow screens', () => {
    const rows = justifiedRows([{ aspectRatio: 0 }, { aspectRatio: Number.NaN }], 320, {
      targetHeight: 200,
      gap: 8,
      singleColumn: true,
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]?.items[0]).toEqual({ width: 320, height: 240 });
  });
});
