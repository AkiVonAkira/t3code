import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { limitAccountPlanKey, type LimitAccountPlan } from "@t3tools/shared/usageLimits";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useEffect, useSyncExternalStore } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { forkPlanUrls } from "./forkQuotaRefresh";

const ForkPlans = Schema.Struct({
  version: Schema.Literal(1),
  plans: Schema.Array(
    Schema.Struct({
      driver: Schema.String,
      email: Schema.String,
      plan: Schema.String,
      capacity: Schema.Number,
    }),
  ),
  promotions: Schema.optional(Schema.Array(Schema.Unknown)),
});
const decodeForkPlans = Schema.decodeUnknownOption(ForkPlans);
const UsagePromotion = Schema.Struct({
  driver: Schema.String,
  label: Schema.String,
  multiplier: Schema.Number.check(Schema.isGreaterThan(1)),
  startsAt: Schema.optional(Schema.String),
  endsAt: Schema.String,
});
export type UsagePromotion = typeof UsagePromotion.Type & {
  /** The hub page where the promotion is set, so it can be turned off there. */
  readonly settingsUrl: string | null;
};
const decodeUsagePromotion = Schema.decodeUnknownOption(UsagePromotion);

/** cpaxi's promotion setting on the hub whose `/fork/t3-plans` route is `planUrl`. */
export function promotionSettingsUrl(planUrl: string): string | null {
  if (!URL.canParse(planUrl)) return null;
  const url = new URL(planUrl);
  const base = url.pathname.replace(/\/+$/, "").replace(/\/fork\/t3-plans$/, "");
  return `${url.origin}${base}/management.html#/config?field=dashboardPromotions`;
}
const PLANS_TIMEOUT_MS = 10_000;

let plans: ReadonlyMap<string, LimitAccountPlan> = new Map();
let promotions: readonly UsagePromotion[] = [];
let loadedUrls = "";
const listeners = new Set<() => void>();

/**
 * Reads each cpaxi hub's account plans. Only the desktop app can: it strips its Origin header,
 * which the hub requires; elsewhere the read fails and plans keep coming from T3's labels.
 */
export async function loadAccountPlans(urls: readonly string[], fetchImpl: typeof fetch = fetch) {
  loadedUrls = urls.join(" ");
  if (urls.length === 0) return plans;
  const answers = await Promise.all(
    urls.map((url) =>
      fetchImpl(url, { cache: "no-store", signal: AbortSignal.timeout(PLANS_TIMEOUT_MS) })
        .then((response) => (response.ok ? response.json() : null))
        .then((body) => Option.getOrNull(decodeForkPlans(body)))
        .catch(() => null),
    ),
  );
  if (answers.every((answer) => answer === null)) return plans;
  plans = new Map(
    answers.flatMap((answer) =>
      (answer?.plans ?? []).map(
        (entry) =>
          [
            limitAccountPlanKey(entry.driver, entry.email),
            { plan: entry.plan, capacity: entry.capacity },
          ] as const,
      ),
    ),
  );
  const seen = new Set<string>();
  promotions = answers
    .flatMap((answer, index) => {
      const settingsUrl = promotionSettingsUrl(urls[index]!);
      return (answer?.promotions ?? []).flatMap((entry) =>
        Option.toArray(decodeUsagePromotion(entry)).map((promotion) => ({
          ...promotion,
          settingsUrl,
        })),
      );
    })
    .filter((promotion) => {
      const key = `${promotion.driver} ${promotion.label} ${promotion.endsAt}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  for (const listener of listeners) listener();
  return plans;
}

/** Hub-announced promotions for one provider that are running at `now`. */
export function activePromotions(
  all: readonly UsagePromotion[],
  driver: string,
  now: number,
): UsagePromotion[] {
  return all.filter((promotion) => {
    if (promotion.driver !== driver) return false;
    const endsAt = Date.parse(promotion.endsAt);
    const startsAt = promotion.startsAt === undefined ? -Infinity : Date.parse(promotion.startsAt);
    return endsAt > now && !(startsAt > now);
  });
}

/** URLs of one cpaxi route on the hubs of every connected environment. */
export function connectedForkUrls(
  presentations: ReadonlyMap<EnvironmentId, { readonly connection: { readonly phase: string } }>,
  routeUrls: typeof forkPlanUrls,
): string[] {
  const urls = new Set<string>();
  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection.phase !== "connected") continue;
    const sources = appAtomRegistry.get(
      serverEnvironment.settingsValueAtom(environmentId),
    )?.usageLimitSources;
    for (const url of routeUrls(sources)) urls.add(url);
  }
  return [...urls].toSorted();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function useHubPlanReads() {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const urls = connectedForkUrls(presentations, forkPlanUrls).join(" ");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads plans from the cpaxi hubs whenever the set of connected hubs changes
  useEffect(() => {
    if (urls !== loadedUrls) void loadAccountPlans(urls ? urls.split(" ") : []);
  }, [urls]);
}

/** Hub-reported plans keyed by `limitAccountPlanKey`, read once per set of hubs. */
export function useAccountPlans(): ReadonlyMap<string, LimitAccountPlan> {
  useHubPlanReads();
  return useCachedAccountPlans();
}

export function useCachedAccountPlans() {
  return useSyncExternalStore(subscribe, () => plans);
}

/** The promotions from the last hub read that answered. */
export const currentUsagePromotions = (): readonly UsagePromotion[] => promotions;

/** Usage promotions the hubs announce, such as a provider's 2x holiday campaign. */
export function useUsagePromotions(): readonly UsagePromotion[] {
  useHubPlanReads();
  return useSyncExternalStore(subscribe, currentUsagePromotions);
}
