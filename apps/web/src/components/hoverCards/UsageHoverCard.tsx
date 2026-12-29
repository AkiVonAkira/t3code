import { remainingPercent, type LimitPoolWindow } from "@t3tools/shared/usageLimits";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { part, plural, useGT, useMessages } from "gt-react";
import { RotateCwIcon } from "lucide-react";
import { cn } from "~/lib/utils";
import { useSidebarUsage, type UsageSummary } from "../sidebar/useSidebarUsage";
import {
  HoverCardAction,
  HoverCardFooter,
  HoverCardRow,
  ThreadHoverCard,
} from "../ThreadHoverCard";
import { currentHubResets, isHubResetCredit } from "../usage/hubResets";
import { accountShortName, bankedResets, PACE_LABEL } from "../usage/limitDisplay";
import { openUsageLimits } from "../usage/usagePagePreferences";
import { QuotaBar } from "./QuotaBar";

function Forecast({ window, now }: { window: LimitPoolWindow; now: number }) {
  const gt = useGT();
  const m = useMessages();
  const refills = window.resets
    .filter((reset) => reset.at > now && reset.restoresPercent > 0)
    .slice(0, 2);
  return (
    <section className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
      <HoverCardRow
        trailing={
          window.pace && (
            <span className={cn(window.pace === "ahead" && "text-warning-foreground")}>
              {m(PACE_LABEL[window.pace])}
            </span>
          )
        }
      >
        <span className="font-medium text-foreground">
          {window.label} · {gt`${{ remaining: window.remainingPercent }}% left`}
        </span>
      </HoverCardRow>
      {window.members.length > 1 &&
        window.members.map(({ account, window: reading }) => (
          <QuotaBar
            key={account.key}
            label={accountShortName(account)}
            remaining={remainingPercent(reading)}
          />
        ))}
      {refills.length > 0 && <span className="text-2xs">{gt`Next refills`}</span>}
      {refills.map(({ member, restoresPercent }) => (
        <HoverCardRow
          key={member.account.key}
          icon={RotateCwIcon}
          trailing={<span className="text-success-foreground">+{restoresPercent}%</span>}
        >
          {formatResetsIn(member.window, now, m, "in")}
        </HoverCardRow>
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
            <HoverCardAction
              onClick={() => {
                openUsageLimits();
                onOpen();
              }}
            >{gt`Open limits`}</HoverCardAction>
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
