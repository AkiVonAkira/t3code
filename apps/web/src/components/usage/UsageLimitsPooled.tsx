import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  CHATGPT_USAGE_URL,
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  limitPageWindows,
  type LimitAccount,
  type LimitPool,
  type LimitPoolMember,
  type LimitPoolWindow,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
  type ResetCreditChoice,
  withAccountPlans,
} from "@t3tools/shared/usageLimits";
import { T, Var, part, plural, useGT, useMessages } from "gt-react";
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  verticalListSortingStrategy,
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  rectSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS as DndCSS } from "@dnd-kit/utilities";
import type { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import * as Schema from "effect/Schema";
import {
  AlertTriangleIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  GripVerticalIcon,
  InfoIcon,
  TicketIcon,
  XIcon,
} from "lucide-react";
import {
  createContext,
  type CSSProperties,
  type ReactNode,
  type Ref,
  type RefObject,
  use,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { ensureLocalApi } from "../../localApi";
import { useLocalStorage, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import { providerDriverOrder, sortByProviderOrder } from "../../providerOrder";
import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { ditherArc, ditherFadeBar } from "../../lib/dither";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import {
  deriveProviderInstanceEntries,
  resolveProviderInstanceInitials,
  sortProviderInstanceEntries,
} from "../../providerInstances";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Button } from "../ui/button";
import { OpenAI } from "../Icons";
import { Alert, AlertTitle } from "../ui/alert";
import { Menu, MenuCheckboxItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Popover, PopoverCreateHandle, PopoverPopup, PopoverTrigger } from "../ui/popover";
import {
  activePromotions,
  useAccountPlans,
  useUsagePromotions,
  type UsagePromotion,
} from "./accountPlans";
import { PoolForecastChart, PoolForecastSummary } from "./PoolForecast";
import { accountInitials, accountShortName, bankedResets } from "./limitDisplay";
import type { LimitsLayout } from "./usagePagePreferences";
import { useHubResets, withHubResetPresentations } from "./hubResets";
import { PaceSlot, ResetCreditDialog, barColor, usePaceMark, useResetCredit } from "./UsageLimits";
import {
  collectExternalUsageLinks,
  collectLimitNotices,
  cursorUsageWindowDetails,
  formatDuration,
  formatResetsIn,
  resetCreditChoices,
} from "@t3tools/shared/usageLimitsCopy";

function accountHue(email: string): number {
  let hash = 0;
  for (let index = 0; index < email.length; index += 1) {
    hash = (hash * 31 + email.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 360;
}

export function AccountChip({ email }: { readonly email: string }) {
  const hue = accountHue(email);
  const gt = useGT();
  return (
    <span
      role="img"
      aria-label={gt`Account ${{ initials: accountInitials(email) }}`}
      className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-3xs leading-none font-semibold"
      style={{ backgroundColor: `oklch(0.85 0.08 ${hue})`, color: `oklch(0.35 0.1 ${hue})` }}
    >
      {accountInitials(email)}
    </span>
  );
}

type LimitPresentations = Parameters<typeof collectLimitAccounts>[0];

/** The model picker's initials for the instance that names this account. */
function pickerInitials(account: LimitAccount, presentations: LimitPresentations) {
  if (!account.namedBy) return undefined;
  const { environmentId, instanceId } = account.namedBy;
  const entries = sortProviderInstanceEntries(
    deriveProviderInstanceEntries(presentations.get(environmentId)?.serverConfig?.providers ?? []),
  );
  const entry = entries.find((candidate) => candidate.instanceId === instanceId);
  return entry && resolveProviderInstanceInitials(entry, entries);
}

function AccountAvatar({
  account,
  badgeText,
  className,
}: {
  readonly account: LimitAccount;
  readonly badgeText: string | undefined;
  readonly className?: string;
}) {
  if (account.redeem) {
    return (
      <ProviderInstanceIcon
        driverKind={account.driver}
        displayName={
          account.displayName ??
          providerClients.get(account.driver)?.label ??
          String(account.driver)
        }
        accentColor={account.accentColor}
        showBadge={Boolean(account.displayName)}
        badgeText={badgeText}
        indicatorBackground="var(--popover)"
        className={cn("size-5", className)}
        iconClassName="size-4 text-foreground/80"
      />
    );
  }
  return account.email ? <AccountChip email={account.email} /> : null;
}

function AccountName({
  account,
  className,
}: {
  readonly account: LimitAccount;
  readonly className?: string;
}) {
  if (account.displayName) return <span className={className}>{account.displayName}</span>;
  if (account.email) {
    return (
      <span className={cn("inline-flex min-w-0 items-center", className)}>
        <AccountChip email={account.email} />
      </span>
    );
  }
  return (
    <span className={className}>
      {providerClients.get(account.driver)?.label ?? String(account.driver)}
    </span>
  );
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-foreground tabular-nums">{children}</dd>
    </div>
  );
}

function NoLimit() {
  return <T context="an account has no cap in this usage window">No limit</T>;
}

function SegmentPopover({
  account,
  badgeText,
  window,
  unlimited,
  reset,
  now,
  redeem,
  onRedeem,
}: {
  readonly account: LimitAccount;
  readonly badgeText: string | undefined;
  readonly window: LimitPoolMember["window"];
  readonly unlimited: boolean;
  readonly reset: LimitPoolWindow["resets"][number] | undefined;
  readonly now: number;
  readonly redeem: ReturnType<typeof useResetCredit> | null;
  readonly onRedeem: (choice: ResetCreditChoice) => void;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const gt = useGT();
  const m = useMessages();
  const remaining = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const timeLeft = paceRemainingPercent(window, now);
  const resetsIn = formatResetsIn(window, now, m, "in");
  const where =
    account.environments.length > 0
      ? account.environments.map((environment) => environment.label).join(", ")
      : account.sourceLabel;
  const choices =
    redeem && account.redeem && account.limits.resetCredits?.availableCount
      ? resetCreditChoices(account.limits.resetCredits, account.redeem.input, now, true, m)
      : [];
  return (
    <div className="flex w-72 max-w-[calc(100vw-3rem)] flex-col gap-2.5 text-xs">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-sm font-medium text-foreground">
          <AccountAvatar account={account} badgeText={badgeText} />
          <span dir="auto" className="truncate">
            {account.displayName ?? providerClients.get(account.driver)?.label ?? account.driver}
          </span>
        </span>
        <span className="text-muted-foreground">{window.label}</span>
        {account.email ? (
          <RedactedSensitiveText
            value={account.email}
            ariaLabel={gt`Toggle account email visibility`}
            revealTooltip={gt`Click to reveal email`}
            hideTooltip={gt`Click to hide email`}
            className="w-fit"
          />
        ) : null}
      </div>
      <dl className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        {account.plan ? (
          <Row label={gt({ context: "subscription plan" })`Plan`}>{account.plan}</Row>
        ) : null}
        {where ? (
          <Row
            label={
              account.environments.length > 0
                ? gt`Signed in`
                : gt({ context: "signed in through a source" })`Via`
            }
          >
            {where}
          </Row>
        ) : null}
      </dl>
      <dl className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        <Row
          label={
            showUsed
              ? gt({ context: "consumed usage" })`Used`
              : gt({ context: "remaining usage" })`Left`
          }
        >
          {unlimited ? <NoLimit /> : `${displayed}%`}
        </Row>
        {window.resetsAt ? (
          <Row label={gt({ context: "when the usage window resets" })`Resets`}>
            {formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)}
            {resetsIn ? ` · ${resetsIn}` : ""}
          </Row>
        ) : null}
        {timeLeft !== null ? (
          <Row label={gt`Even pace`}>
            {showUsed
              ? gt`${{ elapsed: usageLimitDisplayPercent(timeLeft, true) }}% used by now`
              : gt`${{ timeLeft }}% left by now`}
          </Row>
        ) : null}
        {reset && reset.restoresPercent > 0 ? (
          <Row label={gt({ context: "a reset credit restores part of the pool" })`Restores`}>
            {gt`+${{ percent: reset.restoresPercent }}% of pool`}
          </Row>
        ) : null}
      </dl>
      {choices.length > 0 && redeem ? (
        <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2.5 text-muted-foreground">
          {choices.map((choice) => (
            <span key={choice.key} className="flex items-center gap-3">
              <span className="tabular-nums">{choice.summary}</span>
              {choice.availableCount > 0 ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={redeem.busyKey !== null || !redeem.canManageProviders}
                  className="ms-auto"
                  onClick={() => onRedeem(choice)}
                >
                  {redeem.busyKey === choice.key ? gt`Using…` : choice.actionLabel}
                </Button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Every segment on the page shares one popover, so hovering or clicking another
 * segment moves it instead of opening a second one. The payload is the segment
 * it currently describes.
 */
type SegmentPayload = Omit<Parameters<typeof SegmentPopover>[0], "now" | "onRedeem" | "badgeText">;
const SegmentPopoverContext = createContext<ReturnType<
  typeof PopoverCreateHandle<SegmentPayload>
> | null>(null);

function ActiveSegmentPopover({
  handle,
  actions,
  payload,
  pools,
  showOtherModels,
  presentations,
  now,
}: {
  readonly handle: ReturnType<typeof PopoverCreateHandle<SegmentPayload>>;
  readonly actions: RefObject<PopoverPrimitive.Root.Actions | null>;
  readonly payload: SegmentPayload;
  readonly pools: readonly LimitPool[];
  readonly showOtherModels: boolean;
  readonly presentations: LimitPresentations;
  readonly now: number;
}) {
  const available = pools.some((pool) =>
    limitPageWindows(pool, showOtherModels).windows.some((window) =>
      window.members.some(
        (member) =>
          member.account.key === payload.account.key &&
          member.window.id === payload.window.id &&
          member.window.kind === payload.window.kind &&
          Boolean(member.account.redeem) === Boolean(payload.redeem),
      ),
    ),
  );
  // The trigger is gone, so the popup has nothing to anchor to: an exit transition would
  // slide it to the viewport origin. Unmount it outright, which also clears Base UI's
  // active-trigger bookkeeping so the segment can open again when it comes back.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the popover handle and unmounts the Base UI popup before paint when its trigger is gone
  useLayoutEffect(() => {
    if (available) return;
    handle.close();
    actions.current?.unmount();
  }, [available, handle, actions]);
  return (
    <PopoverPopup side="top" sideOffset={6}>
      <SegmentPopover
        {...payload}
        badgeText={pickerInitials(payload.account, presentations)}
        now={now}
        onRedeem={(choice) => {
          handle.close();
          payload.redeem?.confirm(choice);
        }}
      />
    </PopoverPopup>
  );
}

/** Avatars shown before an account strip collapses into "+N". */
const ACCOUNT_STRIP_LIMIT = 12;

type RedeemState = ReturnType<typeof useResetCredit>;
type RedeemMap = ReadonlyMap<string, RedeemState>;

/** The account's own window for a pool window, or null when it does not report one. */
function accountWindow(window: LimitPoolWindow, accountKey: string) {
  return window.columns.find((column) => column.account.key === accountKey)?.window ?? null;
}

/** An account's tightest window: once it is empty, the account is out. */
function tightestWindow(windows: readonly LimitPoolWindow[], accountKey: string) {
  let lowest: LimitPoolMember["window"] | null = null;
  for (const window of windows) {
    const own = accountWindow(window, accountKey);
    if (own && (lowest === null || remainingPercent(own) < remainingPercent(lowest))) {
      lowest = own;
    }
  }
  return lowest;
}

// Dots sit on a grid of 2px cells on bars and rings alike.
const DOT_PX = 2;

const barDotPaths = new Map<string, string>();
function barDotPath(cols: number, rows: number) {
  const key = `${cols}:${rows}`;
  let path = barDotPaths.get(key);
  if (path === undefined) {
    if (barDotPaths.size > 64) barDotPaths.clear();
    path = ditherFadeBar(cols, rows, DOT_PX);
    barDotPaths.set(key, path);
  }
  return path;
}

/** What the next reset gives back on a bar: dots dense at the fill's end, thinning toward its own. */
function RefillDots({ width, color }: { readonly width: number; readonly color: string }) {
  const [box, setBox] = useState<HTMLSpanElement | null>(null);
  const [grid, setGrid] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sizes the dot grid to the stretch's measured DOM box; an unchanged cell count keeps the same state, so nothing redraws
  useLayoutEffect(() => {
    if (!box) return;
    const measure = () => {
      const rect = box.getBoundingClientRect();
      setGrid(`${Math.floor(rect.width / DOT_PX)}:${Math.ceil(rect.height / DOT_PX)}`);
    };
    measure();
    return observeResize(box, measure);
  }, [box]);
  const [cols = 0, rows = 0] = grid.split(":").map(Number);
  return (
    <span
      ref={setBox}
      aria-hidden
      className="pointer-events-none relative h-full shrink-0 overflow-hidden"
      style={{ width: `${width}%` }}
    >
      {cols > 0 && rows > 0 ? (
        <svg
          width={cols * DOT_PX}
          height={rows * DOT_PX}
          className="absolute start-0 top-0 rtl:-scale-x-100"
        >
          <path d={barDotPath(cols, rows)} fill={color} opacity={0.45} />
        </svg>
      ) : null}
    </span>
  );
}

function accountColor(account: LimitAccount, fallback: string): string {
  return normalizeProviderAccentColor(account.accentColor) ?? fallback;
}

/**
 * Hooks cannot run in a loop, so each redeemable account nests one scope that owns
 * its reset-credit state. The confirm and the outcome live here, outside the popover,
 * because the popover closes as the confirm opens.
 */
function RedeemScope({
  accounts,
  redeems = new Map(),
  children,
}: {
  readonly accounts: readonly LimitAccount[];
  readonly redeems?: RedeemMap;
  readonly children: (redeems: RedeemMap) => ReactNode;
}) {
  const [first, ...rest] = accounts;
  if (!first?.redeem) return children(redeems);
  return (
    <RedeemAccount
      key={first.key}
      account={first}
      environmentId={first.redeem.environmentId}
      rest={rest}
      redeems={redeems}
    >
      {children}
    </RedeemAccount>
  );
}

function RedeemAccount({
  account,
  environmentId,
  rest,
  redeems,
  children,
}: {
  readonly account: LimitAccount;
  readonly environmentId: NonNullable<LimitAccount["redeem"]>["environmentId"];
  readonly rest: readonly LimitAccount[];
  readonly redeems: RedeemMap;
  readonly children: (redeems: RedeemMap) => ReactNode;
}) {
  const redeem = useResetCredit(environmentId);
  const gt = useGT();
  return (
    <>
      <RedeemScope accounts={rest} redeems={new Map(redeems).set(account.key, redeem)}>
        {children}
      </RedeemScope>
      <ResetCreditDialog
        open={redeem.confirming}
        onOpenChange={redeem.setConfirming}
        choice={redeem.choice}
        onConfirm={(accessKey) => void redeem.redeem(accessKey)}
        disabled={!redeem.canManageProviders}
        keyPrompt={redeem.keyPrompt}
      />
      {redeem.busyKey !== null || redeem.status ? (
        <span role="status" className="col-span-full text-xs text-muted-foreground">
          <AccountName account={account} className="font-medium text-foreground" />{" "}
          {redeem.busyKey !== null ? gt`Using reset credit…` : redeem.status}
        </span>
      ) : null}
    </>
  );
}

/** One account in the strip: the ring fills with its tightest window, so the strip reads as health. */
function AccountDot({
  account,
  left,
  color,
  active,
  dimmed = false,
  plan,
  payload,
  onHover,
  onPin,
}: {
  readonly account: LimitAccount;
  readonly left: number | null;
  readonly color: string;
  readonly active: boolean;
  readonly dimmed?: boolean;
  readonly plan?: string | undefined;
  readonly payload: SegmentPayload | null;
  readonly onHover: (key: string | null) => void;
  readonly onPin: () => void;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const gt = useGT();
  const popover = use(SegmentPopoverContext) ?? undefined;
  const bankedLabel = useBankedResetsLabel();
  const banked = bankedResets(account);
  const name =
    account.displayName ??
    (account.email
      ? accountInitials(account.email)
      : (providerClients.get(account.driver)?.label ?? String(account.driver)));
  const dot = (
    <button
      type="button"
      aria-pressed={active}
      aria-label={[
        left === null
          ? name
          : showUsed
            ? gt`${{ name }}: ${{ used: usageLimitDisplayPercent(left, true) }}% used`
            : gt`${{ name }}: ${{ remaining: left }}% left`,
        banked ? bankedLabel(banked) : null,
      ]
        .filter(Boolean)
        .join(", ")}
      onClick={onPin}
      onPointerEnter={() => onHover(account.key)}
      onPointerLeave={() => onHover(null)}
      onFocus={() => onHover(account.key)}
      onBlur={() => onHover(null)}
      className={cn(
        "flex shrink-0 items-center gap-1.5 rounded-full outline-none transition-opacity focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        dimmed && "opacity-40",
      )}
    >
      {/* Only the badge greys out, so an empty account's banked resets stay visible. */}
      <span
        className={cn(
          "block transition-opacity",
          left === 0 && !dimmed && !active && "opacity-45 grayscale",
        )}
      >
        <AccountBadge account={account} name={name} left={left} color={color} />
      </span>
      {plan ? <span className="text-2xs text-muted-foreground">{plan}</span> : null}
      {banked ? (
        <span
          aria-hidden
          className="flex items-center gap-0.5 text-2xs font-semibold text-foreground tabular-nums"
        >
          <TicketIcon className="size-3" />
          {banked}
        </span>
      ) : null}
    </button>
  );
  return payload && popover ? (
    <PopoverTrigger handle={popover} payload={payload} openOnHover render={dot} />
  ) : (
    dot
  );
}

function accountPayload(
  windows: readonly LimitPoolWindow[],
  account: LimitAccount,
  redeems: RedeemMap,
): SegmentPayload | null {
  let tightest: { window: LimitPoolWindow; own: LimitPoolMember["window"] } | null = null;
  for (const window of windows) {
    const own = accountWindow(window, account.key);
    if (own && (tightest === null || remainingPercent(own) < remainingPercent(tightest.own))) {
      tightest = { window, own };
    }
  }
  if (!tightest) return null;
  return {
    account,
    window: tightest.own,
    unlimited: tightest.window.members.some(
      (member) => member.account.key === account.key && member.unlimited,
    ),
    reset: tightest.window.resets.find((reset) => reset.member.account.key === account.key),
    redeem: redeems.get(account.key) ?? null,
  };
}

const FOOTER_PLAN_LIMIT = 4;

/** Plans by account count, with the words every plan name starts with dropped ("Claude Max 5x" to "Max 5x"). */
function planCounts(accounts: readonly LimitAccount[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const { plan } of accounts) if (plan) counts.set(plan, (counts.get(plan) ?? 0) + 1);
  const words = [...counts.keys()].map((plan) => plan.split(" "));
  let shared = 0;
  while (
    words.length > 0 &&
    words.every((plan) => plan.length > shared + 1 && plan[shared] === words[0]![shared])
  ) {
    shared += 1;
  }
  return [...counts]
    .map(([plan, count]): [string, number] => [plan.split(" ").slice(shared).join(" "), count])
    .toSorted((a, b) => b[1] - a[1]);
}

function useBankedResetsLabel() {
  const gt = useGT();
  return (count: number) =>
    gt`${plural(
      { count },
      {
        one: part`${{ count }} reset credit banked`,
        other: part`${{ count }} reset credits banked`,
      },
    )}`;
}

function BankedResets({ count }: { readonly count: number }) {
  const label = useBankedResetsLabel();
  return (
    <span className="inline-flex items-center gap-0.5 font-semibold text-foreground tabular-nums">
      <TicketIcon aria-hidden className="size-3" />
      <span aria-hidden>{count}</span>
      <span className="sr-only">{label(count)}</span>
    </span>
  );
}

/** An account's initials inside a ring filled to what it has left, in the header and in bars. */
function AccountBadge({
  account,
  name,
  left,
  color,
}: {
  readonly account: LimitAccount;
  readonly name: string;
  readonly left: number | null;
  readonly color: string;
}) {
  const hue = account.email ? accountHue(account.email) : null;
  return (
    <span
      aria-hidden
      className="grid size-[26px] shrink-0 place-items-center rounded-full shadow-sm shadow-black/40"
      style={{
        background: `conic-gradient(${color} ${(left ?? 0) * 3.6}deg, var(--muted) 0)`,
      }}
    >
      {account.email && hue !== null ? (
        <span
          className="grid size-5 place-items-center rounded-full text-2xs leading-none font-semibold"
          style={{ backgroundColor: `oklch(0.85 0.08 ${hue})`, color: `oklch(0.35 0.1 ${hue})` }}
        >
          {accountInitials(account.email)}
        </span>
      ) : (
        <span className="grid size-5 place-items-center rounded-full bg-background">
          <ProviderInstanceIcon
            driverKind={account.driver}
            displayName={name}
            accentColor={account.accentColor}
            indicatorBackground="var(--background)"
            className="size-3.5"
            iconClassName="size-3 text-foreground/80"
          />
        </span>
      )}
    </span>
  );
}

/** The spoken summary of one account's share of a window, for its bar segment or ring arc. */
function useSegmentLabel() {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const gt = useGT();
  const m = useMessages();
  return (payload: SegmentPayload, now: number, windowLabel?: string) => {
    const { account, window, unlimited } = payload;
    const remaining = remainingPercent(window);
    const name =
      account.displayName ?? (account.email ? accountInitials(account.email) : account.driver);
    return [
      windowLabel,
      unlimited
        ? gt({ context: "an account has no cap in this usage window" })`${{ name }}: no limit`
        : showUsed
          ? gt`${{ name }}: ${{ used: usageLimitDisplayPercent(remaining, true) }}% used`
          : gt`${{ name }}: ${{ remaining }}% left`,
      formatResetsIn(window, now, m),
    ]
      .filter(Boolean)
      .join(", ");
  };
}

/** One account's share of a pool bar; hovering opens the shared account popover. */
function LineSegment({
  payload,
  now,
  width,
  color,
  opacity,
  onHover,
  spills = false,
  roundEnd = false,
}: {
  readonly payload: SegmentPayload;
  readonly now: number;
  readonly width: number;
  readonly color: string;
  readonly opacity: number;
  readonly onHover: (key: string | null) => void;
  /** Too narrow for its chip and figure, the bar's last segment draws them past its end instead. */
  readonly spills?: boolean;
  /** The bar's last fill, whose end rounds like the track. */
  readonly roundEnd?: boolean;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const popover = use(SegmentPopoverContext) ?? undefined;
  const segmentLabel = useSegmentLabel();
  const { account, window, unlimited } = payload;
  const remaining = remainingPercent(window);
  const name =
    account.displayName ?? (account.email ? accountInitials(account.email) : account.driver);
  const shown = usageLimitDisplayPercent(remaining, showUsed);
  const badge = (
    <span
      className={cn(
        "group-data-[dense]/pool:[&>span]:size-5 group-data-[dense]/pool:[&>span>span]:size-4",
        !spills && "hidden @min-[5rem]/segment:block",
      )}
    >
      <AccountBadge account={account} name={name} left={remaining} color={color} />
    </span>
  );
  const figure = <span>{unlimited ? <NoLimit /> : `${shown}%`}</span>;
  return (
    <PopoverTrigger
      handle={popover}
      payload={payload}
      openOnHover
      render={
        <button
          type="button"
          aria-label={segmentLabel(payload, now)}
          onPointerEnter={() => onHover(account.key)}
          onPointerLeave={() => onHover(null)}
          data-spills={spills || undefined}
          className="group/segment @container/segment relative flex h-full min-w-0 shrink-0 cursor-pointer items-center overflow-hidden border-e-2 data-spills:z-10 data-spills:overflow-visible border-background outline-none last:border-e-0 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          style={{ width: `${width}%` }}
        >
          <span
            aria-hidden
            className={cn(
              "absolute inset-0 rounded-xs transition-opacity group-data-[popup-open]/segment:opacity-70!",
              roundEnd && "rounded-e-lg",
            )}
            style={{ backgroundColor: color, opacity }}
          />
          <span
            aria-hidden
            className={cn(
              "relative z-10 hidden min-w-0 items-center gap-1 px-1.5 text-xs leading-none font-semibold whitespace-nowrap text-foreground tabular-nums text-shadow-xs text-shadow-background @min-[8rem]/segment:text-sm",
              spills ? "@min-[5rem]/segment:flex" : "@min-[3rem]/segment:flex",
            )}
          >
            {badge}
            {figure}
          </span>
          {spills ? (
            <span
              aria-hidden
              className="absolute start-full z-20 ms-1 flex items-center gap-1 rounded-full py-px ps-px pe-1.5 text-xs leading-none font-semibold whitespace-nowrap tabular-nums @min-[5rem]/segment:hidden"
              style={{ color, backgroundColor: "var(--color-muted)" }}
            >
              {badge}
              {figure}
            </span>
          ) : null}
        </button>
      }
    />
  );
}

// No spend and no reset clock means the window has not started, unlike a window whose clock is unknown.
function windowNotStarted(window: LimitPoolWindow): boolean {
  return (
    window.pace === null &&
    window.members.length > 0 &&
    window.members.every((member) => member.window.usedPercent === 0 && !member.window.resetsAt)
  );
}

type FillSegment = { readonly payload: SegmentPayload; readonly width: number };
type WindowFill = ReturnType<typeof windowFill>;

/** What a window's bar or ring draws: account segments, the refill band, the headline, and pace. */
function windowFill(
  window: LimitPoolWindow,
  pinned: LimitAccount | undefined,
  showUsed: boolean,
  now: number,
  redeems: RedeemMap,
) {
  const restores = new Map(window.resets.map((reset) => [reset.member.account.key, reset]));
  const uncapped = new Set(
    window.members.flatMap((member) => (member.unlimited ? [member.account.key] : [])),
  );
  const payloadFor = (
    account: LimitAccount,
    accountWindow: LimitPoolMember["window"],
  ): SegmentPayload => ({
    account,
    window: accountWindow,
    unlimited: uncapped.has(account.key),
    reset: restores.get(account.key),
    redeem: redeems.get(account.key) ?? null,
  });
  const own = pinned ? accountWindow(window, pinned.key) : null;
  const ownLeft = own ? remainingPercent(own) : null;
  const percent = pinned
    ? ownLeft === null
      ? null
      : usageLimitDisplayPercent(ownLeft, showUsed)
    : usageLimitDisplayPercent(window.remainingPercent, showUsed);
  // Widest segment first, so the fill reads from the start; used mode stacks what each account spent.
  // A segment's width is its percent scaled by its plan's share of the pool, matching the headline.
  const segments: readonly FillSegment[] = pinned
    ? own && percent !== null
      ? [{ payload: payloadFor(pinned, own), width: percent }]
      : []
    : window.members
        .map((member) => ({
          payload: payloadFor(member.account, member.window),
          width:
            usageLimitDisplayPercent(remainingPercent(member.window), showUsed) *
            (window.shares.get(member.account.key) ?? 0),
        }))
        .toSorted((a, b) => b.width - a.width);
  const nextRefill = window.resets.find((reset) => reset.at > now && reset.restoresPercent > 0);
  const filled = segments.reduce((sum, { width }) => sum + width, 0);
  return {
    segments,
    own,
    percent,
    nextRefill,
    filled,
    // The dotted space after the fill is what the next reset gives back.
    refill:
      pinned || showUsed || !nextRefill ? 0 : Math.min(nextRefill.restoresPercent, 100 - filled),
    pace:
      pinned || window.paceRemainingPercent === null
        ? null
        : usageLimitDisplayPercent(window.paceRemainingPercent, showUsed),
    out: pinned ? ownLeft === 0 : window.columns.length > 0 && window.remainingPercent === 0,
  };
}

function PoolWindowLine({
  window,
  label,
  description,
  pinned,
  focus,
  color,
  now,
  redeems,
  onHover,
  stacked = false,
  labelPrefix,
}: {
  readonly window: LimitPoolWindow;
  readonly label: string;
  readonly description: string | undefined;
  readonly pinned: LimitAccount | undefined;
  readonly focus: string | null;
  readonly color: string;
  readonly now: number;
  readonly redeems: RedeemMap;
  readonly onHover: (key: string | null) => void;
  /** Label and figure over the bar, refill under it, for a narrow card. */
  readonly stacked?: boolean;
  /** A heading shared with neighbouring windows, shown above them and kept only for readers. */
  readonly labelPrefix?: string;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const gt = useGT();
  const m = useMessages();
  const slots = window.columns.length;
  const { segments, own, percent, nextRefill, refill, out, pace } = windowFill(
    window,
    pinned,
    showUsed,
    now,
    redeems,
  );
  const capped =
    window.kind === "monthly"
      ? window.columns.filter((column) => !column.window && column.account.limits.zeroSpendCap)
          .length
      : 0;
  const credits = pinned && own ? (pinned.limits.resetCredits?.availableCount ?? 0) : 0;
  // A card bar keeps the widest accounts and the hovered one; the rest share one piece.
  const grouping = stacked && segments.length > ACCOUNT_PIECE_LIMIT;
  const kept = grouping
    ? segments.filter(
        (segment, index) =>
          index < ACCOUNT_PIECE_LIMIT - 1 || segment.payload.account.key === focus,
      )
    : segments;
  const others = grouping ? segments.filter((segment) => !kept.includes(segment)) : [];
  const [barRef, paceMark] = usePaceMark(pace);
  // A stacked bar matches its ring on the dial, so it keeps the window's color for every account.
  const segmentColor = (account: LimitAccount) => (stacked ? color : accountColor(account, color));
  const figure = percent === null ? "–" : `${percent}%`;
  const paceSlot = (
    <PaceSlot
      pace={pinned ? null : window.pace}
      notStarted={!pinned && windowNotStarted(window)}
      className={stacked ? "size-3.5" : "ms-auto size-4"}
      iconClassName={stacked ? "size-3.5" : "size-4"}
    />
  );
  const bar = (
    <div
      ref={barRef}
      className={cn(
        "relative min-w-0",
        stacked ? "h-6" : "h-full max-h-10 min-h-6 max-sm:order-last max-sm:col-span-2",
      )}
    >
      {/* Stacked bottom to top: the sunken track, fills, the pace tick, then badges and figures. */}
      <div className="absolute inset-0 isolate flex overflow-hidden rounded-lg bg-muted inset-shadow-sm inset-shadow-black/25 dark:inset-shadow-black/50">
        {kept.map(({ payload, width }, index) => (
          <LineSegment
            key={payload.account.key}
            payload={payload}
            now={now}
            width={width}
            color={segmentColor(payload.account)}
            opacity={
              pinned
                ? 0.5
                : focus === null
                  ? index % 2 === 0
                    ? 0.45
                    : 0.32
                  : focus === payload.account.key
                    ? 0.7
                    : 0.12
            }
            onHover={pinned ? () => undefined : onHover}
            spills={
              others.length === 0 && index === kept.length - 1 && (kept.length === 1 || width > 0)
            }
            roundEnd={others.length === 0 && index === kept.length - 1 && refill <= 0}
          />
        ))}
        {others.length > 0 ? (
          <SharedTooltipTrigger
            render={
              <span
                className={cn(
                  "relative z-10 flex h-full shrink-0 items-center rounded-xs ps-1 text-xs leading-none font-semibold whitespace-nowrap text-foreground tabular-nums text-shadow-xs text-shadow-background",
                  refill <= 0 && "rounded-e-lg",
                )}
                style={{ width: `${others.reduce((sum, { width }) => sum + width, 0)}%` }}
              />
            }
            label={others
              .map(
                ({ payload }) =>
                  `${accountShortName(payload.account)} ${usageLimitDisplayPercent(remainingPercent(payload.window), showUsed)}%`,
              )
              .join(", ")}
          >
            <span
              aria-hidden
              className="absolute inset-0 rounded-[inherit]"
              style={{ backgroundColor: color, opacity: focus === null ? 0.32 : 0.12 }}
            />
            <span className="relative">+{others.length}</span>
          </SharedTooltipTrigger>
        ) : null}
        {refill > 0 ? <RefillDots width={refill} color={color} /> : null}
        {paceMark ? (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 border-y-4 border-foreground bg-foreground/20"
            style={paceMark.tick}
          />
        ) : null}
      </div>
    </div>
  );
  const trailing = (
    <span
      className={cn(
        "flex min-w-0 items-center justify-end gap-1.5 truncate text-xs whitespace-nowrap text-muted-foreground tabular-nums",
        stacked &&
          "gap-1 text-3xs *:min-w-0 *:text-muted-foreground @min-[17rem]/row:gap-1.5 @min-[17rem]/row:text-2xs",
      )}
    >
      {pinned ? (
        own ? (
          <>
            {formatResetsIn(own, now, m)}
            {credits ? (
              <span className="inline-flex items-center gap-0.5 font-semibold text-foreground">
                <TicketIcon className="size-3" aria-hidden />
                {credits}
              </span>
            ) : null}
          </>
        ) : (
          gt({ context: "an account does not report this usage window" })`Not reported`
        )
      ) : (
        <>
          {nextRefill ? (
            <T context="usage limit refill">
              <span className="min-w-[7ch] grow text-start text-foreground">
                ↻ +<Var>{nextRefill.restoresPercent}</Var>%
              </span>{" "}
              <span className="min-w-[7ch] text-end">
                <Var>{formatDuration(nextRefill.at - now, m)}</Var>
              </span>
            </T>
          ) : slots === 1 && window.members[0] ? (
            formatResetsIn(window.members[0].window, now, m)
          ) : null}
          {capped > 0 ? <span>{gt`${{ count: capped }} at $0 cap`}</span> : null}
        </>
      )}
    </span>
  );
  if (stacked) {
    const labelClassName = cn(
      "min-w-0 truncate text-xs leading-tight text-foreground",
      pinned && !own && "opacity-40",
    );
    const shown = (
      <>
        {labelPrefix ? <span className="sr-only">{labelPrefix} </span> : null}
        {labelPrefix ? label.slice(labelPrefix.length).trimStart() : label}
      </>
    );
    return (
      <div className="@container/row flex min-w-0 flex-col gap-1">
        <span className="flex min-w-0 items-end gap-1.5">
          {description ? (
            <SharedTooltipTrigger render={<span className={labelClassName} />} label={description}>
              {shown}
            </SharedTooltipTrigger>
          ) : (
            <span className={labelClassName}>{shown}</span>
          )}
          <span className="ms-auto shrink-0">{trailing}</span>
          {paceSlot}
          <span
            className={cn(
              "shrink-0 text-base leading-none font-semibold tabular-nums",
              percent === null && "text-muted-foreground",
            )}
            style={percent === null ? undefined : { color }}
          >
            {figure}
          </span>
        </span>
        {bar}
      </div>
    );
  }
  return (
    <div className="col-span-full grid grid-cols-subgrid items-center gap-y-1.5 max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-x-3">
      <span className="flex min-w-0 items-center gap-2">
        <span
          className={cn(
            "w-12 shrink-0 text-base font-semibold tabular-nums max-sm:w-[4ch] max-sm:text-sm",
            percent === null
              ? "text-muted-foreground"
              : out
                ? "text-destructive-foreground"
                : "text-foreground",
          )}
        >
          {figure}
        </span>
        <span
          className={cn(
            "text-sm text-muted-foreground max-sm:text-xs max-sm:leading-tight",
            pinned && !own && "opacity-40",
          )}
        >
          {label}
        </span>
        {paceSlot}
      </span>
      {bar}
      {trailing}
      {description ? (
        <p className="col-span-full text-xs text-muted-foreground max-sm:order-last">
          {description}
        </p>
      ) : null}
    </div>
  );
}

const RING_COLORS = [
  "var(--stillwater-accent-hover, #499fae)",
  "var(--stillwater-warning, #d6aa52)",
  "#b797df",
  "#e48670",
];

const ringColor = (index: number) => RING_COLORS[index % RING_COLORS.length]!;

const windowKey = (window: LimitPoolWindow) => `${window.kind}:${window.id}`;

/**
 * A ring piece as a filled outline around (c, c), clockwise from the top in percent of a turn. A
 * rounded end is a half circle inside the piece, so the piece keeps its true length either way.
 */
function sectorPath(
  c: number,
  r: number,
  width: number,
  from: number,
  to: number,
  roundStart: boolean,
  roundEnd: boolean,
): string {
  const outer = r + width / 2;
  const inner = r - width / 2;
  const cap = (width / 2 / (2 * Math.PI * r)) * 100;
  const a = from + (roundStart ? cap : 0);
  const b = Math.max(a, to - (roundEnd ? cap : 0));
  const at = (radius: number, percent: number) => {
    const angle = (percent / 50) * Math.PI - Math.PI / 2;
    return `${(c + radius * Math.cos(angle)).toFixed(2)} ${(c + radius * Math.sin(angle)).toFixed(2)}`;
  };
  if (b - a >= 99.99) {
    return [outer, inner]
      .map(
        (radius, index) =>
          `M${at(radius, 0)} A${radius} ${radius} 0 1 ${1 - index} ${at(radius, 50)} A${radius} ${radius} 0 1 ${1 - index} ${at(radius, 0)}Z`,
      )
      .join(" ");
  }
  const large = b - a > 50 ? 1 : 0;
  const half = width / 2;
  return [
    `M${at(outer, a)}`,
    `A${outer} ${outer} 0 ${large} 1 ${at(outer, b)}`,
    roundEnd ? `A${half} ${half} 0 0 1 ${at(inner, b)}` : `L${at(inner, b)}`,
    `A${inner} ${inner} 0 ${large} 0 ${at(inner, a)}`,
    roundStart ? `A${half} ${half} 0 0 1 ${at(outer, a)}` : "",
    "Z",
  ].join(" ");
}

/** Accounts a ring or card bar draws one by one; past this many, the smallest share one piece. */
const ACCOUNT_PIECE_LIMIT = 4;

/**
 * One window as a ring in the bar's language: solid arcs for what each account has left, fading
 * dots for what the next reset gives back, and a notch across the ring for pace.
 */
function RingArcs({
  c,
  r,
  stroke,
  cell,
  fill,
  color,
  clipId,
  renderSegment,
  mergeCrowd = false,
}: {
  readonly c: number;
  readonly r: number;
  readonly stroke: number;
  /** View box units per dot cell, so the dots stay 2px at any size. */
  readonly cell: number;
  readonly fill: WindowFill;
  readonly color: string;
  readonly clipId: string;
  readonly renderSegment?: (segment: FillSegment, path: string) => ReactNode;
  /** Past the account limit, draw one piece instead of the widest few plus the rest. */
  readonly mergeCrowd?: boolean;
}) {
  const visible = fill.segments
    .filter(({ width }) => width > 0.05)
    .map((segment): { segment: FillSegment | null; width: number } => ({
      segment,
      width: segment.width,
    }));
  const grouped =
    visible.length > ACCOUNT_PIECE_LIMIT
      ? [
          ...visible.slice(0, mergeCrowd ? 0 : ACCOUNT_PIECE_LIMIT - 1),
          {
            segment: null,
            width: visible
              .slice(mergeCrowd ? 0 : ACCOUNT_PIECE_LIMIT - 1)
              .reduce((sum, { width }) => sum + width, 0),
          },
        ]
      : visible;
  const refill = fill.refill > 0.1 ? Math.min(100 - fill.filled, fill.refill) : 0;
  // Pieces leave a small gap between rounded ends. Only a full ring keeps its top flush so it reads
  // as one loop, and a piece too short for two caps keeps flat ends so 1% never reads as 3%.
  const cap = (stroke / 2 / (2 * Math.PI * r)) * 100;
  const halfGap = 0.5;
  const closed = fill.filled >= 99.9;
  const pieces = grouped.flatMap(({ segment, width }, index) => {
    const from = grouped.slice(0, index).reduce((sum, entry) => sum + entry.width, 0);
    const first = index === 0;
    const last = index === grouped.length - 1;
    const start = from + (first ? 0 : halfGap);
    const end = from + width - (last ? 0 : halfGap);
    let roundStart = !(closed && first);
    let roundEnd = !(closed && last);
    if (end - start < (roundStart ? cap : 0) + (roundEnd ? cap : 0) + 0.05) {
      roundStart = false;
      roundEnd = false;
    }
    return end - start > 0.1
      ? [
          {
            segment,
            roundStart,
            roundEnd,
            path: sectorPath(c, r, stroke, start, end, roundStart, roundEnd),
          },
        ]
      : [];
  });
  const firstPiece = pieces[0];
  const lastPiece = pieces.at(-1);
  // The dots start under the fill's round end, and a hairline in the card's color keeps that end clear.
  const lead = lastPiece?.roundEnd ? cap : 0;
  const filled = fill.filled;
  // oxlint-disable-next-line t3code/no-manual-memo -- a ring's dots are thousands of cells; hover re-renders must not redraw them
  const dots = useMemo(
    () =>
      refill > 0
        ? ditherArc(
            c,
            r,
            stroke,
            cell,
            (filled - lead) / 100,
            (filled + refill) / 100,
            filled / 100,
          )
        : "",
    [c, r, stroke, cell, filled, refill, lead],
  );
  const hairline = cell * 0.75;
  const hairlinePercent = (hairline / (2 * Math.PI * r)) * 100;
  return (
    <>
      <defs>
        <clipPath id={clipId}>
          <path d={sectorPath(c, r, stroke, 0, 100, false, false)} />
        </clipPath>
      </defs>
      <circle cx={c} cy={c} r={r} stroke={color} strokeWidth={stroke} opacity=".14" />
      {dots ? (
        <path d={dots} fill={color} clipPath={`url(#${clipId})`} className="pointer-events-none" />
      ) : null}
      {dots && firstPiece && lastPiece ? (
        <path
          d={sectorPath(
            c,
            r,
            stroke + hairline * 2,
            -hairlinePercent,
            filled + hairlinePercent,
            firstPiece.roundStart,
            lastPiece.roundEnd,
          )}
          fill="var(--card)"
          className="pointer-events-none"
        />
      ) : null}
      {pieces.map(({ segment, path }) =>
        segment && renderSegment ? (
          renderSegment(segment, path)
        ) : (
          <path key={segment?.payload.account.key ?? "others"} d={path} fill={color} />
        ),
      )}
      {fill.pace !== null ? (
        <g transform={`rotate(${fill.pace * 3.6 - 90} ${c} ${c})`} className="pointer-events-none">
          <path
            d={`M${c + r - stroke / 2 - 2} ${c} h${stroke + 4}`}
            stroke="var(--card)"
            strokeWidth={stroke / 3.2}
          />
          <path
            d={`M${c + r - stroke / 2 - 1.5} ${c} h${stroke + 3}`}
            stroke="var(--foreground)"
            strokeWidth={stroke / 7}
          />
        </g>
      ) : null}
    </>
  );
}

/** View box units per 2px dot cell of a square SVG `viewBox` units wide, from its drawn size. */
function useDotCell(viewBox: number) {
  const [svg, setSvg] = useState<SVGSVGElement | null>(null);
  const [drawn, setDrawn] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the SVG's DOM size so ring dots match the bars' 2px cells; sizes snap to 4px so a resize redraws rarely
  useLayoutEffect(() => {
    if (!svg) return;
    const measure = () => {
      const rect = svg.getBoundingClientRect();
      setDrawn(Math.round(Math.min(rect.width, rect.height) / 4) * 4);
    };
    measure();
    return observeResize(svg, measure);
  }, [svg]);
  return [setSvg, (DOT_PX * viewBox) / (drawn > 0 ? drawn : 192)] as const;
}

/** A DOM id usable inside an SVG `url(#…)` reference. */
function useSvgId() {
  return `ring${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
}

function QuotaDial({
  pool,
  windows,
  fills,
  dense,
  activeWindow,
  onHoverWindow,
}: {
  readonly pool: LimitPool;
  readonly windows: readonly LimitPoolWindow[];
  readonly fills: readonly WindowFill[];
  readonly dense: boolean;
  readonly activeWindow: string | null;
  readonly onHoverWindow: (key: string | null) => void;
}) {
  const id = useSvgId();
  const [dialRef, dialCell] = useDotCell(200);
  // Four or more rings get thinner tracks, so the innermost one keeps room around the logo.
  const pitch = Math.min(windows.length >= 4 ? 13 : 16, 60 / windows.length);
  const stroke = pitch * (windows.length >= 4 ? 0.6 : 0.72);
  const freeRadius = 92 - windows.length * pitch;
  const logo = Math.min(23, freeRadius * 0.55);
  // Four rings of refill dots drown the fills, so only the tightest window keeps its band.
  const tightest = windows.reduce(
    (best, window, index) =>
      window.remainingPercent < windows[best]!.remainingPercent ? index : best,
    0,
  );
  return (
    <div
      aria-hidden
      className={cn(
        "relative grid min-h-0 min-w-0 place-items-center [container-type:size]",
        !dense && "@min-[54rem]/board:h-48 @min-[54rem]/board:w-full",
      )}
    >
      <svg ref={dialRef} viewBox="0 0 200 200" className="absolute size-full" fill="none">
        <circle
          cx="100"
          cy="100"
          r="97"
          stroke="currentColor"
          opacity=".38"
          strokeWidth="3"
          pathLength="120"
          strokeDasharray=".22 1.78"
        />
        {windows.map((window, index) => (
          <g
            key={windowKey(window)}
            className="cursor-default transition-opacity"
            opacity={activeWindow === null || activeWindow === windowKey(window) ? 1 : 0.2}
            onPointerEnter={() => onHoverWindow(windowKey(window))}
            onPointerLeave={() => onHoverWindow(null)}
          >
            <RingArcs
              c={100}
              r={92 - index * pitch - stroke / 2}
              stroke={stroke}
              fill={
                windows.length >= 4 && index !== tightest
                  ? { ...fills[index]!, refill: 0 }
                  : fills[index]!
              }
              cell={dialCell}
              color={ringColor(index)}
              clipId={`${id}-${index}`}
              mergeCrowd
            />
          </g>
        ))}
      </svg>
      <span
        className="pointer-events-none absolute flex items-center justify-center"
        style={{ width: `${logo}cqmin`, height: `${logo}cqmin` }}
      >
        <ProviderInstanceIcon
          driverKind={pool.driver}
          displayName={poolLabel(pool)}
          indicatorBackground="var(--card)"
          className="size-full"
          iconClassName="size-full text-foreground"
        />
      </span>
    </div>
  );
}

/** One window as its own ring: the figure inside, its label and next refill under it. */
function WindowGauge({
  window,
  label,
  description,
  fill,
  color,
  now,
  pinned,
  dimmed,
  onHoverWindow,
  onHoverAccount,
  labelPrefix,
}: {
  readonly window: LimitPoolWindow;
  readonly label: string;
  readonly labelPrefix?: string;
  readonly description: string | undefined;
  readonly fill: WindowFill;
  readonly color: string;
  readonly now: number;
  readonly pinned: boolean;
  readonly dimmed: boolean;
  readonly onHoverWindow: (key: string | null) => void;
  readonly onHoverAccount: (key: string | null) => void;
}) {
  const popover = use(SegmentPopoverContext) ?? undefined;
  const segmentLabel = useSegmentLabel();
  const gt = useGT();
  const m = useMessages();
  const id = useSvgId();
  const [gaugeRef, gaugeCell] = useDotCell(100);
  const unlimited = window.members.length > 0 && window.members.every((member) => member.unlimited);
  const stroke = 9;
  const resetAt = window.resets.find((reset) => reset.at > now)?.at;
  const labelClassName = "line-clamp-2 min-w-0 text-xs leading-tight text-balance text-foreground";
  const shownLabel = (
    <>
      {labelPrefix ? <span className="sr-only">{labelPrefix} </span> : null}
      {labelPrefix ? label.slice(labelPrefix.length).trimStart() : label}
    </>
  );
  return (
    <div
      onPointerEnter={() => onHoverWindow(windowKey(window))}
      onPointerLeave={() => onHoverWindow(null)}
      className={cn(
        "row-span-3 grid min-w-0 grid-rows-subgrid justify-items-center gap-y-1 text-center transition-opacity",
        dimmed && "opacity-35",
      )}
    >
      <div className="@container/gauge relative aspect-square w-full max-w-44">
        <svg
          ref={gaugeRef}
          viewBox="0 0 100 100"
          className="absolute inset-0 size-full"
          fill="none"
        >
          <RingArcs
            c={50}
            r={50 - stroke / 2 - 3}
            stroke={stroke}
            cell={gaugeCell}
            fill={fill}
            color={color}
            clipId={id}
            renderSegment={(segment, path) => (
              <PopoverTrigger
                key={segment.payload.account.key}
                handle={popover}
                payload={segment.payload}
                openOnHover
                nativeButton={false}
                render={
                  <path
                    d={path}
                    fill={color}
                    role="button"
                    tabIndex={0}
                    aria-label={segmentLabel(segment.payload, now, label)}
                    onPointerEnter={() => onHoverAccount(segment.payload.account.key)}
                    onPointerLeave={() => onHoverAccount(null)}
                    onFocus={() => onHoverWindow(windowKey(window))}
                    onBlur={() => onHoverWindow(null)}
                    className="cursor-pointer outline-none focus-visible:stroke-foreground data-[popup-open]:opacity-75"
                  />
                }
              />
            )}
          />
        </svg>
        <span
          className={cn(
            "pointer-events-none absolute inset-0 grid place-items-center text-sm @min-[5.5rem]/gauge:text-lg @min-[8rem]/gauge:text-2xl leading-none font-semibold tabular-nums",
            fill.percent === null && "text-muted-foreground",
          )}
          style={fill.percent === null ? undefined : { color }}
        >
          {fill.percent === null ? "–" : unlimited ? "∞" : `${fill.percent}%`}
        </span>
        <PaceSlot
          pace={pinned ? null : window.pace}
          notStarted={!pinned && windowNotStarted(window)}
          className="absolute inset-x-0 bottom-[26%] mx-auto size-3.5"
          iconClassName="size-3.5"
        />
      </div>
      {description ? (
        <SharedTooltipTrigger render={<span className={labelClassName} />} label={description}>
          {shownLabel}
        </SharedTooltipTrigger>
      ) : (
        <span className={labelClassName}>{shownLabel}</span>
      )}
      <span className="text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
        {unlimited ? (
          <NoLimit />
        ) : pinned ? (
          fill.own ? (
            formatResetsIn(fill.own, now, m)
          ) : (
            gt({ context: "an account does not report this usage window" })`Not reported`
          )
        ) : fill.nextRefill ? (
          `↻ +${fill.nextRefill.restoresPercent}% · ${formatDuration(fill.nextRefill.at - now, m)}`
        ) : resetAt ? (
          `↻ ${formatDuration(resetAt - now, m)}`
        ) : null}
      </span>
    </div>
  );
}

type ExternalUsageLink = ReturnType<typeof collectExternalUsageLinks>[number];

function ExternalUsageMessage({ link }: { readonly link: ExternalUsageLink }) {
  return link.url === CHATGPT_USAGE_URL ? (
    <T>
      T3 Code cannot show limits for ChatGPT connections. View your usage in ChatGPT, or use a Codex
      CLI subscription login to see limits here.
    </T>
  ) : (
    (link.message ?? null)
  );
}

function ManageUsageButton({ link }: { readonly link: ExternalUsageLink }) {
  const gt = useGT();
  return (
    <Button
      variant="ghost-muted"
      size="xs"
      onClick={() => void ensureLocalApi().shell.openExternal(link.url)}
    >
      {gt`Manage usage`}
      <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
    </Button>
  );
}

/** A provider that already has limit bars keeps its external usage note behind an info button. */
function ExternalUsageInfo({ link }: { readonly link: ExternalUsageLink }) {
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        render={<Button size="icon-micro" variant="ghost-muted" aria-label={link.label} />}
      >
        <InfoIcon className="size-3.5" />
      </PopoverTrigger>
      <PopoverPopup
        side="bottom"
        align="start"
        width="md"
        padding="compact"
        aria-label={link.label}
      >
        <div className="flex flex-col items-start gap-1.5 text-xs">
          <p className="text-foreground">
            <ExternalUsageMessage link={link} />
          </p>
          <p className="break-words text-muted-foreground">{link.accounts.join(", ")}</p>
          <span className="-ms-2">
            <ManageUsageButton link={link} />
          </span>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function OtherModelsMenu({
  label,
  checked,
  onCheckedChange,
  className,
}: {
  readonly label: string;
  readonly checked: boolean;
  readonly onCheckedChange: (show: boolean) => void;
  readonly className?: string;
}) {
  const gt = useGT();
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="ghost-muted"
            size="icon-xs"
            className={className}
            aria-label={gt`More actions for ${{ label }}`}
          />
        }
      >
        <EllipsisIcon className="size-3.5" />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuCheckboxItem variant="switch" checked={checked} onCheckedChange={onCheckedChange}>
          {gt`Other models`}
        </MenuCheckboxItem>
      </MenuPopup>
    </Menu>
  );
}

/** A hub-announced usage boost, such as "2× until Jan 3", beside the provider's name. */
function PromotionChip({
  promotion,
  now,
}: {
  readonly promotion: UsagePromotion;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const endsAt = new Date(promotion.endsAt);
  const endDay = endsAt.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const endTime = formatUpcomingTimestamp(promotion.endsAt, timestampFormat, now, undefined, m);
  const multiplier = `${promotion.multiplier}×`;
  const summary = gt({
    context: "a provider's usage promotion, such as 'Holiday usage: 2× usage until Jan 3, 4:00 PM'",
  })`${promotion.label}: ${multiplier} usage until ${endTime}`;
  const chipClassName =
    "inline-flex shrink-0 items-center gap-1 rounded-sm bg-primary/12 px-1.5 py-0.5 text-2xs leading-none text-muted-foreground tabular-nums";
  const settingsUrl = promotion.settingsUrl;
  return (
    <SharedTooltipTrigger
      render={
        settingsUrl ? (
          <button
            type="button"
            className={cn(
              chipClassName,
              "cursor-pointer outline-none transition-colors hover:bg-primary/20 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            )}
            onClick={() => void ensureLocalApi().shell.openExternal(settingsUrl)}
          />
        ) : (
          <span className={chipClassName} />
        )
      }
      label={
        settingsUrl ? (
          <>
            <span className="block">{summary}</span>
            <span className="block text-muted-foreground">
              <T>Click to change or turn it off in cpaxi.</T>
            </span>
          </>
        ) : (
          summary
        )
      }
    >
      <span className="font-semibold text-primary">{multiplier}</span>
      <T context="when a usage promotion ends, as a short date">
        until <Var>{endDay}</Var>
      </T>
      {settingsUrl ? <ExternalLinkIcon aria-hidden className="size-3" /> : null}
    </SharedTooltipTrigger>
  );
}

type PoolSectionProps = {
  readonly timestampFormat: import("@t3tools/contracts/settings").TimestampFormat;
  readonly pool: LimitPool;
  readonly now: number;
  readonly showOtherModels: boolean;
  readonly onShowOtherModelsChange: (show: boolean) => void;
  readonly links: readonly ExternalUsageLink[];
  readonly promotions: readonly UsagePromotion[];
  readonly dense: boolean;
  readonly layout: LimitsLayout;
};

function poolLabel(pool: LimitPool): string {
  return providerClients.get(pool.driver)?.label ?? String(pool.driver);
}

/** A pool section with a grip before its heading; Alt+Up/Down on the grip moves it too. */
function SortablePoolSection(
  props: PoolSectionProps & { readonly onMoveBy: (driver: string, step: -1 | 1) => void },
) {
  const gt = useGT();
  const sortable = useSortable({ id: props.pool.driver });
  const { onKeyDown: sortableKeyDown, ...listeners } = sortable.listeners ?? {};
  const handle = (
    <button
      type="button"
      ref={sortable.setActivatorNodeRef}
      {...sortable.attributes}
      {...listeners}
      data-limit-pool-reorder-handle={props.pool.driver}
      aria-label={gt`Reorder ${{ model: poolLabel(props.pool) }}`}
      onKeyDown={(event) => {
        if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
          event.preventDefault();
          props.onMoveBy(props.pool.driver, event.key === "ArrowUp" ? -1 : 1);
          return;
        }
        sortableKeyDown?.(event);
      }}
      className="-ms-1 flex h-5 w-4 cursor-grab touch-none items-center justify-center rounded-sm text-muted-foreground opacity-50 outline-none transition-opacity group-hover/pool:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:cursor-grabbing aria-pressed:opacity-100 pointer-coarse:opacity-100"
    >
      <GripVerticalIcon aria-hidden className="size-4" />
    </button>
  );
  return (
    <PoolSection
      {...props}
      dragHandle={handle}
      sectionRef={sortable.setNodeRef}
      sectionStyle={{
        transform: DndCSS.Translate.toString(sortable.transform),
        transition: sortable.transition,
      }}
      dragging={sortable.isDragging}
    />
  );
}

/**
 * The leading phrase that runs of neighbouring window labels share, such as "Claude and GPT" for
 * "Claude and GPT Session" and "Claude and GPT Weekly", per window; undefined outside a run.
 */
function sharedLabelPrefixes(labels: readonly string[]): readonly (string | undefined)[] {
  const prefixes: (string | undefined)[] = labels.map(() => undefined);
  const words = labels.map((label) => label.split(" "));
  let index = 0;
  while (index < labels.length - 1) {
    const [first, second] = [words[index]!, words[index + 1]!];
    let shared = 0;
    while (
      shared < first.length - 1 &&
      shared < second.length - 1 &&
      first[shared] === second[shared]
    ) {
      shared += 1;
    }
    if (shared === 0) {
      index += 1;
      continue;
    }
    const prefix = first.slice(0, shared).join(" ");
    let end = index;
    while (
      end < labels.length &&
      words[end]!.length > shared &&
      labels[end]!.startsWith(`${prefix} `)
    ) {
      prefixes[end] = prefix;
      end += 1;
    }
    index = end;
  }
  return prefixes;
}

function PoolSection({
  timestampFormat,
  pool,
  now,
  links,
  showOtherModels,
  onShowOtherModelsChange,
  promotions,
  dense,
  layout,
  dragHandle,
  sectionRef,
  sectionStyle,
  dragging,
}: PoolSectionProps & {
  readonly dragHandle?: ReactNode;
  readonly sectionRef?: Ref<HTMLElement>;
  readonly sectionStyle?: CSSProperties;
  readonly dragging?: boolean;
}) {
  const color = barColor(pool.driver);
  const label = poolLabel(pool);
  const { windows, hasOtherModels } = limitPageWindows(pool, showOtherModels);
  const gt = useGT();
  const m = useMessages();
  const [pinnedKey, setPinnedKey] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  // The window under the pointer in a ring card: its ring and row stay lit.
  const [hoveredWindow, setHoveredWindow] = useState<string | null>(null);
  const windowDimmed = (window: LimitPoolWindow) =>
    hoveredWindow !== null && hoveredWindow !== windowKey(window);
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const [showAll, setShowAll] = useState(false);
  // Most headroom first, so the account to switch to leads the strip.
  const accounts = pool.accounts
    .map((account) => {
      const lowest = tightestWindow(windows, account.key);
      return { account, lowest, left: lowest ? remainingPercent(lowest) : null };
    })
    .toSorted((a, b) => (b.left ?? -1) - (a.left ?? -1));
  const usable = accounts.filter(({ left }) => left !== 0).length;
  const pinned = accounts.find(({ account }) => account.key === pinnedKey)?.account;
  const focus = pinned?.key ?? hovered;
  const multi = accounts.length > 1;
  const strip = showAll ? accounts : accounts.slice(0, ACCOUNT_STRIP_LIMIT);
  const windowDetails = (window: LimitPoolWindow) => {
    const details =
      pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool, m) : undefined;
    return { label: details?.label ?? window.label, description: details?.description };
  };
  const hiddenBanked = accounts
    .slice(ACCOUNT_STRIP_LIMIT)
    .reduce((sum, { account }) => sum + bankedResets(account), 0);
  const accountStrip = (redeems: RedeemMap) => (
    <>
      {strip.map(({ account, left }) => (
        <AccountDot
          key={account.key}
          account={account}
          left={left}
          payload={accountPayload(windows, account, redeems)}
          color={accountColor(account, color)}
          active={focus === account.key}
          dimmed={focus !== null && focus !== account.key}
          onHover={setHovered}
          onPin={() => setPinnedKey((key) => (key === account.key ? null : account.key))}
        />
      ))}
      {accounts.length > ACCOUNT_STRIP_LIMIT ? (
        <Button size="xs" variant="ghost-muted" onClick={() => setShowAll((value) => !value)}>
          {showAll
            ? gt({ context: "collapse the account list" })`Fewer`
            : gt({ context: "accounts hidden from the list" })`+${{
                count: accounts.length - ACCOUNT_STRIP_LIMIT,
              }}`}
          {!showAll && hiddenBanked ? <BankedResets count={hiddenBanked} /> : null}
        </Button>
      ) : null}
    </>
  );
  const pinnedDetails = pinned ? (
    <>
      <AccountName account={pinned} className="text-foreground" />
      {pinned.email ? (
        <RedactedSensitiveText
          value={pinned.email}
          ariaLabel={gt`Toggle account email visibility`}
          revealTooltip={gt`Click to reveal email`}
          hideTooltip={gt`Click to hide email`}
          className="w-fit"
        />
      ) : null}
      {pinned.plan ? <span>{pinned.plan}</span> : null}
      {bankedResets(pinned) ? <BankedResets count={bankedResets(pinned)} /> : null}
      <Button
        size="icon-micro"
        variant="ghost-muted"
        aria-label={gt`Show all accounts`}
        onClick={() => setPinnedKey(null)}
      >
        <XIcon className="size-3.5" />
      </Button>
    </>
  ) : null;
  if (layout === "list") {
    const nextFree = accounts
      .flatMap(({ lowest, left }) =>
        lowest?.resetsAt && left === 0 ? [Date.parse(lowest.resetsAt)] : [],
      )
      .filter((at) => at > now)
      .toSorted((a, b) => a - b)[0];
    return (
      <section
        ref={sectionRef}
        style={sectionStyle}
        data-dense={dense || undefined}
        className={cn(
          "group/pool relative col-span-full grid grid-cols-subgrid rounded-xl border border-border/80 bg-card px-3 shadow-md shadow-black/15 dark:border-white/10 dark:shadow-black/30 sm:px-4",
          dense
            ? "gap-y-1 py-1.5 @min-[54rem]/board:items-center"
            : "grid-rows-[auto_1fr] gap-y-2 py-2.5",
          // Lifted while dragged, so it reads as picked up off the page.
          dragging && "z-10 shadow-2xl ring-border",
        )}
      >
        <RedeemScope accounts={pool.accounts.filter((account) => account.redeem)}>
          {(redeems) => (
            <>
              <div
                className={cn(
                  "col-span-full flex min-h-7 min-w-0 flex-wrap items-center gap-x-2 gap-y-1",
                  dense &&
                    "@min-[54rem]/board:col-span-1 @min-[54rem]/board:[&>h2]:flex-1 @min-[54rem]/board:[&>h2]:basis-3/4",
                  dense &&
                    dragHandle &&
                    "@min-[54rem]/board:ps-5 @min-[54rem]/board:[&>[data-limit-pool-reorder-handle]]:-ms-6",
                )}
              >
                {dragHandle}
                <h2 className="flex items-center gap-2 text-base font-medium text-foreground">
                  <ProviderInstanceIcon
                    driverKind={pool.driver}
                    displayName={label}
                    indicatorBackground="var(--background)"
                    className="size-5"
                    iconClassName="size-5 text-foreground/80"
                  />
                  {label}
                </h2>
                {links.map((link) => (
                  <ExternalUsageInfo key={`${link.driver}:${link.url}`} link={link} />
                ))}
                <span
                  className={cn(
                    "flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums",
                    dense && "@min-[54rem]/board:order-last @min-[54rem]/board:text-2xs",
                  )}
                >
                  {pinned ? (
                    pinnedDetails
                  ) : multi ? (
                    <span>
                      <T context="accounts in a provider that still have usage left">
                        <span
                          className={
                            usable === 0 ? "text-destructive-foreground" : "text-foreground"
                          }
                        >
                          <Var>{usable}</Var>/<Var>{accounts.length}</Var>
                        </span>{" "}
                        usable
                      </T>
                      {nextFree !== undefined ? (
                        <>
                          {" · "}
                          {gt({
                            context: "when the next empty account gets usage back",
                          })`next in ${{
                            duration: formatDuration(nextFree - now, m),
                          }}`}
                        </>
                      ) : null}
                    </span>
                  ) : accounts[0]?.account.plan ? (
                    <span>{accounts[0].account.plan}</span>
                  ) : null}
                </span>
                <div
                  className={cn(
                    "ms-auto flex flex-wrap items-center justify-end gap-1.5",
                    dense && "@min-[54rem]/board:ms-0 @min-[54rem]/board:justify-start",
                  )}
                >
                  {accountStrip(redeems)}
                </div>
                {hasOtherModels ? (
                  <OtherModelsMenu
                    label={label}
                    checked={showOtherModels}
                    onCheckedChange={onShowOtherModelsChange}
                    className="-my-0.5"
                  />
                ) : null}
              </div>
              <div
                className={cn(
                  "col-span-full grid h-full auto-rows-fr grid-cols-subgrid",
                  dense ? "gap-y-1 @min-[54rem]/board:col-span-3" : "gap-y-2",
                )}
              >
                {windows.map((window) => (
                  <PoolWindowLine
                    key={windowKey(window)}
                    window={window}
                    {...windowDetails(window)}
                    pinned={pinned}
                    focus={focus}
                    color={color}
                    now={now}
                    redeems={redeems}
                    onHover={setHovered}
                  />
                ))}
              </div>
            </>
          )}
        </RedeemScope>
      </section>
    );
  }
  const totalBanked = accounts.reduce((sum, { account }) => sum + bankedResets(account), 0);
  const details = windows.map(windowDetails);
  const prefixes = sharedLabelPrefixes(details.map(({ label: windowLabel }) => windowLabel));
  const primary = windows.find((window) => window.kind === "weekly") ?? windows[0];
  const header = (
    <div className="col-span-full min-w-0">
      <div className="col-span-full flex min-h-7 min-w-0 items-center gap-x-1.5">
        {dragHandle}
        <h2 className="flex min-w-0 items-center gap-2 text-sm font-semibold tracking-tight text-foreground @min-[54rem]/board:text-base">
          <ProviderInstanceIcon
            driverKind={pool.driver}
            displayName={label}
            indicatorBackground="var(--card)"
            className="size-4 shrink-0"
            iconClassName="size-4 text-foreground/80"
          />
          <span className="truncate">{label}</span>
        </h2>
        {links.map((link) => (
          <ExternalUsageInfo key={link.driver + link.url} link={link} />
        ))}
        {promotions.map((promotion) => (
          <PromotionChip
            key={`${promotion.label} ${promotion.endsAt}`}
            promotion={promotion}
            now={now}
          />
        ))}
        <span className="ms-auto flex shrink-0 items-center gap-2.5 text-2xs text-muted-foreground tabular-nums">
          {totalBanked ? <BankedResets count={totalBanked} /> : null}
          <span
            className={cn(
              "flex items-center gap-1.5",
              usable === 0 && "text-destructive-foreground",
            )}
          >
            <span
              className={cn(
                "size-1.5 rounded-full",
                usable === accounts.length
                  ? "bg-success/80"
                  : usable
                    ? "bg-warning/80"
                    : "bg-destructive",
              )}
            />
            <T context="accounts in a provider that still have usage left">
              <Var>{usable}</Var>/<Var>{accounts.length}</Var> usable
            </T>
          </span>
        </span>
        {hasOtherModels ? (
          <OtherModelsMenu
            label={label}
            checked={showOtherModels}
            onCheckedChange={onShowOtherModelsChange}
            className="-my-0.5"
          />
        ) : null}
      </div>
      {layout === "rings" && primary && (
        <PoolForecastSummary window={primary} now={now} timestampFormat={timestampFormat} />
      )}
    </div>
  );
  // Every account, wrapping as needed, so the header keeps room for the provider's name.
  const footer = (redeems: RedeemMap) => (
    <div className="col-span-full flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-2.5 border-t border-border/60 pt-2 pb-1.5 text-2xs text-muted-foreground tabular-nums">
      {accounts.map(({ account, left }) => (
        <AccountDot
          key={account.key}
          account={account}
          left={left}
          payload={accountPayload(windows, account, redeems)}
          color={accountColor(account, color)}
          active={focus === account.key}
          dimmed={focus !== null && focus !== account.key}
          plan={accounts.length <= FOOTER_PLAN_LIMIT ? account.plan : undefined}
          onHover={setHovered}
          onPin={() => setPinnedKey((key) => (key === account.key ? null : account.key))}
        />
      ))}
      {pinned ? (
        <span className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5">
          {pinnedDetails}
        </span>
      ) : accounts.length > FOOTER_PLAN_LIMIT ? (
        <span className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-x-2">
          {planCounts(accounts.map(({ account }) => account)).map(([plan, count]) => (
            <span key={plan} className="whitespace-nowrap">
              {plan} <span className="text-foreground">×{count}</span>
            </span>
          ))}
        </span>
      ) : null}
    </div>
  );
  const cardClassName =
    "group/pool relative min-w-0 basis-full rounded-xl border border-border/80 bg-card px-3 py-2 shadow-md shadow-black/15 dark:border-white/10 dark:shadow-black/30 @min-[54rem]/board:px-4 @min-[54rem]/board:py-3";
  if (layout === "gauges") {
    // Rings stay one size on the board: two a row in a narrow card, the odd last one centered on
    // half-width tracks, and a row of them once the card fits. Tracks stop at a ring's width.
    const columns = (count: number) =>
      count === 1
        ? "grid-cols-[minmax(0,11rem)]"
        : cn(
            "grid-cols-[repeat(4,minmax(0,5.5rem))] [&>*]:col-span-2 [&>*:last-child:nth-child(odd)]:col-start-2",
            count > 2 &&
              "@min-[36rem]/card:[&>*]:col-span-1 @min-[36rem]/card:[&>*:last-child:nth-child(odd)]:col-start-auto",
            count === 3 && "@min-[36rem]/card:grid-cols-[repeat(3,minmax(0,11rem))]",
            count === 4 && "@min-[36rem]/card:grid-cols-[repeat(4,minmax(0,11rem))]",
            count > 4 && "@min-[36rem]/card:grid-cols-[repeat(3,minmax(0,11rem))]",
          );
    // Consecutive windows that share a label prefix sit under one caption.
    const blocks: { prefix: string | undefined; indexes: number[] }[] = [];
    windows.forEach((_, index) => {
      const last = blocks.at(-1);
      if (last && last.prefix === prefixes[index]) last.indexes.push(index);
      else blocks.push({ prefix: prefixes[index], indexes: [index] });
    });
    return (
      <section
        ref={sectionRef}
        style={sectionStyle}
        className={cn(
          cardClassName,
          "flex flex-col gap-2",
          dragging && "z-10 shadow-xl ring-border",
        )}
      >
        {header}
        <RedeemScope accounts={pool.accounts.filter((account) => account.redeem)}>
          {(redeems) => (
            <>
              <div className="@container/card flex flex-1 flex-col justify-center gap-2">
                {blocks.map(({ prefix, indexes }) => (
                  <div key={indexes[0]} className="flex flex-col gap-1">
                    {prefix ? (
                      <p
                        aria-hidden
                        className="text-center text-2xs font-medium text-muted-foreground"
                      >
                        {prefix}
                      </p>
                    ) : null}
                    <div
                      className={cn(
                        "grid w-full justify-center gap-x-4 gap-y-1",
                        columns(indexes.length),
                      )}
                    >
                      {indexes.map((index) => {
                        const window = windows[index]!;
                        return (
                          <WindowGauge
                            key={windowKey(window)}
                            window={window}
                            {...details[index]!}
                            {...(prefix ? { labelPrefix: prefix } : {})}
                            fill={windowFill(window, pinned, showUsed, now, redeems)}
                            color={ringColor(index)}
                            now={now}
                            pinned={pinned !== undefined}
                            dimmed={windowDimmed(window)}
                            onHoverWindow={setHoveredWindow}
                            onHoverAccount={setHovered}
                          />
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
              {footer(redeems)}
            </>
          )}
        </RedeemScope>
      </section>
    );
  }
  return (
    <section
      ref={sectionRef}
      style={sectionStyle}
      data-dense
      className={cn(
        cardClassName,
        "grid grid-cols-[25%_1fr] grid-rows-[auto_1fr_auto] gap-x-3 gap-y-2 @min-[54rem]/board:grid-cols-1 @min-[54rem]/board:row-span-4 @min-[54rem]/board:grid-rows-subgrid",
        dense &&
          "@min-[54rem]/board:row-span-1 @min-[54rem]/board:grid-cols-[35%_1fr] @min-[54rem]/board:grid-rows-[auto_1fr_auto] @min-[54rem]/board:py-2",
        dragging && "z-10 shadow-xl ring-border",
      )}
    >
      {header}
      <RedeemScope accounts={pool.accounts.filter((account) => account.redeem)}>
        {(redeems) => (
          <>
            <QuotaDial
              pool={pool}
              windows={windows}
              fills={windows.map((window) => windowFill(window, pinned, showUsed, now, redeems))}
              dense={dense}
              activeWindow={hoveredWindow}
              onHoverWindow={setHoveredWindow}
            />
            <div
              className={cn(
                "flex min-w-0 flex-col gap-2.5 self-center",
                !dense && "@min-[54rem]/board:self-start",
              )}
            >
              {layout === "rings" && primary ? (
                <PoolForecastChart
                  window={primary}
                  now={now}
                  timestampFormat={timestampFormat}
                  color={ringColor(windows.indexOf(primary))}
                />
              ) : null}
              {windows.map((window, index) => {
                const prefix = prefixes[index];
                return (
                  <div
                    key={windowKey(window)}
                    onPointerEnter={() => setHoveredWindow(windowKey(window))}
                    onPointerLeave={() => setHoveredWindow(null)}
                    className={cn(
                      "flex flex-col gap-1 transition-opacity",
                      windowDimmed(window) && "opacity-35",
                    )}
                  >
                    {prefix && prefix !== prefixes[index - 1] ? (
                      <p aria-hidden className="text-2xs font-medium text-muted-foreground">
                        {prefix}
                      </p>
                    ) : null}
                    <PoolWindowLine
                      window={window}
                      {...details[index]!}
                      {...(prefix ? { labelPrefix: prefix } : {})}
                      pinned={pinned}
                      focus={focus}
                      color={ringColor(index)}
                      now={now}
                      redeems={redeems}
                      onHover={setHovered}
                      stacked
                    />
                  </div>
                );
              })}
            </div>
            {footer(redeems)}
          </>
        )}
      </RedeemScope>
    </section>
  );
}

const SHOW_OTHER_MODELS_KEY = "t3code:usage-limits:show-other-models";

// A choice storage rejects still applies for this session.
const saveShowOtherModels = (show: boolean) =>
  writeLocalStorageValue(SHOW_OTHER_MODELS_KEY, show, false, Schema.Boolean, {
    keepRejected: true,
  });

export function UsageLimitsPooled({
  presentations: reportedPresentations,
  now,
  layout = "list",
  onReorderDrivers,
  disconnectedEnvironmentIds,
}: {
  readonly presentations: LimitPresentations & Parameters<typeof providerDriverOrder>[0];
  readonly now: number;
  readonly layout?: LimitsLayout;
  /** Environments whose limits are a cached snapshot; their failed reads raise no notice. */
  readonly disconnectedEnvironmentIds?: ReadonlySet<EnvironmentId>;
  /** Saves a new provider order; the sections get grips when set. */
  readonly onReorderDrivers?: (driverOrder: ReadonlyArray<string>) => void;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const presentations = withHubResetPresentations(reportedPresentations, useHubResets());
  const savedDriverOrder = providerDriverOrder(reportedPresentations);
  const savedKey = savedDriverOrder.join(",");
  // A dragged order shows until the saved order it was made from changes.
  const [pendingDriverOrder, setPendingDriverOrder] = useState<{
    readonly order: ReadonlyArray<string>;
    readonly basis: string;
  } | null>(null);
  const driverOrder =
    pendingDriverOrder?.basis === savedKey ? pendingDriverOrder.order : savedDriverOrder;
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const gt = useGT();
  const m = useMessages();
  const [showOtherModels] = useLocalStorage(SHOW_OTHER_MODELS_KEY, false, Schema.Boolean);
  const [segmentPopover] = useState(() => PopoverCreateHandle<SegmentPayload>());
  const segmentPopoverActions = useRef<PopoverPrimitive.Root.Actions | null>(null);
  const plans = useAccountPlans();
  const promotions = useUsagePromotions();
  const pools = sortByProviderOrder(
    collectLimitPools(withAccountPlans(collectLimitAccounts(presentations), plans), now),
    driverOrder,
    (pool) => pool.driver,
  );
  const poolDrivers = pools.map((pool) => pool.driver as string);
  const reorderable = onReorderDrivers !== undefined && poolDrivers.length > 1;
  const reorder = (order: ReadonlyArray<string>) => {
    setPendingDriverOrder({ order, basis: savedKey });
    onReorderDrivers?.(order);
  };
  const moveBy = (driver: string, step: -1 | 1) => {
    const from = poolDrivers.indexOf(driver);
    const to = from + step;
    if (from < 0 || to < 0 || to >= poolDrivers.length) return;
    reorder(arrayMove(poolDrivers, from, to));
    // The section re-renders in its new place; keep the keyboard on its grip.
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>(`[data-limit-pool-reorder-handle="${CSS.escape(driver)}"]`)
        ?.focus({ preventScroll: true }),
    );
  };
  const quotaSources = collectHttpQuotaSources(presentations);
  const notices = collectLimitNotices(
    disconnectedEnvironmentIds?.size
      ? new Map([...presentations].filter(([id]) => !disconnectedEnvironmentIds.has(id)))
      : presentations,
    m,
  );
  const externalLinks = collectExternalUsageLinks(presentations, m);
  const unplacedLinks = externalLinks.filter(
    (link) => !pools.some((pool) => pool.driver === link.driver),
  );
  // A lone ring card takes the dense side-by-side shape, so its figures sit beside their labels.
  const dense = pools.length > 3 || (layout === "rings" && pools.length === 1);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const poolSections = pools.map((pool) => {
    const props = {
      timestampFormat,
      pool,
      now,
      showOtherModels,
      onShowOtherModelsChange: saveShowOtherModels,
      links: externalLinks.filter((link) => link.driver === pool.driver),
      promotions: activePromotions(promotions, pool.driver, now),
      dense,
      layout,
    };
    return reorderable ? (
      <SortablePoolSection key={pool.driver} {...props} onMoveBy={moveBy} />
    ) : (
      <PoolSection key={pool.driver} {...props} />
    );
  });
  const poolGrid =
    pools.length > 0 ? (
      <div
        className={cn(
          "flex-1 gap-2",
          layout === "gauges" || (layout === "rings" && dense)
            ? cn(
                "flex flex-col @min-[54rem]/board:grid @min-[54rem]/board:grid-cols-6 @min-[54rem]/board:gap-3",
                // Three same-width cards a row, a short last row centered; four make two rows of two.
                pools.length === 4
                  ? "@min-[54rem]/board:[&>*]:col-span-3"
                  : pools.length === 1
                    ? "@min-[54rem]/board:[&>*]:col-span-6"
                    : "@min-[54rem]/board:[&>*]:col-span-2",
                pools.length > 4 &&
                  pools.length % 3 === 2 &&
                  "@min-[54rem]/board:[&>*:nth-last-child(2)]:col-start-2",
                pools.length > 4 &&
                  pools.length % 3 === 1 &&
                  "@min-[54rem]/board:[&>*:last-child]:col-start-3",
                layout === "gauges" && "content-start",
              )
            : layout === "rings"
              ? "flex flex-wrap items-stretch @min-[54rem]/board:grid @min-[54rem]/board:grid-flow-col @min-[54rem]/board:auto-cols-fr @min-[54rem]/board:grid-rows-[auto_auto_1fr_auto] @min-[54rem]/board:gap-x-3"
              : "grid grid-cols-1 gap-x-4 sm:grid-cols-[minmax(10rem,max-content)_minmax(0,1fr)_auto]",
          layout === "list" &&
            dense &&
            "@min-[54rem]/board:grid-cols-[15rem_minmax(10rem,max-content)_minmax(0,1fr)_auto]",
        )}
      >
        {poolSections}
      </div>
    ) : null;
  return (
    <div className="@container/board flex flex-1 flex-col gap-3">
      {pools.length === 0 &&
      notices.length === 0 &&
      externalLinks.length === 0 &&
      quotaSources.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>No provider on the selected environments reports subscription limits.</T>
        </p>
      ) : null}
      <SegmentPopoverContext value={segmentPopover}>
        {reorderable ? (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={layout === "list" ? [restrictToVerticalAxis] : []}
            onDragEnd={({ active, over }) => {
              if (!over || active.id === over.id) return;
              const from = poolDrivers.indexOf(String(active.id));
              const to = poolDrivers.indexOf(String(over.id));
              if (from >= 0 && to >= 0) reorder(arrayMove(poolDrivers, from, to));
            }}
          >
            <SortableContext
              items={poolDrivers}
              strategy={layout === "list" ? verticalListSortingStrategy : rectSortingStrategy}
            >
              {poolGrid}
            </SortableContext>
          </DndContext>
        ) : (
          poolGrid
        )}
      </SegmentPopoverContext>
      <Popover handle={segmentPopover} actionsRef={segmentPopoverActions}>
        {({ payload }) =>
          payload ? (
            <ActiveSegmentPopover
              handle={segmentPopover}
              actions={segmentPopoverActions}
              payload={payload}
              pools={pools}
              showOtherModels={showOtherModels}
              presentations={presentations}
              now={now}
            />
          ) : null
        }
      </Popover>
      {quotaSources.map((source) => (
        <section key={source.key} className="space-y-3 rounded-xl border p-4">
          <h2 className="text-sm font-medium">{source.label}</h2>
          {source.quotaAccounts?.map((account) => (
            <div key={account.id} className="space-y-1">
              <h3 className="text-sm font-medium">{account.label}</h3>
              {account.windows.map((window) => {
                const remaining = remainingPercent(window);
                const reset = formatResetsIn(window, now, m);
                return (
                  <div
                    key={window.id}
                    className="flex justify-between gap-3 text-sm text-muted-foreground"
                  >
                    <span>{window.label}</span>
                    <span>
                      {showUsed
                        ? gt`${{ used: usageLimitDisplayPercent(remaining, true) }}% used`
                        : gt`${{ remaining }}% left`}
                      {reset ? ` · ${reset}` : ""}
                    </span>
                  </div>
                );
              })}
            </div>
          ))}
        </section>
      ))}
      {unplacedLinks.map((link) => (
        <section
          key={`${link.driver}:${link.url}`}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4"
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {link.url === CHATGPT_USAGE_URL ? (
              <OpenAI className="size-5 shrink-0" aria-hidden="true" />
            ) : null}
            <div className="min-w-0 space-y-1">
              <h2 className="text-sm font-medium">{link.label}</h2>
              <p className="text-xs break-words text-muted-foreground">
                {link.accounts.join(", ")}
              </p>
              <p className="max-w-xl text-xs text-muted-foreground empty:hidden">
                <ExternalUsageMessage link={link} />
              </p>
            </div>
          </div>
          <ManageUsageButton link={link} />
        </section>
      ))}
      <LimitNotices notices={notices} />
    </div>
  );
}

function LimitNotices({ notices }: { readonly notices: readonly string[] }) {
  if (notices.length === 0) return null;
  return (
    <Alert variant="warning" controlAlignment="first-line">
      <AlertTriangleIcon />
      {notices.map((notice) => (
        <AlertTitle key={notice} className="break-words">
          {notice}
        </AlertTitle>
      ))}
    </Alert>
  );
}
