export interface JustifiedInput {
  aspectRatio: number;
}

export interface JustifiedItem {
  width: number;
  height: number;
}

export interface JustifiedRow {
  height: number;
  items: JustifiedItem[];
}

export function justifiedRows(
  items: readonly JustifiedInput[],
  containerWidth: number,
  options: {
    targetHeight?: number;
    gap?: number;
    fallbackRatio?: number;
    singleColumn?: boolean;
  } = {},
): JustifiedRow[] {
  const width = Math.max(1, containerWidth);
  const targetHeight = options.targetHeight ?? 220;
  const gap = Math.max(0, options.gap ?? 12);
  const fallbackRatio = options.fallbackRatio ?? 4 / 3;
  const ratios = items.map((item) =>
    Number.isFinite(item.aspectRatio) && item.aspectRatio > 0 ? item.aspectRatio : fallbackRatio,
  );
  if (options.singleColumn) {
    return ratios.map((ratio) => ({
      height: width / ratio,
      items: [{ width, height: width / ratio }],
    }));
  }
  const rows: JustifiedRow[] = [];
  let start = 0;

  while (start < ratios.length) {
    let end = start;
    let ratioSum = 0;
    while (end < ratios.length) {
      ratioSum += ratios[end]!;
      const rowWidth = ratioSum * targetHeight + Math.max(0, end - start) * gap;
      end += 1;
      if (rowWidth >= width) break;
    }
    const complete = end < ratios.length || ratioSum * targetHeight + (end - start - 1) * gap >= width;
    const height = complete ? (width - (end - start - 1) * gap) / ratioSum : targetHeight;
    rows.push({
      height,
      items: ratios.slice(start, end).map((ratio) => ({ width: ratio * height, height })),
    });
    start = end;
  }
  return rows;
}
