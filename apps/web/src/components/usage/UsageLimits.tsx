import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type ProviderConsumeResetCreditOutcome,
  ProviderConsumeResetCreditInput,
  ServerProviderResetCredits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import { ServerProvider } from "@t3tools/contracts/server";
import { UsageProviderKind } from "@t3tools/contracts/usage";
import { useAtomValue } from "@effect/atom-react";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentPresentationWithProviders } from "@t3tools/client-runtime/state/presentation";
import { refreshUsageLimits, resetCreditFailureText } from "@t3tools/client-runtime/state/usage";
import {
  type LimitPace,
  paceOf,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
  type ResetCreditChoice,
} from "@t3tools/shared/usageLimits";
import { ClockIcon, GaugeIcon, TrendingDownIcon, TrendingUpIcon } from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { Fragment, useId, useLayoutEffect, useState } from "react";

import {
  prepareModelPreferencesPatch,
  useClientSettings,
  usePrimarySettings,
} from "../../hooks/useSettings";
import {
  driverOrderPatch,
  providerOrderPatch,
  reorderInstancesByDriver,
  savedProviderOrder,
  sortByProviderOrder,
} from "../../providerOrder";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentScope, readEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { claimHubReset, isHubResetCredit, saveHubAccessKey } from "./hubResets";
import { UsageLimitsPooled } from "./UsageLimitsPooled";
import type { LimitsLayout } from "./usagePagePreferences";
import { formatResetsIn, resetCreditChoices } from "@t3tools/shared/usageLimitsCopy";
import { PROVIDER_PRESENTATION } from "./usageProviders";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const PACE: Record<LimitPace, { readonly label: string; readonly icon: typeof GaugeIcon }> = {
  ahead: {
    label: msg("Ahead of pace: spending faster than the window elapses"),
    icon: TrendingUpIcon,
  },
  on: { label: msg("On pace with the window"), icon: GaugeIcon },
  under: {
    label: msg("Under pace: headroom left for the rest of the window"),
    icon: TrendingDownIcon,
  },
};

export function barColor(driver: ServerProvider["driver"]): string {
  const presentation = Object.values(PROVIDER_PRESENTATION).find(
    (entry) => entry.driverKind === driver,
  );
  return presentation?.color ?? "var(--foreground)";
}

function PaceIcon({ pace, className }: { readonly pace: LimitPace; readonly className?: string }) {
  const Icon = PACE[pace].icon;
  const m = useMessages();
  return (
    <SharedTooltipTrigger
      render={
        <span
          role="img"
          aria-label={m(PACE[pace].label)}
          className="inline-flex text-muted-foreground"
        />
      }
      label={m(PACE[pace].label)}
    >
      <Icon className={cn("size-3.5", className)} aria-hidden />
    </SharedTooltipTrigger>
  );
}

const NOT_STARTED = msg("Not started: pace shows after the first use starts the window's clock");

/** A fixed-width pace column, so rows line up whether or not their pace can be judged. */
export function PaceSlot({
  pace,
  notStarted,
  className,
  iconClassName,
}: {
  readonly pace: LimitPace | null;
  readonly notStarted: boolean;
  readonly className: string;
  readonly iconClassName: string;
}) {
  const m = useMessages();
  return (
    <span className={cn("flex shrink-0 items-center justify-center", className)}>
      {pace ? (
        <PaceIcon pace={pace} className={iconClassName} />
      ) : notStarted ? (
        <SharedTooltipTrigger
          render={
            <span
              role="img"
              aria-label={m(NOT_STARTED)}
              className="inline-flex text-muted-foreground/60"
            />
          }
          label={m(NOT_STARTED)}
        >
          <ClockIcon className={cn("size-3.5", iconClassName)} aria-hidden />
        </SharedTooltipTrigger>
      ) : null}
    </span>
  );
}

// The tick sits in a transparent gap cut from the bar, clamped so it stays inside at 0% and 100%.
// The gap is a clip-path slot rather than a mask: a mask composites its layer and re-antialiases
// the bar's rounded ends, and the polygon reaches 1px past the box so only the slot edges clip.
function paceMarkStyles(timeLeft: number | null) {
  if (timeLeft === null) return null;
  const at = `clamp(3px, ${timeLeft}%, calc(100% - 3px))`;
  const [left, right] = [`calc(${at} - 3px)`, `calc(${at} + 3px)`];
  const [near, far] = ["-1px", "calc(100% + 1px)"];
  return {
    tick: { left: at },
    gap: {
      clipPath: `polygon(${near} ${near}, ${left} ${near}, ${left} ${far}, ${right} ${far}, ${right} ${near}, ${far} ${near}, ${far} ${far}, ${near} ${far})`,
    },
    // For a track painted on an element that also draws focus rings, which a clip would cut.
    gappedTrack: {
      backgroundColor: "transparent",
      backgroundImage: `linear-gradient(to right, var(--color-muted) ${left}, transparent ${left}, transparent ${right}, var(--color-muted) ${right})`,
    },
  };
}

/**
 * Pace mark styles for the bar given the returned ref. Below 6px there is no room for the gap
 * and tick, so the bar draws neither, as the mobile bars do.
 */
export function usePaceMark(timeLeft: number | null) {
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const [roomy, setRoomy] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the bar DOM width before paint and remeasures through a ResizeObserver
  useLayoutEffect(() => {
    if (!bar) return;
    const measure = () => setRoomy(bar.getBoundingClientRect().width >= 6);
    measure();
    return observeResize(bar, measure);
  }, [bar]);
  return [setBar, roomy ? paceMarkStyles(timeLeft) : null] as const;
}

function WindowBar({
  color,
  window,
  now,
}: {
  readonly color: string;
  readonly window: ServerProviderUsageWindow;
  readonly now: number;
}) {
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const gt = useGT();
  const m = useMessages();
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const remaining = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const timeLeft = paceRemainingPercent(window, now);
  const [barRef, paceMark] = usePaceMark(
    timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed),
  );
  const resetsIn = formatResetsIn(window, now, m);
  const resetsAt = window.resetsAt
    ? formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)
    : null;
  const label = window.label;
  const summary = showUsed
    ? timeLeft === null
      ? resetsIn
        ? gt`${{ label }}: ${{ used: displayed }}% used, ${{ resetsIn }}`
        : gt`${{ label }}: ${{ used: displayed }}% used`
      : resetsIn
        ? gt`${{ label }}: ${{ used: displayed }}% used, ${{ timeLeft }}% of the window left, ${{ resetsIn }}`
        : gt`${{ label }}: ${{ used: displayed }}% used, ${{ timeLeft }}% of the window left`
    : timeLeft === null
      ? resetsIn
        ? gt`${{ label }}: ${{ remaining }}% left, ${{ resetsIn }}`
        : gt`${{ label }}: ${{ remaining }}% left`
      : resetsIn
        ? gt`${{ label }}: ${{ remaining }}% left, ${{ timeLeft }}% of the window left, ${{ resetsIn }}`
        : gt`${{ label }}: ${{ remaining }}% left, ${{ timeLeft }}% of the window left`;

  return (
    <SharedTooltipTrigger
      render={
        <div
          ref={barRef}
          role="img"
          aria-label={summary}
          tabIndex={0}
          className="relative h-6 cursor-default rounded-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        />
      }
      label={
        <>
          <div className="flex flex-col gap-0.5">
            <span className="text-foreground">
              {showUsed
                ? timeLeft !== null
                  ? gt`${{ used: displayed }}% used · ${{ timeLeft }}% of the window left`
                  : gt`${{ used: displayed }}% used`
                : timeLeft !== null
                  ? gt`${{ remaining }}% left · ${{ timeLeft }}% of the window left`
                  : gt`${{ remaining }}% left`}
            </span>
            {timeLeft !== null ? (
              <span className="text-muted-foreground">
                <T>The line is where even spending would be.</T>
              </span>
            ) : null}
            {resetsAt ? (
              <span className="text-muted-foreground">
                {resetsIn
                  ? gt`Resets ${{ resetsAt }} · ${{ resetsIn }}`
                  : gt`Resets ${{ resetsAt }}`}
              </span>
            ) : null}
          </div>
        </>
      }
    >
      {/* Clip both layers so the gap exposes even a translucent composer surface. */}
      <div className="absolute inset-0" style={paceMark?.gap}>
        <div className="absolute inset-x-0 inset-y-1.5 rounded-full bg-muted" />
        {displayed > 0 ? (
          <div
            className="absolute inset-y-1.5 left-0 rounded-full"
            style={{ width: `${displayed}%`, backgroundColor: color }}
          />
        ) : null}
      </div>
      {paceMark ? (
        <span
          aria-hidden
          className="absolute inset-y-1 w-0.5 -translate-x-1/2 rounded-full bg-foreground"
          style={paceMark.tick}
        />
      ) : null}
    </SharedTooltipTrigger>
  );
}

export function LimitWindows({
  driver,
  accentColor,
  windows,
  now,
  compact = false,
}: {
  readonly driver: ServerProvider["driver"];
  readonly accentColor?: string | undefined;
  readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
  readonly now: number;
  readonly compact?: boolean;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const color = normalizeProviderAccentColor(accentColor) ?? barColor(driver);
  const gt = useGT();
  const m = useMessages();
  return (
    <div
      className={
        compact
          ? "grid grid-cols-[minmax(0,9rem)_minmax(3rem,1fr)_auto] gap-x-3 gap-y-0.5"
          : "grid grid-cols-[11rem_minmax(0,1fr)_7rem] gap-x-4 gap-y-1"
      }
    >
      {windows.map((window) => {
        const pace = paceOf(window, now);
        const resetsIn = formatResetsIn(window, now, m);
        return (
          <Fragment key={window.id}>
            <span className="flex min-w-0 items-center gap-2 text-xs">
              <span className="truncate text-muted-foreground">{window.label}</span>
              <span className="ms-auto shrink-0 font-medium text-foreground tabular-nums">
                {showUsed
                  ? gt`${{ used: usageLimitDisplayPercent(remainingPercent(window), true) }}% used`
                  : gt`${{ remaining: remainingPercent(window) }}% left`}
              </span>
            </span>
            <WindowBar color={color} window={window} now={now} />
            <span className="flex items-center gap-2 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
              {pace ? <PaceIcon pace={pace} /> : null}
              <span className="ms-auto shrink-0">{resetsIn ?? ""}</span>
            </span>
          </Fragment>
        );
      })}
    </div>
  );
}

const OUTCOME_TEXT: Record<ProviderConsumeResetCreditOutcome, string> = {
  reset: msg("Reset applied. Your windows have cleared."),
  nothingToReset: msg("Nothing to reset right now."),
  noCredit: msg("No reset credit left."),
  alreadyRedeemed: msg("That credit was already redeemed."),
};

export function useResetCredit(environmentId: EnvironmentId) {
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const consume = useAtomCommand(serverEnvironment.consumeResetCredit, { reportFailure: false });
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const m = useMessages();
  // Kept after close so the dialog's text survives its exit animation.
  const [choice, setChoice] = useState<ResetCreditChoice | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [keyPrompt, setKeyPrompt] = useState<HubKeyPrompt | null>(null);

  const redeem = async (accessKey?: string) => {
    setConfirming(false);
    if (!choice || !readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    setBusyKey(choice.key);
    setStatus(null);
    if (isHubResetCredit(choice.input.creditId)) {
      if (accessKey) saveHubAccessKey(choice.input.creditId, accessKey);
      const claim = await claimHubReset(choice.input.creditId);
      setBusyKey(null);
      if ("needsKey" in claim) {
        setKeyPrompt(claim.needsKey);
        setConfirming(true);
        return;
      }
      setKeyPrompt(null);
      setStatus(
        "outcome" in claim
          ? m(OUTCOME_TEXT[claim.outcome])
          : (claim.error ?? m(msg("Could not use the reset credit."))),
      );
      void refreshUsageLimits(environmentId, () =>
        refreshProviders({ environmentId, input: { limitsOnly: true, fresh: true } }),
      );
      return;
    }
    const result = await consume({ environmentId, input: choice.input });
    setBusyKey(null);
    if (result._tag === "Success") {
      setStatus(result.value.warning ?? m(OUTCOME_TEXT[result.value.outcome]));
      return;
    }
    setStatus(resetCreditFailureText(result, m));
  };

  const confirm = (next: ResetCreditChoice) => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    setChoice(next);
    setKeyPrompt(null);
    setConfirming(true);
  };

  return {
    canManageProviders,
    choice,
    confirming,
    setConfirming,
    confirm,
    busyKey,
    status,
    keyPrompt,
    redeem,
  };
}

type HubKeyPrompt = "missing" | "wrong";

/** Require confirmation because redemption spends credits. Mount outside popovers, which stack above
 * dialogs and unmount on close. */
export function ResetCreditDialog({
  open,
  onOpenChange,
  choice,
  onConfirm,
  disabled = false,
  keyPrompt = null,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly choice: ResetCreditChoice | null;
  readonly onConfirm: (accessKey?: string) => void;
  readonly disabled?: boolean;
  readonly keyPrompt?: HubKeyPrompt | null;
}) {
  const gt = useGT();
  const formId = useId();
  const statusId = useId();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>Use a reset credit?</T>
          </AlertDialogTitle>
          <AlertDialogDescription>{choice?.confirmDescription}</AlertDialogDescription>
          {keyPrompt ? (
            <form
              id={formId}
              className="flex flex-col gap-2 pt-2"
              onSubmit={(event) => {
                event.preventDefault();
                const key = new FormData(event.currentTarget).get("accessKey");
                event.currentTarget.reset();
                if (typeof key === "string" && key.trim()) onConfirm(key.trim());
              }}
            >
              <p
                id={statusId}
                role={keyPrompt === "wrong" ? "alert" : "status"}
                className="text-sm"
              >
                {keyPrompt === "wrong"
                  ? gt`cpaxi does not know that access key. Enter it again.`
                  : gt`This cpaxi hub needs an access key to use a reset.`}
              </p>
              <Input
                type="password"
                name="accessKey"
                aria-label={gt`cpaxi access key`}
                aria-describedby={statusId}
                autoComplete="off"
                autoFocus
                required
              />
            </form>
          ) : null}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button
            disabled={disabled}
            {...(keyPrompt
              ? { type: "submit" as const, form: formId }
              : { onClick: () => onConfirm() })}
          >
            <T>Use credit</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

export function ResetCredits({
  environmentId,
  input,
  credits,
  now,
}: {
  readonly environmentId: EnvironmentId;
  readonly input: ProviderConsumeResetCreditInput;
  readonly credits: ServerProviderResetCredits;
  readonly now: number;
}) {
  const {
    canManageProviders,
    choice,
    confirming,
    setConfirming,
    confirm,
    busyKey,
    status,
    keyPrompt,
    redeem,
  } = useResetCredit(environmentId);
  const gt = useGT();
  const m = useMessages();
  if (credits.availableCount === 0 && status === null) return null;
  return (
    <div className="flex flex-col gap-1 text-xs text-muted-foreground">
      {resetCreditChoices(credits, input, now, false, m).map((choice) => (
        <div key={choice.key} className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="tabular-nums">{choice.summary}</span>
          {choice.availableCount > 0 ? (
            <Button
              size="xs"
              variant="outline"
              disabled={busyKey !== null || !canManageProviders}
              onClick={() => confirm(choice)}
            >
              {busyKey === choice.key ? gt`Using…` : choice.actionLabel}
            </Button>
          ) : null}
        </div>
      ))}
      {status ? <span className="text-foreground">{status}</span> : null}
      <ResetCreditDialog
        open={confirming}
        onOpenChange={setConfirming}
        choice={choice}
        onConfirm={(accessKey) => void redeem(accessKey)}
        disabled={!canManageProviders}
        keyPrompt={keyPrompt}
      />
    </div>
  );
}

function makeLimitsFixture(
  presentations: ReadonlyMap<EnvironmentId, EnvironmentPresentationWithProviders>,
  now: number,
  fixture: number | "reference",
  providerCount: number,
  labels: Readonly<
    Record<
      | "session"
      | "weekly"
      | "fable"
      | "claudeGptSession"
      | "claudeGptWeekly"
      | "probeError"
      | "environment",
      string
    >
  >,
) {
  const entry = presentations.entries().next().value;
  if (!entry || !entry[1].serverConfig)
    return new Map<EnvironmentId, EnvironmentPresentationWithProviders>();
  const [id, first] = entry;
  const checkedAt = new Date(now).toISOString();
  const names = [
    "iris@studio",
    "nova@lab",
    "echo@north",
    "oak@field",
    "sky@wave",
    "reed@park",
    "ash@arc",
    "june@kite",
    "luna@blue",
    "moss@vale",
  ];
  const count = fixture === "reference" ? 2 : fixture;
  const providers: ServerProvider[] = [];
  for (let i = 0; i < count; i++) {
    const account = (
      driver: string,
      label: string,
      windows: readonly ServerProviderUsageWindow[],
      offset: number,
    ): ServerProvider => ({
      instanceId: ProviderInstanceId.make(`fixture-${driver}-${i}`),
      driver: ProviderDriverKind.make(driver),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: {
        status: "authenticated",
        email: `${names[(i + offset) % names.length]}.example`,
        label,
      },
      checkedAt,
      models: [],
      slashCommands: [],
      skills: [],
      usageLimits: { checkedAt, windows },
    });
    const quota = (
      id: string,
      kind: ServerProviderUsageWindow["kind"],
      label: string,
      used: number,
      minutes: number,
    ): ServerProviderUsageWindow => {
      const windowDurationMins = kind === "session" ? 300 : kind === "weekly" ? 10080 : 1440;
      return {
        id,
        kind,
        label,
        windowDurationMins,
        usedPercent: i < 2 ? used : (used + 37 * i + minutes) % 101,
        resetsAt: new Date(
          now + (i < 2 ? minutes : 1 + ((minutes + 851 * i) % windowDurationMins)) * 60000,
        ).toISOString(),
      };
    };
    const alt = i % 2 !== 0;
    if (fixture === "reference") {
      providers.push(
        account(
          "codex",
          alt ? "ChatGPT Plus Subscription" : "ChatGPT Pro 100 Subscription",
          [
            ...(alt ? [quota("five_hour", "session", labels.session, 100, 54)] : []),
            quota("weekly", "weekly", labels.weekly, alt ? 100 : 10, alt ? 2040 : 7210),
          ],
          0,
        ),
      );
      if (!alt) {
        providers.push(
          account(
            "claudeAgent",
            "Claude Max Subscription",
            [
              { ...quota("five_hour", "session", labels.session, 0, 300), resetsAt: undefined },
              quota("seven_day", "weekly", labels.weekly, 66, 3180),
              quota("fable", "weekly", labels.fable, 1, 3180),
            ],
            2,
          ),
        );
      }
      providers.push(
        account(
          "antigravity",
          "Google AI Pro",
          [
            {
              ...quota("session", "session", labels.session, alt ? 100 : 0, alt ? 3120 : 295),
              windowDurationMins: alt ? undefined : 300,
            },
            quota("weekly", "weekly", labels.weekly, alt ? 100 : 94, alt ? 3120 : 4220),
            {
              ...quota("claude_gpt_session", "session", labels.claudeGptSession, 0, 300),
              resetsAt: undefined,
            },
            {
              ...quota("claude_gpt_weekly", "weekly", labels.claudeGptWeekly, 0, 10080),
              resetsAt: undefined,
            },
          ],
          4,
        ),
      );
      if (alt)
        providers.push({
          ...account("antigravity", "Google AI Pro", [], 6),
          instanceId: ProviderInstanceId.make("fixture-unavailable"),
          displayName: "Antigravity",
          usageLimits: {
            checkedAt,
            windows: [],
            unavailable: {
              reason: "probeFailed",
              message: labels.probeError,
            },
          },
        });
      continue;
    }
    providers.push(
      account(
        "codex",
        i === 4 ? "Pro Lite" : alt ? "ChatGPT Plus Subscription" : "ChatGPT Pro 100 Subscription",
        [
          ...(i === 4
            ? []
            : [quota("five_hour", "session", labels.session, alt ? 74 : 18, alt ? 106 : 243)]),
          quota("weekly", "weekly", labels.weekly, alt ? 92 : 38, alt ? 1101 : 2520),
        ],
        0,
      ),
      account(
        "claudeAgent",
        alt ? "Claude Pro Subscription" : "Claude Max Subscription",
        [
          quota("five_hour", "session", labels.session, alt ? 5 : 34, alt ? 282 : 173),
          quota("seven_day", "weekly", labels.weekly, alt ? 43 : 68, alt ? 2941 : 3180),
          ...(!alt ? [quota("fable", "weekly", labels.fable, 21, 3720)] : []),
        ],
        2,
      ),
      account(
        "antigravity",
        alt ? "Google AI Pro" : "Google AI Ultra",
        [
          quota("session", "session", labels.session, alt ? 100 : 49, alt ? 56 : 228),
          quota("weekly", "weekly", labels.weekly, alt ? 100 : 16, alt ? 1440 : 5520),
          quota(
            "claude_gpt_session",
            "session",
            labels.claudeGptSession,
            alt ? 0 : 32,
            alt ? 108 : 209,
          ),
          quota(
            "claude_gpt_weekly",
            "weekly",
            labels.claudeGptWeekly,
            alt ? 11 : 27,
            alt ? 1440 : 5520,
          ),
        ],
        4,
      ),
    );
    if (providerCount >= 4) {
      providers.push(
        account(
          "cursor",
          "Cursor Pro",
          [
            quota("session", "session", labels.session, alt ? 64 : 28, alt ? 92 : 214),
            quota("weekly", "weekly", labels.weekly, alt ? 42 : 18, alt ? 1840 : 5100),
            quota("models", "other", labels.fable, alt ? 18 : 32, alt ? 1840 : 5100),
          ],
          6,
        ),
      );
    }
    if (providerCount >= 5) {
      providers.push(
        account(
          "grok",
          "Grok SuperGrok",
          [
            quota("session", "session", labels.session, alt ? 79 : 22, alt ? 84 : 198),
            quota("weekly", "weekly", labels.weekly, alt ? 31 : 12, alt ? 2110 : 6020),
          ],
          8,
        ),
      );
    }
    if (providerCount >= 6) {
      providers.push(
        account(
          "opencode",
          "OpenCode Pro",
          [
            quota("session", "session", labels.session, alt ? 46 : 14, alt ? 116 : 251),
            quota("weekly", "weekly", labels.weekly, alt ? 28 : 9, alt ? 2630 : 6930),
            quota("models", "other", labels.fable, alt ? 63 : 27, alt ? 1930 : 5430),
            quota("burst", "other", labels.claudeGptSession, alt ? 18 : 5, alt ? 550 : 790),
          ],
          10,
        ),
      );
    }
  }
  return new Map([
    [
      id,
      {
        ...first,
        entry: { ...first.entry, target: { ...first.entry.target, label: labels.environment } },
        serverConfig: { ...entry[1].serverConfig, providers, usageLimitSources: [] },
      },
    ],
  ]);
}

export function UsageLimitsSection({
  fixtureAccounts,
  fixtureProviders,
  layout,
  selectedEnvironmentIds,
  hiddenProviders,
  now,
}: {
  readonly fixtureAccounts: number | "reference" | null;
  readonly fixtureProviders: number;
  readonly layout: LimitsLayout;
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
  readonly now: number;
}) {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const m = useMessages();
  const sourcePresentations =
    import.meta.env.DEV && fixtureAccounts !== null
      ? makeLimitsFixture(presentations, now, fixtureAccounts, fixtureProviders, {
          session: m(msg("Session")),
          weekly: m(msg("Weekly")),
          // Dev-only fixture data, written as a provider would report it.
          fable: "Fable",
          claudeGptSession: "Claude and GPT Session",
          claudeGptWeekly: "Claude and GPT Weekly",
          environment: "Studio",
          probeError: "Could not read Antigravity limits. Refresh provider status to retry.",
        })
      : presentations;
  const hiddenDrivers = new Set<ServerProvider["driver"]>(
    [...hiddenProviders].map((provider) => PROVIDER_PRESENTATION[provider].driverKind),
  );
  const isVisible = (driver: ServerProvider["driver"]) => !hiddenDrivers.has(driver);
  const selected = new Map(
    [...sourcePresentations].flatMap(([id, presentation]) => {
      if (selectedEnvironmentIds !== null && !selectedEnvironmentIds.has(id)) return [];
      const config = presentation.serverConfig;
      if (hiddenDrivers.size === 0 || config === null) return [[id, presentation] as const];
      return [
        [
          id,
          {
            ...presentation,
            serverConfig: {
              ...config,
              providers: config.providers.filter((provider) => isVisible(provider.driver)),
              usageLimitSources: config.usageLimitSources?.flatMap((source) => {
                const accounts = source.accounts.filter((account) => isVisible(account.driver));
                return accounts.length === 0 && source.accounts.length > 0
                  ? []
                  : [{ ...source, accounts }];
              }),
            },
          },
        ] as const,
      ];
    }),
  );
  const saveSettings = useAtomCommand(serverEnvironment.updateSettings, "provider order update");
  // One drag here writes each shown environment's provider order, so its picker tabs follow.
  const saveDriverOrder = (driverOrder: ReadonlyArray<string>) => {
    if (fixtureAccounts !== null) return;
    for (const [environmentId, presentation] of selected) {
      const config = presentation.serverConfig;
      if (!config) continue;
      // One environment that cannot save must not stop the others, and must say so.
      const saveOne = async () => {
        const preferences = config.settings.providerModelPreferences;
        const current = sortByProviderOrder(
          config.providers,
          savedProviderOrder(preferences),
          (provider) => provider.instanceId,
        ).map((provider) => ({ id: provider.instanceId as string, driver: provider.driver }));
        await saveSettings({
          environmentId,
          input: {
            patch: await prepareModelPreferencesPatch(
              config.settings,
              driverOrderPatch(driverOrder),
            ),
          },
        });
        const next = reorderInstancesByDriver(current, driverOrder);
        if (next.every((id, index) => id === current[index]?.id)) return;
        const patch = await prepareModelPreferencesPatch(
          config.settings,
          providerOrderPatch(next, preferences),
        );
        await saveSettings({ environmentId, input: { patch } });
      };
      saveOne().catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: m(msg("Provider order not saved")),
          description: `${presentation.entry.target.label}: ${error instanceof Error ? error.message : String(error)}`,
        });
      });
    }
  };
  // An offline or reconnecting machine's last provider snapshot is stale, not a current failure.
  const disconnectedEnvironmentIds = new Set(
    [...selected].flatMap(([id, presentation]) =>
      presentation.connection.phase === "connected" ? [] : [id],
    ),
  );
  return (
    <UsageLimitsPooled
      presentations={selected}
      now={now}
      layout={layout}
      onReorderDrivers={saveDriverOrder}
      disconnectedEnvironmentIds={disconnectedEnvironmentIds}
    />
  );
}
