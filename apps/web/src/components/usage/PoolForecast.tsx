import type { TimestampFormat } from "@t3tools/contracts/settings";
import type { LimitPoolWindow } from "@t3tools/shared/usageLimits";
import { T, Var, useGT } from "gt-react";
import { useLayoutEffect, useMemo, useState } from "react";
import { ditherArea } from "~/lib/dither";
import { observeResize } from "~/lib/observeResize";
import { formatShortTimestamp } from "~/timestampFormat";

import { projectedSpend } from "./poolForecast.logic";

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
    <div className="mt-1.5 text-xs text-muted-foreground tabular-nums">
      <div className="mb-0.5">
        <T context="remaining quota in a provider limit window">
          <strong className="text-3xl leading-9 font-semibold tracking-tight text-foreground">
            <Var>{left}</Var>%
          </strong>{" "}
          left
        </T>
      </div>
      {refill ? (
        <div className={runsOut ? "text-warning-foreground" : undefined}>
          {runsOut ? gt`Runs out ${{ time: stamp(runsOut) }}` + " · " : null}
          {gt`${{ label: window.label }} refill ${{ time: stamp(refill) }}`}
        </div>
      ) : (
        <span>{window.label}</span>
      )}
    </div>
  );
}

/** The pool draining at its current rate until the next refill, as wide as the space it gets. */
export function PoolForecastChart({ window, now, timestampFormat }: ForecastProps) {
  const { left, refill, spend } = forecast(window, now);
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
  if (spend === null || !refill) return null;
  const days = (refill - now) / 86_400_000;
  const intervals = days < 2 ? 2 : Math.min(5, Math.floor(days));
  return (
    <svg
      ref={setChart}
      aria-hidden="true"
      viewBox={`0 0 ${width} ${CHART_HEIGHT}`}
      className="block h-25 w-full text-xs text-muted-foreground tabular-nums"
      fontSize="9"
    >
      <ForecastArea left={left} spend={spend} columns={Math.floor(width / CELL)} />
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
      {Array.from({ length: intervals + 1 }, (_, i) => {
        const at = now + ((refill - now) * i) / intervals;
        return (
          <text
            key={at}
            x={(width * i) / intervals}
            y="96"
            textAnchor={i === 0 ? "start" : i === intervals ? "end" : "middle"}
            className="fill-muted-foreground"
          >
            {days < 2 ? time(at) : weekday.format(at)}
          </text>
        );
      })}
    </svg>
  );
}

function ForecastArea({
  left,
  spend,
  columns,
}: {
  readonly left: number;
  readonly spend: number;
  readonly columns: number;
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
      <path d={paths.future} className="fill-primary" opacity=".35" />
      <path d={paths.edge} className="fill-primary" />
    </>
  );
}
