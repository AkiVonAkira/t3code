/**
 * Ordered dithering on a cell grid, drawn as one SVG path so a chart is a single static element.
 * Framework-free and clock-free: cpaxi-panel keeps a copy of this file, so change both together.
 */

const BAYER_4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5] as const;

/** Whether the cell at (x, y) is lit at `density` (0 to 1) under a 4x4 Bayer matrix. */
export function ditherLit(x: number, y: number, density: number): boolean {
  const threshold = (BAYER_4[(y & 3) * 4 + (x & 3)]! + 0.5) / 16;
  return density > threshold;
}

function cellPath(x: number, y: number, cell: number): string {
  return `M${x * cell} ${y * cell}h${cell}v${cell}h-${cell}z`;
}

/**
 * The lit cells of a `cols` by `rows` grid as SVG path data, with `density(x, y)` per cell.
 * Cells are `cell` units square; the path's box is `cols * cell` by `rows * cell`.
 */
export function ditherPath(
  cols: number,
  rows: number,
  cell: number,
  density: (x: number, y: number) => number,
): string {
  const parts: string[] = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (ditherLit(x, y, density(x, y))) parts.push(cellPath(x, y, cell));
    }
  }
  return parts.join("");
}

/** The empty part of a bar: cells past `fill` (0 to 1) lit at `trackDensity`. */
export function ditherBarTrack(
  cols: number,
  rows: number,
  cell: number,
  fill: number,
  trackDensity = 0.22,
): string {
  const filled = Math.round(cols * Math.min(1, Math.max(0, fill)));
  return ditherPath(cols, rows, cell, (x) => (x < filled ? 0 : trackDensity));
}

export interface DitherAreaPaths {
  /** The top cell of every column, drawn solid so the line reads. */
  readonly edge: string;
  /** Cells under the edge before `splitColumn`. */
  readonly past: string;
  /** Cells under the edge from `splitColumn` on, such as a forecast. */
  readonly future: string;
}

/**
 * An area chart: `heights[x]` (0 to 1) per column, dense under the edge and thinning toward the
 * floor. Columns from `splitColumn` on go to `future`.
 */
export function ditherArea(
  heights: readonly number[],
  rows: number,
  cell: number,
  splitColumn = heights.length,
): DitherAreaPaths {
  const edge: string[] = [];
  const past: string[] = [];
  const future: string[] = [];
  heights.forEach((height, x) => {
    const top = Math.round(rows * (1 - Math.min(1, Math.max(0, height))));
    if (top >= rows) return;
    edge.push(cellPath(x, top, cell));
    const span = Math.max(1, rows - top);
    for (let y = top + 1; y < rows; y++) {
      if (!ditherLit(x, y, 0.9 - ((y - top) / span) * 0.75)) continue;
      (x < splitColumn ? past : future).push(cellPath(x, y, cell));
    }
  });
  return { edge: edge.join(""), past: past.join(""), future: future.join("") };
}
