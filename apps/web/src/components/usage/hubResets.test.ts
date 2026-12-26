import type { UsageLimitSourceConfig } from "@t3tools/contracts/settings";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProviderResetCredits } from "@t3tools/contracts/providerUsageLimits";
import { collectLimitAccounts, type LimitPresentations } from "@t3tools/shared/usageLimits";
import { resetCreditChoices } from "@t3tools/shared/usageLimitsCopy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { forkResetUrls } from "./forkQuotaRefresh";
import {
  claimHubReset,
  currentHubResets,
  isHubResetCredit,
  loadHubResets,
  saveHubAccessKey,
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

class SessionStore implements Pick<Storage, "getItem" | "setItem" | "removeItem"> {
  readonly items = new Map<string, string>();
  getItem(key: string) {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.items.set(key, value);
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
}

const startSession = () => {
  const store = new SessionStore();
  vi.stubGlobal("sessionStorage", store);
  return store;
};

interface SentClaim {
  readonly authorization: string | null;
  readonly body: Record<string, string>;
  readonly url: string;
}

/** A hub that lists Mia's grant and answers each claim with the next reply, keeping what it was sent. */
const fakeHub = (...replies: Array<(claim: SentClaim) => Response>) => {
  const claims: SentClaim[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== "POST") {
      return Response.json({ version: 1, accounts: [grant("mia@example.com")] });
    }
    const claim = {
      authorization: new Headers(init.headers).get("Authorization"),
      body: JSON.parse(String(init.body)),
      url,
    };
    claims.push(claim);
    return replies[claims.length - 1]!(claim);
  }) as unknown as typeof fetch;
  return { claims, fetchImpl };
};

const needsKey = (claim: SentClaim) =>
  Response.json(
    {
      error: claim.authorization
        ? "cpaxi does not know that access key."
        : "Using a reset needs a cpaxi access key.",
      settled: false,
    },
    { status: 401 },
  );

describe("hub resets", () => {
  beforeEach(() => {
    startSession();
    return loadHubResets(urls, listing(grant("mia@example.com"), { driver: "claudeAgent" }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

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

  it("sends no key while the hub does not ask for one", async () => {
    const hub = fakeHub(
      () => Response.json({ outcome: "reset" }),
      () => Response.json({ outcome: "reset" }),
    );
    expect(await claimHubReset(fullReset(), hub.fetchImpl)).toEqual({ outcome: "reset" });
    expect(await claimHubReset(fullReset(), hub.fetchImpl)).toEqual({ outcome: "reset" });
    expect(hub.claims.map((claim) => claim.authorization)).toEqual([null, null]);
  });

  it("asks for a key on a 401 and repeats the claim with it under the same request id", async () => {
    const session = startSession();
    const hub = fakeHub(needsKey, () => Response.json({ outcome: "reset" }));
    expect(await claimHubReset(fullReset(), hub.fetchImpl)).toEqual({ needsKey: "missing" });

    saveHubAccessKey(fullReset(), " right-key ");
    expect(await claimHubReset(fullReset(), hub.fetchImpl)).toEqual({ outcome: "reset" });

    expect(hub.claims.map((claim) => claim.authorization)).toEqual([null, "Bearer right-key"]);
    expect(hub.claims[0]!.body.requestId).toBe(hub.claims[1]!.body.requestId);
    for (const claim of hub.claims) {
      expect(JSON.stringify(claim.body)).not.toContain("right-key");
      expect(claim.url).not.toContain("right-key");
    }
    expect([...session.items.values()]).toEqual(["right-key"]);
  });

  it("drops a wrong key and asks again, keeping the request id", async () => {
    const session = startSession();
    const hub = fakeHub(needsKey, needsKey, () => Response.json({ outcome: "reset" }));
    expect(await claimHubReset(fullReset(), hub.fetchImpl)).toEqual({ needsKey: "missing" });
    saveHubAccessKey(fullReset(), "wrong-key");
    expect(await claimHubReset(fullReset(), hub.fetchImpl)).toEqual({ needsKey: "wrong" });
    expect(session.items.size).toBe(0);

    saveHubAccessKey(fullReset(), "right-key");
    expect(await claimHubReset(fullReset(), hub.fetchImpl)).toEqual({ outcome: "reset" });
    expect(hub.claims.map((claim) => claim.authorization)).toEqual([
      null,
      "Bearer wrong-key",
      "Bearer right-key",
    ]);
    expect(new Set(hub.claims.map((claim) => claim.body.requestId)).size).toBe(1);
  });

  it("forgets the key when the browser session ends", async () => {
    saveHubAccessKey(fullReset(), "right-key");
    startSession();
    const hub = fakeHub(needsKey);
    expect(await claimHubReset(fullReset(), hub.fetchImpl)).toEqual({ needsKey: "missing" });
    expect(hub.claims[0]!.authorization).toBeNull();
  });
});
