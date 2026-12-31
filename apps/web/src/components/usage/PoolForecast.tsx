import type { TimestampFormat } from "@t3tools/contracts/settings";
import type { LimitPoolWindow } from "@t3tools/shared/usageLimits";
import { T, Var, useGT } from "gt-react";
import { useLayoutEffect, useMemo, useState } from "react";
import { ditherArea } from "~/lib/dither";
import { observeResize } from "~/lib/observeResize";
import { formatShortTimestamp } from "~/timestampFormat";

import { forecastTicks, projectedSpend } from "./poolForecast.logic";

interface ForecastProps {
  readonly window: LimitPoolWindow;
  readonly now: number;
  readonly timestampFormat: TimestampFormat;
}

const CELL = 3;
const CHART_HEIGHT = 100;

function forecast(window: LimitPoolWindow, now: number) {
  const left = window.remainingPercent;
  const refill = window.resets.find((reset) => reset.at > now && reset.restoresPercent > 0)?.at;
  const spend = refill && left > 0 ? projectedSpend(window, now, refill) : null;
  const runsOut =
    refill && spend !== null && spend > left ? now + ((refill - now) * left) / spend : null;
  return { left, refill, spend, runsOut };
}

function stamps(timestampFormat: TimestampFormat) {
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
  const time = (at: number) => formatShortTimestamp(new Date(at).toISOString(), timestampFormat);
  return { weekday, time, stamp: (at: number) => `${weekday.format(at)} ${time(at)}` };
}

/** What is left of the pool, and when it runs out or refills. */
export function PoolForecastSummary({ window, now, timestampFormat }: ForecastProps) {
  const gt = useGT();
  const { left, refill, runsOut } = forecast(window, now);
  const { stamp } = stamps(timestampFormat);
  return (
    <div className="@container/summary mt-1.5 flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
      <div className="shrink-0 whitespace-nowrap">
        <T context="remaining quota in a provider limit window">
          <strong className="text-3xl leading-9 font-semibold tracking-tight text-foreground @max-[20rem]/summary:text-2xl">
            <Var>{left}</Var>%
          </strong>{" "}
          left
        </T>
      </div>
      <div className="ms-auto flex min-w-0 flex-col items-end text-end leading-snug whitespace-nowrap *:max-w-full *:truncate @max-[20rem]/summary:text-2xs">
        {refill && runsOut ? (
          <span className="text-warning-foreground">
            {gt`Runs out ${{ time: stamp(runsOut) }}`}
          </span>
        ) : null}
        <span>
          {refill ? gt`${{ label: window.label }} refill ${{ time: stamp(refill) }}` : window.label}
        </span>
      </div>
    </div>
  );
}

// Average glyph advance of the 9px chart labels; a label is kept only where this much room is free.
const LABEL_CHAR_WIDTH = 5.4;

/** The pool draining at its current rate until the next refill, as wide as the space it gets. */
export function PoolForecastChart({
  window,
  now,
  timestampFormat,
  color,
}: ForecastProps & { readonly color: string }) {
  const { left, refill, spend, runsOut } = forecast(window, now);
  const { weekday, time } = stamps(timestampFormat);
  const [chart, setChart] = useState<SVGSVGElement | null>(null);
  const [width, setWidth] = useState(291);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- draws one dither cell per 3px of the chart's measured DOM width
  useLayoutEffect(() => {
    if (!chart) return;
    const measure = () => setWidth(Math.max(CELL * 20, Math.round(chart.clientWidth)));
    measure();
    return observeResize(chart, measure);
  }, [chart]);
  if (!refill || left <= 0) return null;
  // Same height as the chart, so the bars below line up with the cards that have one.
  if (spend === null) {
    return (
      <div className="grid h-25 place-items-center text-2xs text-muted-foreground">
        <T>Not enough history to forecast yet</T>
      </div>
    );
  }
  // A pool that runs out before its refill would fall to zero in the first pixels of a long axis,
  // so the axis ends a little after it runs out.
  const end = runsOut === null ? refill : Math.min(refill, now + (runsOut - now) * 1.25);
  const shownSpend = (spend * (end - now)) / (refill - now);
  const label = (at: number, daily: boolean) => (daily ? weekday.format(at) : time(at));
  const { daily, ticks } = forecastTicks({
    now,
    until: end,
    width,
    labelWidth: (at, isDaily) => label(at, isDaily).length * LABEL_CHAR_WIDTH,
    timeZone: weekday.resolvedOptions().timeZone,
  });
  return (
    <svg
      ref={setChart}
      aria-hidden="true"
      viewBox={`0 0 ${width} ${CHART_HEIGHT}`}
      className="block h-25 w-full text-xs text-muted-foreground tabular-nums"
      fontSize="9"
    >
      <ForecastArea
        left={left}
        spend={shownSpend}
        columns={Math.floor(width / CELL)}
        color={color}
      />
      <line
        x1=".5"
        x2=".5"
        y2="84"
        className="stroke-foreground"
        strokeDasharray="2 3"
        opacity=".6"
      />
      <text x="4" y="10" className="fill-foreground uppercase">
        <T>Now</T>
      </text>
      {ticks.map(({ at, x, anchor }) => (
        <text key={at} x={x} y="96" textAnchor={anchor} className="fill-muted-foreground">
          {label(at, daily)}
        </text>
      ))}
    </svg>
  );
}

function ForecastArea({
  left,
  spend,
  columns,
  color,
}: {
  readonly left: number;
  readonly spend: number;
  readonly columns: number;
  readonly color: string;
}) {
  // oxlint-disable-next-line t3code/no-manual-memo -- Keep SVG paths stable across account hover updates even in builds without the React compiler.
  const paths = useMemo(
    () =>
      ditherArea(
        Array.from({ length: columns }, (_, x) => (left - (spend * x) / (columns - 1)) / 100),
        28,
        CELL,
        0,
      ),
    [left, spend, columns],
  );
  return (
    <>
      <path d={paths.future} style={{ fill: color }} opacity=".35" />
      <path d={paths.edge} style={{ fill: color }} />
    </>
  );
}
