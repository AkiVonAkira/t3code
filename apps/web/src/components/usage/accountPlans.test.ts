import type { UsageLimitSourceConfig } from "@t3tools/contracts/settings";
import { limitAccountPlanKey } from "@t3tools/shared/usageLimits";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  activePromotions,
  currentUsagePromotions,
  loadAccountPlans,
  promotionSettingsUrl,
} from "./accountPlans";
import { forkPlanUrls } from "./forkQuotaRefresh";

const source = (url: string, enabled = true) =>
  ({ kind: "http", url, managementKey: "", enabled }) as unknown as UsageLimitSourceConfig;

describe("account plans", () => {
  it("reads plans beside each cpaxi quota source and keeps them when a later read fails", async () => {
    const urls = forkPlanUrls({
      quota: source("https://cpaxi.lan/fork/t3-quota"),
      off: source("https://off.lan/fork/t3-quota", false),
    });
    expect(urls).toEqual(["https://cpaxi.lan/fork/t3-plans"]);

    const body = {
      version: 1,
      plans: [{ driver: "claudeAgent", email: "max@example.com", plan: "Max 5x", capacity: 5 }],
    };
    const read = await loadAccountPlans(
      urls,
      vi.fn(async () => Response.json(body)) as unknown as typeof fetch,
    );
    expect(read.get(limitAccountPlanKey("claudeAgent", "Max@Example.com"))).toEqual({
      plan: "Max 5x",
      capacity: 5,
    });

    // A browser on another site is refused by the hub, so the read fails; plans stay.
    const refused = await loadAccountPlans(
      urls,
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch,
    );
    expect(refused.size).toBe(1);
  });

  it("reads hub promotions, skips malformed ones, and shows only those running now", async () => {
    const holiday = {
      driver: "claudeAgent",
      label: "Holiday usage",
      multiplier: 2,
      endsAt: "2027-01-04T00:00:00Z",
    };
    const body = {
      version: 1,
      plans: [{ driver: "codex", email: "plus@example.com", plan: "Plus", capacity: 1 }],
      promotions: [
        holiday,
        holiday,
        {
          driver: "codex",
          label: "Later",
          multiplier: 2,
          startsAt: "2027-02-01T00:00:00Z",
          endsAt: "2027-02-08T00:00:00Z",
        },
        { driver: "claudeAgent", label: "No end", multiplier: 2 },
        {
          driver: "claudeAgent",
          label: "Not a boost",
          multiplier: 1,
          endsAt: "2027-01-04T00:00:00Z",
        },
      ],
    };
    const plans = await loadAccountPlans(
      ["https://cpaxi.lan/fork/t3-plans"],
      vi.fn(async () => Response.json(body)) as unknown as typeof fetch,
    );
    expect(plans.size).toBe(1);
    expect(currentUsagePromotions().map(({ label }) => label)).toEqual(["Holiday usage", "Later"]);

    const dec25 = Date.parse("2026-12-25T12:00:00Z");
    expect(activePromotions(currentUsagePromotions(), "claudeAgent", dec25)).toEqual([
      {
        ...holiday,
        settingsUrl: "https://cpaxi.lan/management.html#/config?field=dashboardPromotions",
      },
    ]);
    expect(activePromotions(currentUsagePromotions(), "codex", dec25)).toEqual([]);
    expect(
      activePromotions(currentUsagePromotions(), "claudeAgent", Date.parse(holiday.endsAt)),
    ).toEqual([]);
    expect(
      activePromotions(currentUsagePromotions(), "codex", Date.parse("2027-02-02T00:00:00Z")),
    ).toHaveLength(1);
  });

  it("links a promotion to the promotion setting on the hub that reported it", () => {
    expect(promotionSettingsUrl("https://cpaxi.lan/fork/t3-plans")).toBe(
      "https://cpaxi.lan/management.html#/config?field=dashboardPromotions",
    );
    expect(promotionSettingsUrl("http://10.0.0.5:8317/hub/fork/t3-plans")).toBe(
      "http://10.0.0.5:8317/hub/management.html#/config?field=dashboardPromotions",
    );
    expect(promotionSettingsUrl("not a url")).toBeNull();
  });
});
