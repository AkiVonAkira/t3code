import type { LimitAccount, LimitPace } from "@t3tools/shared/usageLimits";
import { msg } from "gt-react";

export function accountInitials(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase() || "?";
}

export function accountShortName(account: LimitAccount): string {
  return account.displayName ?? (account.email ? accountInitials(account.email) : account.driver);
}

export function bankedResets(account: LimitAccount): number {
  return account.limits.resetCredits?.availableCount ?? 0;
}

export const PACE_LABEL: Record<LimitPace, string> = {
  ahead: msg("Ahead of pace"),
  on: msg("On pace"),
  under: msg("Under pace"),
};
