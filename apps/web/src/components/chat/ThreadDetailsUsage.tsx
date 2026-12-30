import { useAtomValue } from "@effect/atom-react";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  type LimitPoolMember,
  type LimitPoolWindow,
  paceOf,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import { formatDuration, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon, DatabaseIcon, GaugeIcon, TrendingUpIcon, ZapIcon } from "lucide-react";
import { useRef, useState, type ReactNode, type RefObject } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import type { TokenStatsView } from "./tokenStats";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { providerClients } from "../settings/providerDriverMeta";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { UsageAccessDialog } from "../usage/UsageAccessDialog";
import { useAccountPlans } from "../usage/accountPlans";
import { accountInitials, PACE_LABEL } from "../usage/limitDisplay";
import { AccountChip } from "../usage/UsageLimitsPooled";
import { openUsageLimits } from "../usage/usagePagePreferences";
import { formatContextWindowCompactionMessage } from "./compaction.logic";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsMeter, type UsageTone } from "./ThreadDetailsMeter";
import {
  METER_ROW_CLASS,
  THREAD_DETAILS_PANEL_COLUMN_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
} from "./threadDetailsPanelStyles";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  nextPoolReset,
  poolSources,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
  splitLimitRows,
} from "./ThreadDetailsUsage.logic";

const LegacyCollapsedLimitGroups = Schema.Array(Schema.String);
const isLegacyCollapsed = Schema.is(LegacyCollapsedLimitGroups);
const CollapsedLimitGroups = Schema.Union([
  LegacyCollapsedLimitGroups,
  Schema.Record(Schema.String, Schema.Boolean),
]);

export interface ThreadDetailsUsageInput {
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly sources: UsageLimitSourceSnapshots;
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly tokenStats?: TokenStatsView;
}

function limitTone(left: number, ahead: boolean): UsageTone {
  if (left <= 10) return "error";
  if (left <= 20 || ahead) return "warning";
  return null;
}

export function ThreadDetailsUsage({
  environmentId,
  providerInstanceId,
  model,
  sources,
  cwd,
}: Omit<ThreadDetailsUsageInput, "contextWindow" | "tokenStats"> & {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const providers = resolveProvidersForCwd(
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS,
    cwd,
  );
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const limitsRef = useRef<HTMLDivElement>(null);
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const plans = useAccountPlans();
  const resolved = resolveThreadDetailsLimits(
    providerInstanceId,
    model,
    providers,
    sources,
    now,
    plans,
  );
  const quotas = resolveThreadHttpQuotas(providerInstanceId, sources);

  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  const limits = resolved?.kind === "instance" ? resolved.limits : undefined;
  const notice = limits && limitsNotice(limits, m);
  const windows =
    resolved?.kind === "pool" ? resolved.windows : notice ? [] : (limits?.windows ?? []);
  const rows = [
    ...windows.map((window) => ({
      key: `${window.kind}:${window.id}`,
      window,
      accountLabel: undefined,
      driver: "members" in window ? window.members[0]?.account.driver : provider?.driver,
    })),
    ...quotas.map((quota) => ({ ...quota, driver: provider?.driver })),
  ];
  const groups = Object.entries(
    Arr.groupBy(rows, ({ driver, accountLabel }) => JSON.stringify([driver, accountLabel])),
  ).map(([key, group]) => {
    const { driver, accountLabel } = group[0];
    const { shown, folded, hasWeekly } = splitLimitRows(
      group.map(({ key, window }) => ({ key, reading: limitReading(window, now, showUsed) })),
      // Only native Claude windows use seven_day to distinguish the general allowance.
      ({ reading: { window } }) =>
        window.kind === "weekly" &&
        (accountLabel !== undefined || driver !== "claudeAgent" || window.id === "seven_day"),
      ({ reading }) => reading.window.kind === "session",
    );
    const members = (limit: (typeof shown)[number]): FoldedLimit[] =>
      (limit.reading.weeklyMembers ?? []).map((member) => ({
        key: JSON.stringify([limit.key, member.account.key]),
        member,
        reading: limitReading(member.window, now, showUsed),
      }));
    return {
      key,
      driver,
      accountLabel,
      shown,
      // A pooled weekly limit unfolds into one row per account.
      folded: [
        ...shown.flatMap(members),
        ...folded.flatMap((limit): FoldedLimit[] =>
          limit.reading.weeklyMembers ? members(limit) : [limit],
        ),
      ],
      hasWeekly,
    };
  });
  const [saved, setCollapsed] = useLocalStorage(
    `t3code:thread-details:collapsed-limits:${JSON.stringify([environmentId, providerInstanceId])}`,
    {},
    CollapsedLimitGroups,
  );
  function collapsedGroups(value: typeof saved) {
    if (!isLegacyCollapsed(value)) return value;
    // The old array implicitly marked every other visible group as open.
    return Object.fromEntries([
      ...groups.map(({ key }) => [key, false] as const),
      ...value.map((key) => [key, true] as const),
    ]);
  }
  const collapsed = collapsedGroups(saved);
  if (!resolved && quotas.length === 0) return null;

  return (
    <ThreadDetailsSection
      headingId="thread-details-usage-heading"
      title={gt`Usage limits`}
      showHeading={false}
    >
      <div ref={limitsRef} className="flex flex-col">
        {limits?.needsUsageAccess && provider && providerInstanceId !== null ? (
          <UsageAccessRow
            environmentId={environmentId}
            instanceId={providerInstanceId}
            provider={provider}
          />
        ) : notice && quotas.length === 0 ? (
          <UsageRow
            icon={<LimitIcon driver={provider?.driver} />}
            label={gt({ context: "usage limits row label" })`Limits`}
            fill={null}
            tone={null}
            value={gt`Unavailable`}
            description={[notice]}
            tooltip={<span className="text-foreground">{notice}</span>}
            opensUsage
          />
        ) : null}
        {groups.map(({ key, driver, accountLabel, shown, folded, hasWeekly }) => {
          const pooled = shown.some(({ reading }) => reading.pool);
          const providerName =
            (driver === provider?.driver && !pooled && provider?.displayName?.trim()) ||
            (driver ? (providerClients.get(driver)?.label ?? driver) : gt`Usage limits`);
          const props = { anchor: limitsRef, now, showUsed, accountLabel, driver, providerName };
          const open = !(collapsed[key] ?? hasWeekly);
          return (
            <div key={key}>
              {shown.map(({ key: limitKey, reading }, index) => (
                <div key={limitKey} className="relative">
                  <LimitRow {...props} reading={reading} />
                  {folded.length > 0 && index === shown.length - 1 ? (
                    <ThreadDetailsControl
                      part="icon"
                      // In the row's end padding, so bars line up with those in other sections.
                      className="absolute -end-1.5 top-1/2 w-4 -translate-y-1/2"
                      aria-label={
                        open
                          ? gt`Hide other ${{ provider: providerName }} limits`
                          : gt`Show all ${{ provider: providerName }} limits`
                      }
                      aria-expanded={open}
                      onClick={() =>
                        setCollapsed((current) => ({ ...collapsedGroups(current), [key]: open }))
                      }
                    >
                      <ChevronDownIcon
                        aria-hidden
                        className={cn(
                          "size-3.5 text-muted-foreground",
                          "transition-transform motion-reduce:transition-none",
                          !open && "-rotate-90 rtl:rotate-90",
                        )}
                      />
                    </ThreadDetailsControl>
                  ) : null}
                </div>
              ))}
              {open
                ? folded.map(({ key: limitKey, member, reading }) => (
                    <LimitRow key={limitKey} {...props} member={member} reading={reading} />
                  ))
                : null}
            </div>
          );
        })}
      </div>
    </ThreadDetailsSection>
  );
}

interface FoldedLimit {
  readonly key: string;
  readonly member?: LimitPoolMember;
  readonly reading: ReturnType<typeof limitReading>;
}

function LimitIcon({ driver }: { readonly driver: ServerProvider["driver"] | undefined }) {
  return driver ? (
    <ProviderInstanceIcon
      driverKind={driver}
      displayName={providerClients.get(driver)?.label ?? driver}
      iconClassName="size-4"
    />
  ) : (
    <GaugeIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
  );
}

/** Limits that need T3 to read the agent's sign-in, which the user has not allowed yet. */
function UsageAccessRow({
  environmentId,
  instanceId,
  provider,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly provider: ServerProvider;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const canAnswer = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  return (
    <>
      <div className={cn(THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS, "flex items-center")}>
        <LimitIcon driver={provider.driver} />
        <span className="min-w-0 flex-1 truncate">
          {gt({ context: "usage limits row label" })`Limits`}
        </span>
        <span className="shrink-0 text-xs font-normal">
          {canAnswer ? (
            <Button size="micro" variant="outline" onClick={() => setOpen(true)}>
              {gt({ context: "allow reading an agent's usage limits" })`Set up`}
            </Button>
          ) : (
            <span className="text-muted-foreground">{gt`Unavailable`}</span>
          )}
        </span>
      </div>
      {open ? (
        <UsageAccessDialog
          prompts={[
            {
              environmentId,
              environmentLabel: "",
              instanceId,
              driver: provider.driver,
            },
          ]}
          onOpenChange={setOpen}
        />
      ) : null}
    </>
  );
}

// Speed and cache share a row once both fit, measured in the panel font; stacked, they drop the divider.
const STAT_COLUMN_CLASS = `${THREAD_DETAILS_PANEL_COLUMN_CLASS} @[calc(30ch+6rem)]/stats:not-first:before:absolute @[calc(30ch+6rem)]/stats:not-first:before:start-0 @[calc(30ch+6rem)]/stats:not-first:before:top-1/2 @[calc(30ch+6rem)]/stats:not-first:before:h-4 @[calc(30ch+6rem)]/stats:not-first:before:w-px @[calc(30ch+6rem)]/stats:not-first:before:-translate-y-1/2 @[calc(30ch+6rem)]/stats:not-first:before:bg-border/65`;

/** The thread's context window. The bar fills as context is used; the tick marks auto-compaction. */
export function ThreadDetailsContext({
  usage,
  stats,
}: {
  readonly usage: ContextWindowSnapshot;
  readonly stats?: TokenStatsView | undefined;
}) {
  const maxTokens = usage.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const used =
    maxTokens !== null && usage.usedPercentage !== null
      ? Math.round(Math.max(0, Math.min(100, usage.usedPercentage)))
      : null;
  const threshold = usage.autoCompactThreshold ?? null;
  const { inputTokens = null, cachedInputTokens = null, outputTokens = null } = usage;
  const tick =
    maxTokens !== null && threshold !== null && threshold > 0 && threshold < maxTokens
      ? (threshold / maxTokens) * 100
      : null;
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const usedTokens = formatContextWindowTokens(usage.usedTokens, locale);
  // NVDA splits browse mode lines at 100 characters, so the spoken details stay shorter than the tooltip.
  const description = [
    maxTokens !== null
      ? gt`${{ used: usedTokens }} of ${{ max: formatContextWindowTokens(maxTokens, locale) }} tokens`
      : null,
    inputTokens !== null
      ? gt`Input: ${{ tokens: formatContextWindowTokens(inputTokens, locale) }}`
      : null,
    inputTokens !== null && cachedInputTokens !== null && cachedInputTokens > 0
      ? gt({
          context: "input tokens read from the cache",
        })`Cached: ${{ tokens: formatContextWindowTokens(cachedInputTokens, locale) }}`
      : null,
    outputTokens !== null
      ? gt`Output: ${{ tokens: formatContextWindowTokens(outputTokens, locale) }}`
      : null,
    threshold !== null && threshold > 0
      ? gt({
          context: "token count at which the context is compacted automatically",
        })`Compacts at ${{ tokens: formatContextWindowTokens(threshold, locale) }}`
      : null,
  ].filter((detail) => detail !== null);
  return (
    <ThreadDetailsSection
      headingId="thread-details-context-heading"
      title={gt`Context window`}
      showHeading={false}
    >
      <div className="flex flex-col">
        <UsageRow
          icon={<GaugeIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />}
          label={gt({ context: "context window row label" })`Context`}
          fill={used}
          tone={used === null ? null : used >= 90 ? "error" : used >= 80 ? "warning" : null}
          tick={tick}
          value={
            used !== null
              ? `${used}%`
              : maxTokens !== null
                ? `${usedTokens} / ${formatContextWindowTokens(maxTokens, locale)}`
                : usedTokens
          }
          ariaValue={used !== null ? gt`${{ used }}% used` : gt`${{ usedTokens }} tokens used`}
          description={description}
          tooltip={
            <>
              <span className="text-foreground">
                {used !== null
                  ? gt`Context: ${{ used }}% used`
                  : gt`Context: ${{ usedTokens }} tokens used`}
              </span>
              {maxTokens !== null ? (
                <span className="text-muted-foreground">
                  {gt`${{ used: usage.usedTokens.toLocaleString(locale) }} of ${{ max: maxTokens.toLocaleString(locale) }} tokens`}
                </span>
              ) : null}
              {inputTokens !== null ? (
                <span className="text-muted-foreground">
                  {cachedInputTokens !== null && cachedInputTokens > 0
                    ? gt`Input: ${{ tokens: inputTokens.toLocaleString(locale) }}, ${{ cached: cachedInputTokens.toLocaleString(locale) }} cached`
                    : gt`Input: ${{ tokens: inputTokens.toLocaleString(locale) }}`}
                </span>
              ) : null}
              {outputTokens !== null ? (
                <span className="text-muted-foreground">
                  {gt`Output: ${{ tokens: outputTokens.toLocaleString(locale) }}`}
                </span>
              ) : null}
              {threshold !== null && threshold > 0 ? (
                <span className="text-muted-foreground">
                  {formatContextWindowCompactionMessage(threshold, m, locale)}
                </span>
              ) : null}
            </>
          }
        />
        {stats?.tokensPerSecond != null || stats?.cacheHitPercent != null ? (
          <div className="@container/stats text-xs">
            <div className="grid @[calc(30ch+6rem)]/stats:grid-cols-2">
              {stats?.tokensPerSecond != null ? (
                <UsageRow
                  className={STAT_COLUMN_CLASS}
                  icon={<ZapIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />}
                  label={gt({ context: "model output speed row label" })`Speed`}
                  fill={null}
                  tone={null}
                  value={gt`${{ speed: Math.round(stats.tokensPerSecond) }} tok/s`}
                  tooltip={
                    <span className="text-foreground">
                      {gt`Output tokens per second over the last 5 model responses`}
                    </span>
                  }
                />
              ) : null}
              {stats?.cacheHitPercent != null ? (
                <UsageRow
                  className={STAT_COLUMN_CLASS}
                  icon={<DatabaseIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />}
                  label={gt({ context: "prompt cache hit rate row label" })`Cache`}
                  fill={null}
                  tone={null}
                  value={`${Math.round(stats.cacheHitPercent)}%`}
                  tooltip={
                    <span className="text-foreground">
                      {gt`Share of the latest request's input read from the prompt cache`}
                    </span>
                  }
                />
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}

function limitReading(
  window: ServerProviderUsageWindow | LimitPoolWindow,
  now: number,
  showUsed: boolean,
) {
  const pool = "members" in window ? window : null;
  const weeklyMembers =
    pool?.kind === "weekly" && pool.columns.length > 1
      ? pool.columns.filter((column) => column.window !== null)
      : null;
  const left = pool ? pool.remainingPercent : remainingPercent(window);
  const displayed = usageLimitDisplayPercent(left, showUsed);
  const pace = pool ? pool.pace : paceOf(window, now);
  const timeLeft = pool ? pool.paceRemainingPercent : paceRemainingPercent(window, now);
  const next = pool && nextPoolReset(pool, now);
  // A pooled limit can be ahead on average but refill before it runs out.
  const untilReset = pool ? next && paceRemainingPercent(next.member.window, now) : timeLeft;
  const ahead =
    pace === "ahead" && left > 0 && untilReset !== null && left < untilReset && untilReset < 100;
  const tone = limitTone(left, ahead);
  return { window, pool, weeklyMembers, left, displayed, pace, timeLeft, next, ahead, tone };
}

function LimitRow({
  anchor,
  reading,
  member,
  now,
  accountLabel,
  showUsed,
  driver,
  providerName,
}: {
  readonly anchor: RefObject<HTMLDivElement | null>;
  readonly reading: ReturnType<typeof limitReading>;
  readonly member?: LimitPoolMember | undefined;
  readonly now: number;
  readonly accountLabel: string | undefined;
  readonly showUsed: boolean;
  readonly driver: ServerProvider["driver"] | undefined;
  readonly providerName: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const { window, pool, left, displayed, pace, timeLeft, next, ahead, tone } = reading;
  const accounts = pool?.members.length ?? 1;
  const from = member ? poolSources({ members: [member] }) : pool && poolSources(pool);
  const name = member?.account.displayName ?? member?.account.email ?? accountLabel;
  // An email reads as its initials, so the panel never prints it.
  const chip = name?.includes("@") ? name : null;
  const account = chip ? gt`Account ${{ initials: accountInitials(chip) }}` : name;
  const sourceLabels = from
    ? [...from.hubs, ...(from.signedIn ? [gt`Signed-in accounts`] : [])]
    : [];
  const tick = timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed);
  const resetsAt = "members" in window ? next?.member.window.resetsAt : window.resetsAt;
  const resetAt = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  const reset =
    resetsAt && resetAt > now
      ? {
          duration: formatDuration(resetAt - now, m),
          time: formatUpcomingTimestamp(resetsAt, timestampFormat, now, undefined, m),
        }
      : null;
  const timing = [
    pace && timeLeft !== null
      ? `${m(PACE_LABEL[pace])} · ${gt`${{ timeLeft }}% of the window left`}`
      : null,
    reset
      ? accounts > 1 && next
        ? gt`+${{ percent: next.restoresPercent }}% in ${{ duration: reset.duration }} · ${{ time: reset.time }}`
        : gt`Resets in ${{ duration: reset.duration }} · ${{ time: reset.time }}`
      : null,
    sourceLabels.length > 0 ? gt`From ${{ sources: sourceLabels.join(", ") }}` : null,
  ].filter((detail) => detail !== null);
  const details = [providerName, ...(account ? [account] : []), ...timing];
  const title = showUsed
    ? accounts > 1
      ? gt`${{ label: window.label }}: ${{ used: displayed }}% used across ${{ accounts }} accounts`
      : gt`${{ label: window.label }}: ${{ used: displayed }}% used`
    : accounts > 1
      ? gt`${{ label: window.label }}: ${{ left }}% left across ${{ accounts }} accounts`
      : gt`${{ label: window.label }}: ${{ left }}% left`;
  const ariaValue = showUsed ? gt`${{ used: displayed }}% used` : gt`${{ left }}% left`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            to="/usage"
            onClick={openUsageLimits}
            // A description is only read on focus, so NVDA browse mode would skip these details.
            aria-label={[
              accounts > 1 ? title : gt`${{ label: window.label }}: ${{ value: ariaValue }}`,
              ...timing,
              ...(account ? [account] : []),
              providerName,
            ].join(". ")}
            className={cn(METER_ROW_CLASS, "cursor-pointer")}
          />
        }
      >
        <ThreadDetailsMeter
          icon={<LimitIcon driver={driver} />}
          label={
            <>
              <span className="truncate">{window.label}</span>
              {chip ? (
                <AccountChip email={chip} />
              ) : name ? (
                <span className="truncate font-normal text-muted-foreground">{name}</span>
              ) : null}
            </>
          }
          fill={displayed}
          tone={tone}
          tick={tick}
          value={
            <>
              {ahead ? <TrendingUpIcon className="size-3" aria-hidden /> : null}
              {displayed}%
            </>
          }
        />
      </TooltipTrigger>
      <TooltipPopup anchor={anchor} side="left" sideOffset={16} describesTrigger={false}>
        <div className="flex flex-col gap-0.5 text-muted-foreground">
          <span className="text-foreground">{title}</span>
          {details.map((detail) => (
            <span key={detail}>{detail}</span>
          ))}
          <span>{gt`Open usage`}</span>
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

/** One icon, label, bar and value row; the whole row opens the details tooltip. With `opensUsage` it links to the usage page. */
export function UsageRow({
  icon,
  label,
  fill,
  tone,
  tick = null,
  value,
  ariaValue = value,
  description = [],
  tooltip,
  opensUsage = false,
  className,
  labelClassName,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  /** Bar fill from 0 to 100. Null hides the bar. */
  readonly fill: number | null;
  readonly tone: UsageTone;
  /** A marker on the bar, from 0 to 100. */
  readonly tick?: number | null;
  readonly value: string;
  readonly ariaValue?: string;
  /** Tooltip details a screen reader reads after the value, as part of the row's name. */
  readonly description?: readonly string[];
  readonly tooltip: ReactNode;
  readonly opensUsage?: boolean;
  readonly className?: string;
  /** The label stays in the row's accessible name when this hides it. */
  readonly labelClassName?: string;
}) {
  const gt = useGT();
  // A description is only read on focus, so NVDA browse mode would skip these details.
  const rowProps = {
    "aria-label": [gt`${{ label }}: ${{ value: ariaValue }}`, ...description].join(". "),
    className: cn(METER_ROW_CLASS, opensUsage ? "cursor-pointer" : "cursor-default", className),
  };
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          opensUsage ? (
            <Link to="/usage" onClick={openUsageLimits} {...rowProps} />
          ) : (
            // Without a role, NVDA browse mode ignores the label and reads the visible text.
            <div role="img" tabIndex={0} {...rowProps} />
          )
        }
      >
        <ThreadDetailsMeter
          icon={icon}
          label={<span className={cn("truncate", labelClassName)}>{label}</span>}
          fill={fill}
          tone={tone}
          tick={tick}
          value={value}
        />
      </TooltipTrigger>
      {/* Rows sit 8px inside the card; clear its edge instead of overlapping it. */}
      <TooltipPopup side="left" sideOffset={16} describesTrigger={description.length === 0}>
        <div className="flex flex-col gap-0.5">
          {tooltip}
          {opensUsage ? <span className="text-muted-foreground">{gt`Open usage`}</span> : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}
