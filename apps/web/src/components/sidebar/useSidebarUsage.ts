import { useAtomValue } from "@effect/atom-react";
import {
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  type LimitPool,
  type LimitPoolWindow,
  withAccountPlans,
} from "@t3tools/shared/usageLimits";
import { useNowMinute } from "../../hooks/useNowMinute";
import { environmentPresentations } from "../../state/presentation";
import { providerDriverOrder, sortByProviderOrder } from "../../providerOrder";
import { providerClients } from "../settings/providerDriverMeta";
import { useAccountPlans } from "../usage/accountPlans";
import { withHubResetPresentations } from "../usage/hubResets";

export interface UsageSummary {
  readonly accounts: LimitPool["accounts"];
  readonly driver: LimitPool["driver"];
  readonly label: string;
  readonly displayName: string;
  readonly accentColor: string | undefined;
  readonly session: LimitPoolWindow | undefined;
  readonly weekly: LimitPoolWindow | undefined;
}

/** Antigravity reports Gemini and third-party pools side by side; only Gemini's is its own. */
function relevantWindows(pool: LimitPool): readonly LimitPoolWindow[] {
  const windows = displayLimitWindows(pool);
  if (pool.driver !== "antigravity") return windows;
  const gemini = windows.filter(
    (window) =>
      window.id.toLowerCase().startsWith("gemini") ||
      window.label.toLowerCase().startsWith("gemini"),
  );
  return gemini.length > 0 ? gemini : windows;
}

function summarize(pool: LimitPool): UsageSummary | null {
  const windows = relevantWindows(pool);
  const session = windows.find((window) => window.kind === "session");
  const weekly = windows.find((window) => window.kind === "weekly");
  if (!session && !weekly) return null;
  const label = providerClients.get(pool.driver)?.label ?? String(pool.driver);
  const account = pool.accounts[0];
  return {
    driver: pool.driver,
    accounts: pool.accounts,
    label,
    displayName: account?.displayName ?? label,
    accentColor: account?.accentColor,
    session,
    weekly,
  };
}

/** Providers with a session or weekly limit, recomputed live; `now` ticks once a minute. */
export function useSidebarUsage(resets?: Parameters<typeof withHubResetPresentations>[1]): {
  readonly summaries: readonly UsageSummary[];
  readonly now: number;
} {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const plans = useAccountPlans();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const reported = resets ? withHubResetPresentations(presentations, resets) : presentations;
  const summaries = sortByProviderOrder(
    collectLimitPools(withAccountPlans(collectLimitAccounts(reported), plans), now),
    providerDriverOrder(presentations),
    (pool) => pool.driver,
  ).flatMap((pool) => {
    const summary = summarize(pool);
    return summary ? [summary] : [];
  });
  return { summaries, now };
}
