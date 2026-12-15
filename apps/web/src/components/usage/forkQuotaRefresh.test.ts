import type { UsageLimitSourceConfig } from "@t3tools/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";
import { forkQuotaRefreshUrls, refreshWithForkQuota } from "./forkQuotaRefresh";

const source = (url: string, enabled = true) =>
  ({ kind: "http", url, managementKey: "", enabled }) as unknown as UsageLimitSourceConfig;

describe("forkQuotaRefresh", () => {
  it("posts to the refresh URL of each enabled fork quota source before refreshing", async () => {
    const urls = forkQuotaRefreshUrls({
      quota: source("https://quota.lan/fork/t3-quota/"),
      other: source("https://quota.lan/v0/management"),
      off: source("https://off.lan/fork/t3-quota", false),
    });
    expect(urls).toEqual(["https://quota.lan/fork/t3-quota/refresh"]);

    const order: string[] = [];
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      order.push(`post ${String(url)} ${init?.method} ${init?.mode} ${init?.cache}`);
      return new Response(null);
    });
    const refresh = vi.fn(async () => {
      order.push("refresh");
      return "done";
    });

    await expect(refreshWithForkQuota(urls, refresh, fetchImpl as typeof fetch)).resolves.toBe(
      "done",
    );
    expect(order).toEqual([
      "post https://quota.lan/fork/t3-quota/refresh POST no-cors no-store",
      "refresh",
    ]);
  });

  it("still refreshes when the POST rejects", async () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const refresh = vi.fn(async () => "done");

    await expect(
      refreshWithForkQuota(
        ["https://quota.lan/fork/t3-quota/refresh"],
        refresh,
        fetchImpl as unknown as typeof fetch,
      ),
    ).resolves.toBe("done");
    expect(refresh).toHaveBeenCalledOnce();
    debug.mockRestore();
  });
});
