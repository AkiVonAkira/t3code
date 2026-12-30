import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { collectLimitPools } from "@t3tools/shared/usageLimits";
import { expect, it } from "vite-plus/test";
import { projectedSpend } from "./poolForecast.logic";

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
