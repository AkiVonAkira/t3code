import type { UsageLimitSourceConfig } from "@t3tools/contracts/settings";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProviderResetCredits } from "@t3tools/contracts/providerUsageLimits";
import { collectLimitAccounts, type LimitPresentations } from "@t3tools/shared/usageLimits";
import { resetCreditChoices } from "@t3tools/shared/usageLimitsCopy";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { forkResetUrls } from "./forkQuotaRefresh";
import {
  claimHubReset,
  currentHubResets,
  isHubResetCredit,
  loadHubResets,
  withHubResetPresentations,
} from "./hubResets";

const now = Date.parse("2026-12-24T12:00:00Z");
const urls = forkResetUrls({
  quota: {
    kind: "http",
    url: "https://cpaxi.lan/fork/t3-quota",
    managementKey: "",
    enabled: true,
  } as unknown as UsageLimitSourceConfig,
});

const grant = (email: string) => ({
  driver: "claudeAgent",
  email,
  checkedAt: "2026-12-24T12:00:00Z",
  availableCount: 3,
  nextExpiresAt: "2026-12-26T12:00:00Z",
  nextCreditId: "holiday",
  options: [
    {
      creditId: "holiday",
      label: "Full reset",
      description: "Refills your 5-hour and weekly limits.",
      availableCount: 2,
      expiresAt: "2026-12-26T12:00:00Z",
    },
    { creditId: "fable", label: "Fable reset", description: "Refills Fable.", availableCount: 1 },
  ],
});

const listing = (...accounts: unknown[]) =>
  vi.fn(async () => Response.json({ version: 1, accounts })) as unknown as typeof fetch;

const presentations = (own?: ServerProviderResetCredits): LimitPresentations =>
  new Map([
    [
      EnvironmentId.make("primary"),
      {
        entry: { target: { label: "proxima" } },
        serverConfig: {
          providers: [],
          usageLimitSources: [
            {
              id: UsageLimitSourceId.make("hub"),
              kind: "cliproxy" as const,
              label: "cpaxi",
              checkedAt: "2026-12-24T12:00:00.000Z",
              accounts: [
                {
                  id: "claude-a.json",
                  driver: ProviderDriverKind.make("claudeAgent"),
                  email: "Mia@Example.com",
                  usageLimits: {
                    checkedAt: "2026-12-24T12:00:00.000Z",
                    windows: [
                      {
                        id: "five_hour",
                        kind: "session" as const,
                        label: "Session",
                        usedPercent: 32,
                      },
                    ],
                    ...(own ? { resetCredits: own } : {}),
                  },
                },
              ],
            },
          ],
        },
      },
    ],
  ]);

const account = (own?: ServerProviderResetCredits) =>
  collectLimitAccounts(withHubResetPresentations(presentations(own), currentHubResets()))[0]!;

const fullReset = () => {
  const { limits, redeem } = account();
  const choice = resetCreditChoices(limits.resetCredits!, redeem!.input, now)[0]!;
  return choice.input.creditId!;
};

describe("hub resets", () => {
  beforeEach(() =>
    loadHubResets(urls, listing(grant("mia@example.com"), { driver: "claudeAgent" })),
  );

  it("offers each kind of reset the hub lists, only until T3 reports its own", () => {
    expect(urls).toEqual(["https://cpaxi.lan/fork/t3-resets"]);
    const { limits, redeem } = account();
    expect(limits.resetCredits?.availableCount).toBe(3);
    const choices = resetCreditChoices(limits.resetCredits!, redeem!.input, now);
    expect(choices.map((choice) => choice.availableCount)).toEqual([2, 1]);
    expect(choices.every((choice) => isHubResetCredit(choice.input.creditId))).toBe(true);

    expect(account({ availableCount: 0 }).limits.resetCredits).toEqual({ availableCount: 0 });
  });

  it("keeps the last answer when the hub cannot be read", async () => {
    await loadHubResets(
      urls,
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch,
    );
    expect(account().limits.resetCredits?.availableCount).toBe(3);
  });

  it("retries an unconfirmed claim with the same request id and a finished one with a new id", async () => {
    const claims: Array<Record<string, string>> = [];
    const answers = [
      () => {
        throw new TypeError("Failed to fetch");
      },
      () =>
        Response.json(
          { error: "Claude did not confirm the reset.", settled: false },
          { status: 502 },
        ),
      () => Response.json({ outcome: "reset" }),
      () => Response.json({ outcome: "reset" }),
    ];
    const hub = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method !== "POST") {
        return Response.json({ version: 1, accounts: [grant("mia@example.com")] });
      }
      expect(url).toBe("https://cpaxi.lan/fork/t3-resets/claim");
      claims.push(JSON.parse(String(init.body)));
      return answers[claims.length - 1]!();
    }) as unknown as typeof fetch;

    expect(await claimHubReset(fullReset(), hub)).toEqual({ error: null });
    expect(await claimHubReset(fullReset(), hub)).toEqual({
      error: "Claude did not confirm the reset.",
    });
    expect(await claimHubReset(fullReset(), hub)).toEqual({ outcome: "reset" });
    expect(await claimHubReset(fullReset(), hub)).toEqual({ outcome: "reset" });

    expect(claims[0]).toMatchObject({
      driver: "claudeAgent",
      email: "mia@example.com",
      creditId: "holiday",
    });
    const ids = claims.map((claim) => claim.requestId);
    expect(new Set(ids.slice(0, 3)).size).toBe(1);
    expect(ids[3]).not.toBe(ids[0]);
  });

  it("sends nothing for a reset the hub no longer lists", async () => {
    const id = fullReset();
    await loadHubResets(urls, listing());
    const hub = vi.fn() as unknown as typeof fetch;
    expect(await claimHubReset(id, hub)).toEqual({ outcome: "noCredit" });
    expect(hub).not.toHaveBeenCalled();
  });
});
