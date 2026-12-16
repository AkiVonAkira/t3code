import { CLAUDE_PLAN_TIERS, type ClaudePlanTier } from "@t3tools/shared/usageLimits";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";

const STORAGE_KEY = "t3code:limit-plan-overrides:v1";
const PlanOverrides = Schema.Record(Schema.String, Schema.Literals(CLAUDE_PLAN_TIERS));
const NONE: Readonly<Record<string, ClaudePlanTier>> = {};

/** Claude tiers the user picked per account, for hubs that do not report one. Kept per device. */
export function useClaudePlanOverrides() {
  const [overrides, setOverrides] = useLocalStorage(STORAGE_KEY, NONE, PlanOverrides);
  const setTier = (accountKey: string, tier: ClaudePlanTier | null) =>
    setOverrides((current) => {
      const rest = Object.fromEntries(
        Object.entries(current).filter(([key]) => key !== accountKey),
      );
      return tier ? { ...rest, [accountKey]: tier } : rest;
    });
  return { overrides, setTier };
}
