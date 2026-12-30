import { elapsedShare, type LimitPoolWindow } from "@t3tools/shared/usageLimits";

export function projectedSpend(window: LimitPoolWindow, now: number, until: number) {
  let rate = 0;
  for (const member of window.members) {
    const reading = member.window;
    const elapsed = elapsedShare(reading, now);
    if (member.unlimited || elapsed === null || elapsed >= 1 || !reading.windowDurationMins)
      return null;
    if (reading.usedPercent === 0) continue;
    if (elapsed === 0) return null;
    const share = window.shares.get(member.account.key)!;
    const elapsedMs = elapsed * reading.windowDurationMins * 60_000;
    rate += (share * reading.usedPercent) / elapsedMs;
  }
  return rate * (until - now);
}
