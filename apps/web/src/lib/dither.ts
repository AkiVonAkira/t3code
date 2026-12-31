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

/**
 * How dense the dots after a fill are, from `t` 0 right after the fill to 1 at the end of the
 * stretch. Bars, rings and the side panel all use it, so they read as one pattern.
 */
export function ditherFade(t: number): number {
  return 0.8 - 0.6 * Math.min(1, Math.max(0, t));
}

/** A `cols` by `rows` stretch of dots, dense at its start (x = 0) and thinning toward its end. */
export function ditherFadeBar(cols: number, rows: number, cell: number): string {
  return ditherPath(cols, rows, cell, (x) => ditherFade((x + 0.5) / cols));
}

/**
 * Dots along a ring of radius `r` and band `width` around (c, c), on the same straight grid as a
 * bar. Turns run clockwise from the top (0 to 1); cells from `from` to `to` are lit, and the fade
 * runs from `fadeFrom` to `to`. Cells reach a little past the band, for a clip to round them off.
 */
export function ditherArc(
  c: number,
  r: number,
  width: number,
  cell: number,
  from: number,
  to: number,
  fadeFrom = from,
): string {
  const reach = width / 2 + cell;
  const first = Math.max(0, Math.floor((c - r - reach) / cell));
  const last = Math.ceil((c + r + reach) / cell);
  const parts: string[] = [];
  for (let y = first; y < last; y++) {
    for (let x = first; x < last; x++) {
      const dx = (x + 0.5) * cell - c;
      const dy = (y + 0.5) * cell - c;
      if (Math.abs(Math.hypot(dx, dy) - r) > reach) continue;
      let turn = Math.atan2(dx, -dy) / (2 * Math.PI);
      if (turn < 0) turn += 1;
      if (turn - 1 >= from) turn -= 1;
      else if (turn < from) turn += 1;
      if (turn >= to) continue;
      if (ditherLit(x, y, ditherFade((turn - fadeFrom) / (to - fadeFrom)))) {
        parts.push(cellPath(x, y, cell));
      }
    }
  }
  return parts.join("");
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
