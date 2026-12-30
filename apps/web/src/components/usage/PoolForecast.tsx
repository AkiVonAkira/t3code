import type { TimestampFormat } from "@t3tools/contracts/settings";
import { elapsedShare, type LimitPoolWindow } from "@t3tools/shared/usageLimits";
import { T, Var, useGT } from "gt-react";
import { useMemo } from "react";
import { ditherArea } from "~/lib/dither";
import { formatShortTimestamp } from "~/timestampFormat";

function projectedSpend(window: LimitPoolWindow, now: number, until: number) {
  let elapsedMs = 0;
  let spent = 0;
  for (const member of window.members) {
    const reading = member.window;
    const elapsed = elapsedShare(reading, now);
    if (member.unlimited || elapsed === null || elapsed >= 1 || !reading.windowDurationMins)
      return null;
    const share = window.shares.get(member.account.key)!;
    elapsedMs += share * elapsed * reading.windowDurationMins * 60_000;
    spent += share * reading.usedPercent;
  }
  return elapsedMs > 0 ? (spent * (until - now)) / elapsedMs : null;
}

export function PoolForecast({
  window,
  now,
  timestampFormat,
}: {
  readonly window: LimitPoolWindow;
  readonly now: number;
  readonly timestampFormat: TimestampFormat;
}) {
  const gt = useGT();
  const left = window.remainingPercent;
  const refill = window.resets.find((reset) => reset.at > now && reset.restoresPercent > 0)?.at;
  const spend = refill && left > 0 ? projectedSpend(window, now, refill) : null;
  const runsOut =
    refill && spend !== null && spend > left ? now + ((refill - now) * left) / spend : null;
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
  const time = (at: number) => formatShortTimestamp(new Date(at).toISOString(), timestampFormat);
  const stamp = (at: number) => `${weekday.format(at)} ${time(at)}`;
  const days = refill ? (refill - now) / 86_400_000 : 0;
  const intervals = days < 2 ? 2 : Math.min(5, Math.floor(days));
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
      {spend !== null && refill ? (
        <svg
          aria-hidden="true"
          viewBox="0 0 291 100"
          className="mt-2 block max-h-28 w-full"
          fontSize="9"
        >
          <ForecastArea left={left} spend={spend} />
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
                x={(291 * i) / intervals}
                y="96"
                textAnchor={i === 0 ? "start" : i === intervals ? "end" : "middle"}
                className="fill-muted-foreground"
              >
                {days < 2 ? time(at) : weekday.format(at)}
              </text>
            );
          })}
        </svg>
      ) : null}
    </div>
  );
}

function ForecastArea({ left, spend }: { readonly left: number; readonly spend: number }) {
  // oxlint-disable-next-line t3code/no-manual-memo -- Keep SVG paths stable across account hover updates even in builds without the React compiler.
  const paths = useMemo(
    () =>
      ditherArea(
        Array.from({ length: 97 }, (_, x) => (left - (spend * x) / 96) / 100),
        28,
        3,
        0,
      ),
    [left, spend],
  );
  return (
    <>
      <path d={paths.future} className="fill-primary" opacity=".35" />
      <path d={paths.edge} className="fill-primary" />
    </>
  );
}
