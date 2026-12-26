import { useAtomValue } from "@effect/atom-react";
import {
  ProviderConsumeResetCreditOutcome,
  ServerProviderResetCredits,
  type ServerProviderUsageLimits,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts/providerUsageLimits";
import { limitAccountPlanKey, type LimitPresentations } from "@t3tools/shared/usageLimits";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useEffect, useSyncExternalStore } from "react";

import { randomUUID } from "~/lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { connectedForkUrls } from "./accountPlans";
import { forkResetUrls } from "./forkQuotaRefresh";

// T3's hub reader does not ask Claude for banked resets (pingdotgg/t3code#45669), so a cpaxi hub
// lists and spends them here. An account T3 already reports resets for keeps T3's own.

const READ_TIMEOUT_MS = 15_000;
const CLAIM_TIMEOUT_MS = 45_000;
const REREAD_AFTER_MS = 5 * 60_000;
const CREDIT_ID_PREFIX = "cpaxi:";
const ACCESS_KEY_PREFIX = "t3-fork:cpaxi-access-key:";

const HubResets = Schema.Struct({
  version: Schema.Literal(1),
  accounts: Schema.Array(Schema.Unknown),
});
const HubResetAccount = Schema.Struct({
  driver: Schema.String,
  email: Schema.String,
  ...ServerProviderResetCredits.fields,
});
const HubClaim = Schema.Union([
  Schema.Struct({ outcome: ProviderConsumeResetCreditOutcome }),
  Schema.Struct({ error: Schema.String, settled: Schema.optional(Schema.Boolean) }),
]);
const decodeHubResets = Schema.decodeUnknownOption(HubResets);
const decodeHubResetAccount = Schema.decodeUnknownOption(HubResetAccount);
const decodeHubClaim = Schema.decodeUnknownOption(HubClaim);

interface HubGrant {
  readonly url: string;
  readonly driver: string;
  readonly email: string;
  readonly creditId: string;
}
type HubResetCredits = ReadonlyMap<string, ServerProviderResetCredits>;

let resets: HubResetCredits = new Map();
let grants: ReadonlyMap<string, HubGrant> = new Map();
let loadedUrls = "";
let loadedAt = 0;
let latestLoad = 0;
// Kept until the hub gives a definite answer, so a retry cannot spend a second reset.
const requestIds = new Map<string, string>();
const listeners = new Set<() => void>();

/** Reads every hub's banked resets. Like plans, only the desktop app can: the hub refuses other sites. */
export async function loadHubResets(urls: readonly string[], fetchImpl: typeof fetch = fetch) {
  const load = ++latestLoad;
  loadedUrls = urls.join(" ");
  loadedAt = Date.now();
  const answers = await Promise.all(
    urls.map((url) =>
      fetchImpl(url, { cache: "no-store", signal: AbortSignal.timeout(READ_TIMEOUT_MS) })
        .then((response) => (response.ok ? response.json() : null))
        .then((body) => ({ url, body: Option.getOrNull(decodeHubResets(body)) }))
        .catch(() => ({ url, body: null })),
    ),
  );
  if (load !== latestLoad) return;
  if (urls.length > 0 && answers.every(({ body }) => body === null)) return;
  const nextResets = new Map<string, ServerProviderResetCredits>();
  const nextGrants = new Map<string, HubGrant>();
  for (const { url, body } of answers) {
    for (const entry of body?.accounts ?? []) {
      const account = Option.getOrNull(decodeHubResetAccount(entry));
      if (!account || account.availableCount === 0 || !account.nextCreditId) continue;
      const { driver, email, availableCount, nextExpiresAt, nextCreditId, options } = account;
      const key = limitAccountPlanKey(driver, email);
      if (nextResets.has(key)) continue;
      // Accounts can hold grants with the same id, so the id T3 passes around names the account too.
      const claimId = (creditId: string) => {
        const id = `${CREDIT_ID_PREFIX}${key}:${creditId}`;
        nextGrants.set(id, { url, driver, email, creditId });
        return id;
      };
      nextResets.set(key, {
        availableCount,
        ...(nextExpiresAt ? { nextExpiresAt } : {}),
        nextCreditId: claimId(nextCreditId),
        ...(options?.length
          ? {
              options: options.map((option) => ({ ...option, creditId: claimId(option.creditId) })),
            }
          : {}),
      });
    }
  }
  resets = nextResets;
  grants = nextGrants;
  for (const listener of listeners) listener();
}

/** The resets a hub lists for an account T3 itself reports none for. */
export function hubResetsFor(
  account: { readonly driver: string; readonly email?: string | undefined },
  limits: ServerProviderUsageLimits,
  hubResets: HubResetCredits,
): ServerProviderResetCredits | undefined {
  if (limits.resetCredits || !account.email) return undefined;
  return hubResets.get(limitAccountPlanKey(account.driver, account.email));
}

function withHubResets(
  sources: UsageLimitSourceSnapshots,
  hubResets: HubResetCredits,
): UsageLimitSourceSnapshots {
  return sources.map((source) => ({
    ...source,
    accounts: source.accounts.map((account) => {
      const resetCredits = hubResetsFor(account, account.usageLimits, hubResets);
      return resetCredits
        ? { ...account, usageLimits: { ...account.usageLimits, resetCredits } }
        : account;
    }),
  }));
}

/** Adds hub-listed resets to every environment's hub accounts. */
export function withHubResetPresentations(
  presentations: LimitPresentations,
  hubResets: HubResetCredits,
): LimitPresentations {
  if (hubResets.size === 0) return presentations;
  return new Map(
    [...presentations].map(([id, presentation]) => {
      const config = presentation.serverConfig;
      return [
        id,
        config?.usageLimitSources
          ? {
              ...presentation,
              serverConfig: {
                ...config,
                usageLimitSources: withHubResets(config.usageLimitSources, hubResets),
              },
            }
          : presentation,
      ] as const;
    }),
  );
}

export const isHubResetCredit = (creditId: string | undefined): creditId is string =>
  creditId?.startsWith(CREDIT_ID_PREFIX) ?? false;

function readAccessKey(url: string): string | null {
  try {
    return globalThis.sessionStorage?.getItem(`${ACCESS_KEY_PREFIX}${url}`) ?? null;
  } catch {
    return null;
  }
}

function writeAccessKey(url: string, key: string | null) {
  try {
    if (key) globalThis.sessionStorage?.setItem(`${ACCESS_KEY_PREFIX}${url}`, key);
    else globalThis.sessionStorage?.removeItem(`${ACCESS_KEY_PREFIX}${url}`);
  } catch {}
}

export function saveHubAccessKey(creditId: string, key: string) {
  const grant = grants.get(creditId);
  if (grant && key.trim()) writeAccessKey(grant.url, key.trim());
}

export type HubClaimResult =
  | { readonly outcome: ProviderConsumeResetCreditOutcome }
  | { readonly error: string | null }
  | { readonly needsKey: "missing" | "wrong" };

/** Spends one reset through the hub that listed it; `error` is null when the hub gave no reason. */
export async function claimHubReset(
  creditId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<HubClaimResult> {
  const grant = grants.get(creditId);
  if (!grant) return { outcome: "noCredit" };
  const requestId = requestIds.get(creditId) ?? randomUUID();
  requestIds.set(creditId, requestId);
  // Sent only after this hub asked for it: the header needs a CORS preflight older hubs do not answer.
  const key = readAccessKey(grant.url);
  const reply = await fetchImpl(`${grant.url}/claim`, {
    method: "POST",
    cache: "no-store",
    // A JSON content type would need a CORS preflight, which the hub does not answer.
    headers: key
      ? { "Content-Type": "text/plain", Authorization: `Bearer ${key}` }
      : { "Content-Type": "text/plain" },
    body: JSON.stringify({
      driver: grant.driver,
      email: grant.email,
      creditId: grant.creditId,
      requestId,
    }),
    signal: AbortSignal.timeout(CLAIM_TIMEOUT_MS),
  })
    .then(async (response) => ({
      unauthorized: response.status === 401,
      answer: Option.getOrNull(decodeHubClaim(await response.json().catch(() => null))),
    }))
    .catch(() => ({ unauthorized: false, answer: null }));
  // The request id stays: an earlier try of this claim may have spent the reset.
  if (reply.unauthorized) {
    if (key) writeAccessKey(grant.url, null);
    return { needsKey: key ? "wrong" : "missing" };
  }
  const { answer } = reply;
  if (answer && ("outcome" in answer || answer.settled)) requestIds.delete(creditId);
  void loadHubResets(loadedUrls ? loadedUrls.split(" ") : [], fetchImpl);
  if (!answer) return { error: null };
  return "outcome" in answer ? { outcome: answer.outcome } : { error: answer.error };
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const currentHubResets = (): HubResetCredits => resets;

/** Banked resets the connected hubs list, keyed by `limitAccountPlanKey`, kept fresh while shown. */
export function useHubResets(): HubResetCredits {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const urls = connectedForkUrls(presentations, forkResetUrls).join(" ");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads resets from the cpaxi hubs when the connected hubs change, then every few minutes while a limits view is open
  useEffect(() => {
    const read = () => {
      if (urls !== loadedUrls || (urls && Date.now() - loadedAt >= REREAD_AFTER_MS)) {
        void loadHubResets(urls ? urls.split(" ") : []);
      }
    };
    read();
    const timer = window.setInterval(read, 60_000);
    return () => window.clearInterval(timer);
  }, [urls]);
  return useSyncExternalStore(subscribe, currentHubResets);
}
