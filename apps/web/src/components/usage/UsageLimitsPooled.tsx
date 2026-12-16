import {
  CHATGPT_USAGE_URL,
  CLAUDE_PLAN_TIERS,
  claudePlanTier,
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  limitPageWindows,
  type LimitAccount,
  type LimitPool,
  type LimitPoolMember,
  type LimitPoolWindow,
  limitAccountPlanKey,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
  type ResetCreditChoice,
  withClaudePlanOverrides,
} from "@t3tools/shared/usageLimits";
import { T, Var, useGT, useMessages } from "gt-react";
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
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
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
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { ensureLocalApi } from "../../localApi";
import { useLocalStorage, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import { providerDriverOrder, sortByProviderOrder } from "../../providerOrder";
import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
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
import { Button } from "../ui/button";
import { OpenAI } from "../Icons";
import { Alert, AlertTitle } from "../ui/alert";
import { Menu, MenuCheckboxItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Popover, PopoverCreateHandle, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { useClaudePlanOverrides } from "./limitPlanOverrides";
import { PaceIcon, ResetCreditDialog, barColor, usePaceMark, useResetCredit } from "./UsageLimits";
import {
  collectExternalUsageLinks,
  collectLimitNotices,
  cursorUsageWindowDetails,
  formatDuration,
  formatResetsIn,
  resetCreditChoices,
} from "@t3tools/shared/usageLimitsCopy";

export function accountInitials(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase() || "?";
}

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

/** Claude hubs report no tier, so the user picks one; the pool then weights by it. */
function ClaudePlanPicker({ account }: { readonly account: LimitAccount }) {
  const gt = useGT();
  const { setTier } = useClaudePlanOverrides();
  const tier = claudePlanTier(account.plan);
  const key = limitAccountPlanKey(account);
  return (
    <ToggleGroup
      aria-label={gt`Claude plan`}
      variant="segmented"
      value={tier ? [tier] : []}
      onValueChange={(value) =>
        setTier(key, CLAUDE_PLAN_TIERS.find((candidate) => candidate === value[0]) ?? null)
      }
    >
      <Toggle value="Pro" aria-label={gt`Claude Pro`}>
        {gt({ context: "Claude Pro plan, short" })`Pro`}
      </Toggle>
      <Toggle value="Max" aria-label={gt`Claude Max 5x`}>
        {gt({ context: "Claude Max 5x plan, short" })`5x`}
      </Toggle>
      <Toggle value="Ultra" aria-label={gt`Claude Max 20x`}>
        {gt({ context: "Claude Max 20x plan, short" })`20x`}
      </Toggle>
    </ToggleGroup>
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
        {account.driver === "claudeAgent" ? (
          <Row label={gt({ context: "subscription plan" })`Plan`}>
            <ClaudePlanPicker account={account} />
          </Row>
        ) : account.plan ? (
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

// A bare 45° gradient repeats every 5√2px, so some stripes rasterize thinner; a whole-pixel tile doesn't.
function hatch(color: string): CSSProperties {
  return {
    backgroundImage: `repeating-linear-gradient(135deg, transparent 0 1px, ${color} 1px 2px, transparent 2px 50%)`,
    backgroundSize: "7px 7px",
  };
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
        onConfirm={() => void redeem.redeem()}
        disabled={!redeem.canManageProviders}
      />
      {redeem.busyKey !== null || redeem.status ? (
        <span role="status" className="text-xs text-muted-foreground">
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
  dimmed,
  onHover,
  onPin,
}: {
  readonly account: LimitAccount;
  readonly left: number | null;
  readonly color: string;
  readonly active: boolean;
  readonly dimmed: boolean;
  readonly onHover: (key: string | null) => void;
  readonly onPin: () => void;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const gt = useGT();
  const name =
    account.displayName ??
    (account.email
      ? accountInitials(account.email)
      : (providerClients.get(account.driver)?.label ?? String(account.driver)));
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={
        left === null
          ? name
          : showUsed
            ? gt`${{ name }}: ${{ used: usageLimitDisplayPercent(left, true) }}% used`
            : gt`${{ name }}: ${{ remaining: left }}% left`
      }
      onClick={onPin}
      onPointerEnter={() => onHover(account.key)}
      onPointerLeave={() => onHover(null)}
      onFocus={() => onHover(account.key)}
      onBlur={() => onHover(null)}
      className={cn(
        "shrink-0 rounded-full outline-none transition-opacity focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        dimmed && "opacity-40",
        left === 0 && !dimmed && !active && "opacity-45 grayscale",
      )}
    >
      <AccountBadge account={account} name={name} left={left} color={color} />
    </button>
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
      className="grid size-[26px] shrink-0 place-items-center rounded-full"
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

/** One account's share of a pool bar; hovering opens the shared account popover. */
function LineSegment({
  payload,
  now,
  width,
  color,
  opacity,
  onHover,
}: {
  readonly payload: SegmentPayload;
  readonly now: number;
  readonly width: number;
  readonly color: string;
  readonly opacity: number;
  readonly onHover: (key: string | null) => void;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const popover = use(SegmentPopoverContext) ?? undefined;
  const gt = useGT();
  const m = useMessages();
  const { account, window, unlimited } = payload;
  const remaining = remainingPercent(window);
  const name =
    account.displayName ?? (account.email ? accountInitials(account.email) : account.driver);
  const resetsIn = formatResetsIn(window, now, m);
  const shown = usageLimitDisplayPercent(remaining, showUsed);
  // Widths are percent of the bar; the badge and the figure show only where they fit.
  const badge = width >= 10;
  return (
    <PopoverTrigger
      handle={popover}
      payload={payload}
      openOnHover
      render={
        <button
          type="button"
          aria-label={[
            unlimited
              ? gt({ context: "an account has no cap in this usage window" })`${{ name }}: no limit`
              : showUsed
                ? gt`${{ name }}: ${{ used: usageLimitDisplayPercent(remaining, true) }}% used`
                : gt`${{ name }}: ${{ remaining }}% left`,
            resetsIn,
          ]
            .filter(Boolean)
            .join(", ")}
          onPointerEnter={() => onHover(account.key)}
          onPointerLeave={() => onHover(null)}
          className="group/segment relative flex h-full min-w-0 shrink-0 cursor-pointer items-center overflow-hidden border-e-2 border-background outline-none last:border-e-0 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          style={{ width: `${width}%` }}
        >
          <span
            aria-hidden
            className="absolute inset-0 transition-opacity group-data-[popup-open]/segment:opacity-70!"
            style={{ backgroundColor: color, opacity }}
          />
          {width >= 8 ? (
            <span
              aria-hidden
              className={cn(
                "relative z-10 flex min-w-0 items-center gap-1.5 px-2 text-sm leading-none font-semibold text-foreground tabular-nums text-shadow-xs text-shadow-background",
                width < 25 && "max-sm:hidden",
              )}
            >
              {badge ? (
                <AccountBadge account={account} name={name} left={remaining} color={color} />
              ) : null}
              <span className="truncate">{unlimited ? <NoLimit /> : `${shown}%`}</span>
            </span>
          ) : null}
        </button>
      }
    />
  );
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
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const gt = useGT();
  const m = useMessages();
  const slots = window.columns.length;
  const restores = new Map(window.resets.map((reset) => [reset.member.account.key, reset]));
  const own = pinned ? accountWindow(window, pinned.key) : null;
  const uncapped = new Set(
    window.members.flatMap((member) => (member.unlimited ? [member.account.key] : [])),
  );
  const payloadFor = (account: LimitAccount, accountWindow: LimitPoolMember["window"]) => ({
    account,
    window: accountWindow,
    unlimited: uncapped.has(account.key),
    reset: restores.get(account.key),
    redeem: redeems.get(account.key) ?? null,
  });
  // Widest segment first, so the bar reads left to right; used mode stacks what each account spent.
  // A segment's width is its percent scaled by its plan's share of the pool, matching the headline.
  const members = window.members
    .map((member) => {
      const shown = usageLimitDisplayPercent(remainingPercent(member.window), showUsed);
      return { member, width: shown * (window.shares.get(member.account.key) ?? 0) };
    })
    .toSorted((a, b) => b.width - a.width);
  const capped =
    window.kind === "monthly"
      ? window.columns.filter((column) => !column.window && column.account.limits.zeroSpendCap)
          .length
      : 0;
  const nextRefill = window.resets.find((reset) => reset.at > now && reset.restoresPercent > 0);
  const filled = members.reduce((sum, { width }) => sum + width, 0);
  // Striped space after the fill is what the next reset gives back.
  const refillBand =
    pinned || showUsed || !nextRefill ? 0 : Math.min(nextRefill.restoresPercent, 100 - filled);
  const ownLeft = own ? remainingPercent(own) : null;
  const percent = pinned
    ? ownLeft === null
      ? null
      : usageLimitDisplayPercent(ownLeft, showUsed)
    : usageLimitDisplayPercent(window.remainingPercent, showUsed);
  const out = pinned ? ownLeft === 0 : slots > 0 && window.remainingPercent === 0;
  const credits = pinned && own ? (pinned.limits.resetCredits?.availableCount ?? 0) : 0;
  const [barRef, paceMark] = usePaceMark(
    pinned || window.paceRemainingPercent === null
      ? null
      : usageLimitDisplayPercent(window.paceRemainingPercent, showUsed),
  );
  return (
    <div className="col-span-full grid grid-cols-subgrid items-center gap-y-1.5 max-sm:grid-cols-[minmax(0,1fr)_auto]">
      <span className="flex min-w-0 items-center gap-2">
        <span
          className={cn(
            "w-12 shrink-0 text-base font-semibold tabular-nums",
            percent === null
              ? "text-muted-foreground"
              : out
                ? "text-destructive-foreground"
                : "text-foreground",
          )}
        >
          {percent === null ? "–" : `${percent}%`}
        </span>
        {!pinned && window.pace ? (
          <PaceIcon pace={window.pace} className="size-4" />
        ) : (
          <span aria-hidden className="w-4 shrink-0" />
        )}
        <span
          className={cn("truncate text-sm text-muted-foreground", pinned && !own && "opacity-40")}
        >
          {label}
        </span>
      </span>
      <div
        ref={barRef}
        className="relative h-full max-h-10 min-h-7 min-w-0 max-sm:order-last max-sm:col-span-2"
      >
        {/* Stacked bottom to top: fills, the pace tick, then each segment's badge and figure. */}
        <div className="absolute inset-0 isolate flex overflow-hidden rounded-md bg-muted">
          {pinned ? (
            own && percent !== null ? (
              <LineSegment
                payload={payloadFor(pinned, own)}
                now={now}
                width={percent}
                color={accountColor(pinned, color)}
                opacity={0.5}
                onHover={() => undefined}
              />
            ) : null
          ) : (
            members.map(({ member, width }, index) => (
              <LineSegment
                key={member.account.key}
                payload={payloadFor(member.account, member.window)}
                now={now}
                width={width}
                color={accountColor(member.account, color)}
                opacity={
                  focus === null
                    ? index % 2 === 0
                      ? 0.45
                      : 0.32
                    : focus === member.account.key
                      ? 0.7
                      : 0.12
                }
                onHover={onHover}
              />
            ))
          )}
          {refillBand > 0 ? (
            <span
              aria-hidden
              className="pointer-events-none h-full shrink-0 opacity-40"
              style={{ width: `${refillBand}%`, ...hatch(color) }}
            />
          ) : null}
          {paceMark ? (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-y-1 w-1 -translate-x-1/2 rounded-full bg-foreground/70 shadow-md"
              style={paceMark.tick}
            />
          ) : null}
        </div>
      </div>
      <span className="flex min-w-0 items-center justify-end gap-1.5 truncate text-xs whitespace-nowrap text-muted-foreground tabular-nums">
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
            {nextRefill && slots > 1 ? (
              <T context="usage limit refill">
                <span className="text-foreground">
                  ↻ +<Var>{nextRefill.restoresPercent}</Var>%
                </span>{" "}
                <Var>{formatDuration(nextRefill.at - now, m)}</Var>
              </T>
            ) : slots === 1 && window.members[0] ? (
              formatResetsIn(window.members[0].window, now, m)
            ) : null}
            {capped > 0 ? <span>{gt`${{ count: capped }} at $0 cap`}</span> : null}
          </>
        )}
      </span>
      {description ? (
        <p className="col-span-full text-xs text-muted-foreground max-sm:order-last">
          {description}
        </p>
      ) : null}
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

type PoolSectionProps = {
  readonly pool: LimitPool;
  readonly now: number;
  readonly showOtherModels: boolean;
  readonly onShowOtherModelsChange: (show: boolean) => void;
  readonly links: readonly ExternalUsageLink[];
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
      className="absolute -start-7 top-1 flex h-5 w-5 cursor-grab touch-none items-center justify-center rounded-sm text-muted-foreground opacity-0 outline-none transition-opacity group-hover/pool:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:cursor-grabbing aria-pressed:opacity-100 pointer-coarse:opacity-100"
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

function PoolSection({
  pool,
  now,
  links,
  showOtherModels,
  onShowOtherModelsChange,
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
  const [showAll, setShowAll] = useState(false);
  // Most headroom first, so the account to switch to leads the strip.
  const accounts = pool.accounts
    .map((account) => {
      const lowest = tightestWindow(windows, account.key);
      return { account, lowest, left: lowest ? remainingPercent(lowest) : null };
    })
    .toSorted((a, b) => (b.left ?? -1) - (a.left ?? -1));
  const multi = accounts.length > 1;
  const usable = accounts.filter(({ left }) => left === null || left > 0).length;
  const nextFree = accounts
    .flatMap(({ lowest, left }) =>
      lowest?.resetsAt && left === 0 ? [Date.parse(lowest.resetsAt)] : [],
    )
    .filter((at) => at > now)
    .toSorted((a, b) => a - b)[0];
  const pinned = accounts.find(({ account }) => account.key === pinnedKey)?.account;
  const focus = pinned?.key ?? hovered;
  const strip = showAll ? accounts : accounts.slice(0, ACCOUNT_STRIP_LIMIT);
  const single = accounts.length === 1 ? accounts[0]?.account : undefined;
  return (
    <section
      ref={sectionRef}
      style={{ ...sectionStyle, flexGrow: windows.length }}
      className={cn(
        "group/pool relative flex min-h-fit flex-col gap-3 rounded-xl",
        // Lifted while dragged, so it does not slide transparently over the rows it passes.
        dragging && "z-10 -mx-3 -my-2 bg-popover px-3 py-2 shadow-lg ring-1 ring-border ring-inset",
      )}
    >
      {dragHandle}
      <RedeemScope accounts={pool.accounts.filter((account) => account.redeem)}>
        {(redeems) => (
          <>
            <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1.5">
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
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                {pinned ? (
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
                    <Button
                      size="icon-micro"
                      variant="ghost-muted"
                      aria-label={gt`Show all accounts`}
                      onClick={() => setPinnedKey(null)}
                    >
                      <XIcon className="size-3.5" />
                    </Button>
                  </>
                ) : multi ? (
                  <span>
                    <T context="accounts in a provider that still have usage left">
                      <span
                        className={usable === 0 ? "text-destructive-foreground" : "text-foreground"}
                      >
                        <Var>{usable}</Var>/<Var>{accounts.length}</Var>
                      </span>{" "}
                      usable
                    </T>
                    {nextFree !== undefined ? (
                      <>
                        {" · "}
                        {gt({ context: "when the next empty account gets usage back" })`next in ${{
                          duration: formatDuration(nextFree - now, m),
                        }}`}
                      </>
                    ) : null}
                  </span>
                ) : single?.plan ? (
                  <span>{single.plan}</span>
                ) : null}
              </span>
              {multi ? (
                <div className="ms-auto flex flex-wrap items-center justify-end gap-1.5">
                  {strip.map(({ account, left }) => (
                    <AccountDot
                      key={account.key}
                      account={account}
                      left={left}
                      color={accountColor(account, color)}
                      active={focus === account.key}
                      dimmed={focus !== null && focus !== account.key}
                      onHover={setHovered}
                      onPin={() =>
                        setPinnedKey((key) => (key === account.key ? null : account.key))
                      }
                    />
                  ))}
                  {accounts.length > ACCOUNT_STRIP_LIMIT ? (
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      onClick={() => setShowAll((value) => !value)}
                    >
                      {showAll
                        ? gt({ context: "collapse the account list" })`Fewer`
                        : gt({ context: "accounts hidden from the list" })`+${{
                            count: accounts.length - ACCOUNT_STRIP_LIMIT,
                          }}`}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {hasOtherModels ? (
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        variant="ghost-muted"
                        size="icon-xs"
                        className={cn("-my-0.5", !multi && "ms-auto")}
                        aria-label={gt`More actions for ${{ label }}`}
                      />
                    }
                  >
                    <EllipsisIcon className="size-3.5" />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    <MenuCheckboxItem
                      variant="switch"
                      checked={showOtherModels}
                      onCheckedChange={onShowOtherModelsChange}
                    >
                      {gt`Other models`}
                    </MenuCheckboxItem>
                  </MenuPopup>
                </Menu>
              ) : null}
            </div>
            <div className="grid flex-1 auto-rows-[minmax(1.25rem,1fr)] grid-cols-[minmax(10rem,16rem)_minmax(0,1fr)_minmax(8rem,auto)] gap-x-4 gap-y-3 max-sm:grid-cols-1">
              {windows.map((window) => {
                const details =
                  pool.driver === "cursor"
                    ? cursorUsageWindowDetails(window.id, pool, m)
                    : undefined;
                return (
                  <PoolWindowLine
                    key={`${window.kind}:${window.id}`}
                    window={window}
                    label={details?.label ?? window.label}
                    description={details?.description}
                    pinned={pinned}
                    focus={focus}
                    color={color}
                    now={now}
                    redeems={redeems}
                    onHover={setHovered}
                  />
                );
              })}
            </div>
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
  presentations,
  now,
  onReorderDrivers,
}: {
  readonly presentations: LimitPresentations & Parameters<typeof providerDriverOrder>[0];
  readonly now: number;
  /** Saves a new provider order; the sections get grips when set. */
  readonly onReorderDrivers?: (driverOrder: ReadonlyArray<string>) => void;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const savedDriverOrder = providerDriverOrder(presentations);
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
  const { overrides: planOverrides } = useClaudePlanOverrides();
  const pools = sortByProviderOrder(
    collectLimitPools(
      withClaudePlanOverrides(collectLimitAccounts(presentations), planOverrides),
      now,
    ),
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
  const notices = collectLimitNotices(presentations, m);
  const externalLinks = collectExternalUsageLinks(presentations, m);
  const unplacedLinks = externalLinks.filter(
    (link) => !pools.some((pool) => pool.driver === link.driver),
  );
  const poolSections = pools.map((pool) => {
    const links = externalLinks.filter((link) => link.driver === pool.driver);
    return reorderable ? (
      <SortablePoolSection
        key={pool.driver}
        pool={pool}
        now={now}
        showOtherModels={showOtherModels}
        onShowOtherModelsChange={saveShowOtherModels}
        links={links}
        onMoveBy={moveBy}
      />
    ) : (
      <PoolSection
        key={pool.driver}
        pool={pool}
        now={now}
        showOtherModels={showOtherModels}
        onShowOtherModelsChange={saveShowOtherModels}
        links={links}
      />
    );
  });
  return (
    <div className="flex flex-1 flex-col gap-8">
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
            modifiers={[restrictToVerticalAxis]}
            onDragEnd={({ active, over }) => {
              if (!over || active.id === over.id) return;
              const from = poolDrivers.indexOf(String(active.id));
              const to = poolDrivers.indexOf(String(over.id));
              if (from >= 0 && to >= 0) reorder(arrayMove(poolDrivers, from, to));
            }}
          >
            <SortableContext items={poolDrivers} strategy={verticalListSortingStrategy}>
              {poolSections}
            </SortableContext>
          </DndContext>
        ) : (
          poolSections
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
