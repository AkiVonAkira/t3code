import { remainingPercent, type LimitPoolWindow } from "@t3tools/shared/usageLimits";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { part, plural, useGT, useMessages } from "gt-react";
import { RotateCwIcon } from "lucide-react";
import type { KeyboardEvent } from "react";

import { useSidebarUsage, type UsageSummary } from "../sidebar/useSidebarUsage";
import { HoverCardFooter, HoverCardRow, ThreadHoverCard } from "../ThreadHoverCard";
import { Button } from "../ui/button";
import { currentHubResets, isHubResetCredit } from "../usage/hubResets";
import { accountShortName, bankedResets, PACE_LABEL } from "../usage/limitDisplay";
import { openUsageLimits } from "../usage/usagePagePreferences";
import { QuotaBar } from "./QuotaBar";

export function focusLimitsButton(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key !== "Tab" || event.shiftKey) return;
  const trigger = event.currentTarget;
  const id = trigger.getAttribute("aria-describedby");
  const button = id && trigger.ownerDocument.getElementById(id)?.querySelector("button");
  if (button) {
    event.preventDefault();
    button.focus();
  }
}

function Forecast({ window, now }: { window: LimitPoolWindow; now: number }) {
  const gt = useGT();
  const m = useMessages();
  const refills = window.resets
    .filter((reset) => reset.at > now && reset.restoresPercent > 0)
    .slice(0, 2);
  return (
    <section className="grid gap-1.5">
      <HoverCardRow
        trailing={window.pace && m(PACE_LABEL[window.pace])}
        tone={window.pace === "ahead" ? "warning" : "muted"}
      >
        <span className="font-medium">
          {window.label} · {gt`${{ remaining: window.remainingPercent }}% left`}
        </span>
      </HoverCardRow>
      {refills.length > 0 && (
        <span className="text-2xs font-medium text-foreground">{gt`Next refills`}</span>
      )}
      {refills.map(({ member, restoresPercent }) => (
        <HoverCardRow
          key={member.account.key}
          icon={RotateCwIcon}
          trailing={<span className="text-success">+{restoresPercent}%</span>}
        >
          {formatResetsIn(member.window, now, m, "in")}
        </HoverCardRow>
      ))}
      <span className="text-2xs font-medium text-foreground">{gt`Accounts`}</span>
      {window.members.map(({ account, window: reading }) => (
        <QuotaBar
          key={account.key}
          label={accountShortName(account)}
          remaining={remainingPercent(reading)}
        />
      ))}
    </section>
  );
}

export function UsageHoverCard({
  driver,
  onOpen,
}: {
  driver: UsageSummary["driver"];
  onOpen: () => void;
}) {
  const gt = useGT();
  const { summaries, now } = useSidebarUsage(currentHubResets());
  const summary = summaries.find((item) => item.driver === driver);
  if (!summary) return null;
  const banked = summary.accounts.filter((account) => bankedResets(account) > 0);
  const count = banked.reduce((sum, account) => sum + bankedResets(account), 0);
  const cpaxi = banked.every(
    (account) =>
      isHubResetCredit(account.limits.resetCredits?.nextCreditId) ||
      account.sourceLabel?.toLowerCase().endsWith("cpaxi"),
  );
  return (
    <ThreadHoverCard
      title={summary.label}
      footer={
        <HoverCardFooter>
          {count > 0 &&
            (cpaxi
              ? gt`${plural({ count }, { one: part`${{ count }} banked reset on cpaxi`, other: part`${{ count }} banked resets on cpaxi` })}`
              : gt`${plural({ count }, { one: part`${{ count }} banked reset`, other: part`${{ count }} banked resets` })}`)}
          <span className="ms-auto">
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                openUsageLimits();
                onOpen();
              }}
            >{gt`Open Limits`}</Button>
          </span>
        </HoverCardFooter>
      }
    >
      <div className="grid max-h-[60vh] w-64 max-w-full gap-3 overflow-y-auto tabular-nums">
        {summary.session && <Forecast window={summary.session} now={now} />}
        {summary.weekly && <Forecast window={summary.weekly} now={now} />}
      </div>
    </ThreadHoverCard>
  );
}
