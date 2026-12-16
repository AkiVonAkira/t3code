import type { UsageLimitSourceConfig } from "@t3tools/contracts/settings";
import { limitAccountPlanKey } from "@t3tools/shared/usageLimits";
import { describe, expect, it, vi } from "vite-plus/test";

import { loadAccountPlans } from "./accountPlans";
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
});
