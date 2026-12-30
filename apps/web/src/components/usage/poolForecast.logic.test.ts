import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { collectLimitPools } from "@t3tools/shared/usageLimits";
import { expect, it } from "vite-plus/test";
import { forecastTicks, projectedSpend } from "./poolForecast.logic";

const hour = 3_600_000;
const day = 24 * hour;
const now = Date.parse("2026-01-01T00:00:00Z");

function weekly(plan: string, elapsed: number, usedPercent: number) {
  return {
    key: plan,
    driver: ProviderDriverKind.make("claudeAgent"),
    plan,
    displayName: null,
    email: undefined,
    accentColor: undefined,
    environments: [],
    sourceLabel: null,
    redeem: null,
    limits: {
      checkedAt: new Date(now).toISOString(),
      windows: [
        {
          id: "seven_day",
          label: "Weekly",
          kind: "weekly" as const,
          usedPercent,
          windowDurationMins: 7 * 24 * 60,
          resetsAt: new Date(now + 7 * day - elapsed).toISOString(),
        },
      ],
    },
  };
}

it.each([
  [hour, 0, 2.5],
  [0, 0, 2.5],
  [0, 5, null],
] as const)(
  "projects daily pool spend with Max at %i ms elapsed and %i percent used",
  (elapsed, used, expected) => {
    const [pool] = collectLimitPools(
      [weekly("Pro", 6 * day, 90), weekly("Max", elapsed, used)],
      now,
    );
    expect(projectedSpend(pool!.windows[0]!, now, now + day)).toBe(expected);
  },
);

it("waits until a weekly window has 5% of its length behind it before forecasting", () => {
  const spend = (elapsed: number) => {
    const [pool] = collectLimitPools([weekly("Max", elapsed, 20)], now);
    return projectedSpend(pool!.windows[0]!, now, now + day);
  };
  // 5% of a week is 8.4 hours: two hours at 20% would forecast 240% a day.
  expect(spend(2 * hour)).toBeNull();
  expect(spend(9 * hour)).toBeCloseTo((20 / (9 * hour)) * day);
});

const iso = (ticks: ReadonlyArray<{ at: number }>) =>
  ticks.map(({ at }) => new Date(at).toISOString());

it("puts day labels at each local midnight across a weekend and a daylight saving change", () => {
  // Friday 15:00 New York summer time to Tuesday 09:00 winter time; clocks go back Sunday 1 November.
  const span = {
    now: Date.parse("2026-10-30T19:00:00Z"),
    until: Date.parse("2026-11-03T14:00:00Z"),
    timeZone: "America/New_York",
    labelWidth: () => 18,
  };
  const wide = forecastTicks({ ...span, width: 900 });
  expect(wide.daily).toBe(true);
  expect(iso(wide.ticks)).toEqual([
    "2026-10-31T04:00:00.000Z",
    "2026-11-01T04:00:00.000Z",
    "2026-11-02T05:00:00.000Z",
    "2026-11-03T05:00:00.000Z",
  ]);
  const share = (at: string) => (Date.parse(at) - span.now) / (span.until - span.now);
  expect(wide.ticks[0]!.x).toBeCloseTo(900 * share("2026-10-31T04:00:00.000Z"));

  // Too narrow for every day: every second one goes, so Saturday and Monday stay. Saturday is
  // too close to the left edge to center on its midnight, so it starts there.
  const narrow = forecastTicks({ ...span, width: 80 }).ticks;
  expect(iso(narrow)).toEqual(["2026-10-31T04:00:00.000Z", "2026-11-02T05:00:00.000Z"]);
  expect(narrow.map(({ anchor }) => anchor)).toEqual(["start", "middle"]);
  // A label that would run past the right edge goes.
  expect(
    iso(forecastTicks({ ...span, until: Date.parse("2026-11-03T05:30:00Z"), width: 300 }).ticks),
  ).toEqual(["2026-10-31T04:00:00.000Z", "2026-11-01T04:00:00.000Z", "2026-11-02T05:00:00.000Z"]);
});

it("labels a span under two days at round local hours", () => {
  const { daily, ticks } = forecastTicks({
    now: Date.parse("2026-11-01T04:20:00Z"),
    until: Date.parse("2026-11-01T16:20:00Z"),
    width: 900,
    timeZone: "America/New_York",
    labelWidth: () => 34,
  });
  expect(daily).toBe(false);
  // 00:20 summer time to 11:20 winter time: the repeated 1 o'clock counts once per instant, every hour.
  expect(iso(ticks)).toEqual(
    Array.from({ length: 12 }, (_, i) =>
      new Date(Date.parse("2026-11-01T05:00:00Z") + i * hour).toISOString(),
    ),
  );
});
