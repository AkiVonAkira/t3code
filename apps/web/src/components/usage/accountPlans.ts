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
});
const decodeForkPlans = Schema.decodeUnknownOption(ForkPlans);
const PLANS_TIMEOUT_MS = 10_000;

let plans: ReadonlyMap<string, LimitAccountPlan> = new Map();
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
  for (const listener of listeners) listener();
  return plans;
}

/** Plan URLs of the hubs on every connected environment. */
export function connectedForkPlanUrls(
  presentations: ReadonlyMap<EnvironmentId, { readonly connection: { readonly phase: string } }>,
): string[] {
  const urls = new Set<string>();
  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection.phase !== "connected") continue;
    const sources = appAtomRegistry.get(
      serverEnvironment.settingsValueAtom(environmentId),
    )?.usageLimitSources;
    for (const url of forkPlanUrls(sources)) urls.add(url);
  }
  return [...urls].toSorted();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Hub-reported plans keyed by `limitAccountPlanKey`, read once per set of hubs. */
export function useAccountPlans(): ReadonlyMap<string, LimitAccountPlan> {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const urls = connectedForkPlanUrls(presentations).join(" ");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads plans from the cpaxi hubs whenever the set of connected hubs changes
  useEffect(() => {
    if (urls !== loadedUrls) void loadAccountPlans(urls ? urls.split(" ") : []);
  }, [urls]);
  return useSyncExternalStore(subscribe, () => plans);
}
