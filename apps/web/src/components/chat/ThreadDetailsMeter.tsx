import type { ReactNode } from "react";

import { ditherFadeBar } from "../../lib/dither";
import { cn } from "../../lib/utils";

export type UsageTone = "error" | "warning" | null;

const CELL = 2;
const COLUMNS = 55;
const ROWS = 4;

const trackPaths: string[] = [];
/** The bar has only `COLUMNS + 1` drawings, so every bar shares them. */
function trackPath(filled: number) {
  return (trackPaths[filled] ??= ditherFadeBar(COLUMNS - filled, ROWS, CELL));
}

function ThreadDetailsBar({
  fill,
  tone,
  tick,
}: {
  readonly fill: number;
  readonly tone: UsageTone;
  readonly tick: number | null;
}) {
  const width = COLUMNS * CELL;
  const height = ROWS * CELL;
  const share = Math.min(100, Math.max(0, fill)) / 100;
  const filled = share === 0 ? 0 : Math.max(1, Math.round(COLUMNS * share));
  return (
    <svg
      aria-hidden
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={cn(
        "shrink-0 overflow-visible rtl:-scale-x-100",
        tone === "error" ? "text-error" : tone === "warning" ? "text-warning" : "text-primary",
      )}
    >
      <path
        d={trackPath(filled)}
        transform={`translate(${filled * CELL} 0)`}
        fill="currentColor"
        opacity={0.45}
      />
      {filled > 0 ? (
        <rect width={filled * CELL} height={height} rx={1} fill="currentColor" />
      ) : null}
      {tick !== null ? (
        <rect
          x={Math.min(width - 1, Math.max(0, (tick / 100) * width - 0.5))}
          y={-2}
          width={1}
          height={height + 4}
          className="fill-foreground/75"
        />
      ) : null}
    </svg>
  );
}

export const usageToneTextColor = (tone: UsageTone) =>
  tone === "error"
    ? "text-error-foreground"
    : tone === "warning"
      ? "text-warning-foreground"
      : null;

/** One limit or gauge: an icon in the card's icon column, a label, a dotted bar and its value. */
export function ThreadDetailsMeter({
  icon,
  label,
  fill,
  tone,
  tick = null,
  value,
}: {
  readonly icon: ReactNode;
  readonly label: ReactNode;
  /** Bar fill from 0 to 100. Null leaves the bar out and lets the value take its place. */
  readonly fill: number | null;
  readonly tone: UsageTone;
  /** A marker on the bar, from 0 to 100. */
  readonly tick?: number | null;
  readonly value: ReactNode;
}) {
  return (
    <>
      {icon}
      <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate">{label}</span>
      {fill !== null ? <ThreadDetailsBar fill={fill} tone={tone} tick={tick} /> : null}
      <span
        className={cn(
          "flex shrink-0 items-center justify-end gap-0.5 text-xs whitespace-nowrap tabular-nums",
          fill !== null && "min-w-9",
          usageToneTextColor(tone) ?? (fill === null ? "font-normal text-muted-foreground" : null),
        )}
      >
        {value}
      </span>
    </>
  );
}
