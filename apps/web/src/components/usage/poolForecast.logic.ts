import { elapsedShare, type LimitPoolWindow } from "@t3tools/shared/usageLimits";

// A fresh window extrapolated from one busy hour swings wildly, so a rate needs this much history.
const MIN_FORECAST_HISTORY_MS = 12 * 3_600_000;
const MIN_FORECAST_HISTORY_SHARE = 0.05;

export function projectedSpend(window: LimitPoolWindow, now: number, until: number) {
  let rate = 0;
  for (const member of window.members) {
    const reading = member.window;
    const elapsed = elapsedShare(reading, now);
    if (member.unlimited || elapsed === null || elapsed >= 1 || !reading.windowDurationMins)
      return null;
    if (reading.usedPercent === 0) continue;
    const windowMs = reading.windowDurationMins * 60_000;
    const elapsedMs = elapsed * windowMs;
    if (elapsedMs < Math.min(MIN_FORECAST_HISTORY_MS, MIN_FORECAST_HISTORY_SHARE * windowMs))
      return null;
    const share = window.shares.get(member.account.key)!;
    rate += (share * reading.usedPercent) / elapsedMs;
  }
  return rate * (until - now);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const LABEL_GAP = 6;

function zonedClock(at: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((entry) => entry.type === type)?.value ?? 0);
  return {
    day: `${part("year")}-${part("month")}-${part("day")}`,
    hour: part("hour"),
    sinceHour: (part("minute") * 60 + part("second")) * 1000 + (at % 1000),
  };
}

/** The first instant after `at` whose local hour is a multiple of `step` with zero minutes. */
function nextRoundHour(at: number, step: number, timeZone: string): number {
  let next = at - zonedClock(at, timeZone).sinceHour + HOUR;
  while (zonedClock(next, timeZone).hour % step !== 0) next += HOUR;
  return next;
}

/** The local midnight that starts the day after the one `at` falls in. */
function nextMidnight(at: number, timeZone: string): number {
  const today = zonedClock(at, timeZone).day;
  // Daylight saving makes a day 23 or 25 hours, so step by hours and land on the first one past the date line.
  let next = nextRoundHour(at, 1, timeZone);
  while (zonedClock(next, timeZone).day === today) next += HOUR;
  return next;
}

export interface ForecastTick {
  readonly at: number;
  readonly x: number;
  /** A label too close to the left edge to center on its time starts there instead. */
  readonly anchor: "start" | "middle";
}

/**
 * Where the chart's time labels go across `width` from `now` to `until`: each local midnight for
 * spans of two days or more, round hours below that. When neighbours would touch, every second
 * one goes, evenly, until they fit; a label that would run past the right edge goes too.
 */
export function forecastTicks({
  now,
  until,
  width,
  labelWidth,
  timeZone,
}: {
  readonly now: number;
  readonly until: number;
  readonly width: number;
  readonly labelWidth: (at: number, daily: boolean) => number;
  readonly timeZone: string;
}): { readonly daily: boolean; readonly ticks: ReadonlyArray<ForecastTick> } {
  const span = until - now;
  if (span <= 0 || width <= 0) return { daily: true, ticks: [] };
  const daily = span >= 2 * DAY;
  const step = daily ? 24 : ([1, 2, 3, 6, 12].find((hours) => span / (hours * HOUR) <= 12) ?? 12);
  const times: number[] = [];
  for (
    let at = daily ? nextMidnight(now, timeZone) : nextRoundHour(now, step, timeZone);
    at < until;
    at = daily ? nextMidnight(at, timeZone) : nextRoundHour(at, step, timeZone)
  ) {
    times.push(at);
  }
  const placed = times
    .map((at) => {
      const x = (width * (at - now)) / span;
      const size = labelWidth(at, daily);
      const anchor = x < size / 2 ? ("start" as const) : ("middle" as const);
      const start = anchor === "start" ? x : x - size / 2;
      return { at, x, anchor, start, end: start + size };
    })
    .filter(({ end }) => end <= width);
  let kept = placed;
  for (let every = 2; kept.some((tick, i) => i > 0 && touches(kept[i - 1]!, tick)); every *= 2) {
    kept = placed.filter((_, i) => i % every === 0);
  }
  return { daily, ticks: kept.map(({ at, x, anchor }) => ({ at, x, anchor })) };
}

function touches(left: { end: number }, right: { start: number }) {
  return right.start - left.end < LABEL_GAP;
}
