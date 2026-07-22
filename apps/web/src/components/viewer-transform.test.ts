import { describe, expect, it } from 'vitest';
import { panViewer, resetViewerTransform, zoomViewerAt } from './viewer-transform.js';

describe('viewer transform', () => {
  it('keeps the pointer content stable while zooming and never goes below default scale', () => {
    const zoomed = zoomViewerAt(resetViewerTransform(), 2, { x: 100, y: 80 });
    expect(zoomed).toEqual({ scale: 2, x: -100, y: -80 });
    expect(zoomViewerAt(zoomed, 0.01, { x: -50, y: 30 })).toEqual({
      scale: 1,
      x: 0,
      y: 0,
    });
  });

  it('adds drag movement without changing scale', () => {
    expect(panViewer({ scale: 2, x: 4, y: -3 }, { x: 10, y: 5 })).toEqual({
      scale: 2,
      x: 14,
      y: 2,
    });
  });
});
