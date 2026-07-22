export interface ViewerTransform {
  scale: number;
  x: number;
  y: number;
}

export function resetViewerTransform(): ViewerTransform {
  return { scale: 1, x: 0, y: 0 };
}

export function zoomViewerAt(
  current: ViewerTransform,
  factor: number,
  point: { x: number; y: number },
  maxScale = 6,
): ViewerTransform {
  const scale = Math.min(maxScale, Math.max(1, current.scale * factor));
  if (scale === 1) return resetViewerTransform();
  const ratio = scale / current.scale;
  return {
    scale,
    x: point.x - (point.x - current.x) * ratio,
    y: point.y - (point.y - current.y) * ratio,
  };
}

export function panViewer(
  current: ViewerTransform,
  delta: { x: number; y: number },
): ViewerTransform {
  return { ...current, x: current.x + delta.x, y: current.y + delta.y };
}
