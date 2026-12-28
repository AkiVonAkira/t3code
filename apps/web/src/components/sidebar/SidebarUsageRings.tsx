import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { memo } from "react";

import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { UsageHoverCard, focusLimitsButton } from "../hoverCards/UsageHoverCard";
import { ClaudeAI, OpenAI } from "../Icons";
import { ThreadHoverCardTrigger } from "../ThreadHoverCard";
import type { UsageSummary } from "./useSidebarUsage";
import { SidebarMenuButton, SidebarMenuItem, useSidebarMobile } from "../ui/sidebar";

// Lucide's own grid and circle (24 units, r=10, stroke 2), drawn at the footer's icon size, so
// the ring matches the circle icon beside it exactly.
const SIZE = 24;
const STROKE = 2;
const LOGO = 12;
const RADIUS = 10;
const CENTER = SIZE / 2;
/** Degrees left empty at 3 and 9 o'clock so the two halves read as separate meters. */
const GAP_DEG = 14;
const HALF = Math.PI * RADIUS * ((180 - GAP_DEG) / 180);

/** Half-circle arc starting at 9 o'clock, going over the top (`top`) or under the bottom. */
function halfPath(top: boolean): string {
  const offset = (GAP_DEG / 2) * (Math.PI / 180);
  const startAngle = Math.PI - offset;
  const endAngle = offset;
  const y = (angle: number) => CENTER + (top ? -1 : 1) * RADIUS * Math.sin(angle);
  const x = (angle: number) => CENTER + RADIUS * Math.cos(angle);
  return `M ${x(startAngle)} ${y(startAngle)} A ${RADIUS} ${RADIUS} 0 0 ${top ? 1 : 0} ${x(endAngle)} ${y(endAngle)}`;
}

const TOP = halfPath(true);
const BOTTOM = halfPath(false);

function Half({ d, remaining }: { readonly d: string; readonly remaining: number | null }) {
  const filled = remaining === null ? 0 : (Math.max(0, Math.min(100, remaining)) / 100) * HALF;
  return (
    <>
      <path d={d} fill="none" stroke="currentColor" strokeOpacity={0.25} strokeWidth={STROKE} />
      {filled > 0 ? (
        <path
          d={d}
          fill="none"
          stroke="currentColor"
          strokeWidth={STROKE}
          strokeDasharray={`${filled} ${HALF}`}
        />
      ) : null}
    </>
  );
}

const LOGO_AT = (SIZE - LOGO) / 2;

/**
 * Single-colour marks nested in the ring's own svg, so they take the footer's icon colour and
 * hover like the lucide icons beside them. Antigravity's bundled mark is a downscaled PNG, so it
 * gets Gemini's spark as a vector instead (the ring shows Gemini's limits).
 */
function ProviderMark({ summary }: { readonly summary: UsageSummary }) {
  const box = { x: LOGO_AT, y: LOGO_AT, width: LOGO, height: LOGO };
  switch (summary.driver) {
    case "claudeAgent":
      return <ClaudeAI {...box} className="fill-current" />;
    case "codex":
      return <OpenAI {...box} className="fill-current" />;
    case "antigravity":
      return (
        <svg {...box} viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 0C12 6.627 17.373 12 24 12C17.373 12 12 17.373 12 24C12 17.373 6.627 12 0 12C6.627 12 12 6.627 12 0Z" />
        </svg>
      );
    default:
      return (
        <foreignObject {...box}>
          <ProviderInstanceIcon
            driverKind={summary.driver}
            displayName={summary.displayName}
            showBadge={false}
            className="size-3 grayscale"
            iconClassName="size-3"
          />
        </foreignObject>
      );
  }
}

const UsageRing = memo(function UsageRing({
  summary,
  onOpen,
}: {
  readonly summary: UsageSummary;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const { session, weekly } = summary;
  return (
    <ThreadHoverCardTrigger
      side="top"
      align="center"
      selectable
      card={<UsageHoverCard driver={summary.driver} onOpen={onOpen} />}
      render={
        <SidebarMenuButton
          aria-label={gt`${{ provider: summary.label }} usage`}
          onClick={onOpen}
          onKeyDown={focusLimitsButton}
          size="icon"
        />
      }
    >
      <svg aria-hidden viewBox={`0 0 ${SIZE} ${SIZE}`} className="size-4">
        <Half d={TOP} remaining={session ? session.remainingPercent : null} />
        <Half d={BOTTOM} remaining={weekly ? weekly.remainingPercent : null} />
        <ProviderMark summary={summary} />
      </svg>
    </ThreadHoverCardTrigger>
  );
});

/** ChatGPT-style meters: the top half is the session window, the bottom half the weekly one. */
export const SidebarUsageRings = memo(function SidebarUsageRings({
  summaries,
}: {
  readonly summaries: readonly UsageSummary[];
}) {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  if (summaries.length === 0) return null;
  const openUsage = () => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/usage" });
  };
  // One item so the rings sit together at the right edge; the update control follows them.
  return (
    <SidebarMenuItem data-sidebar-usage-rings="" className="ms-auto flex shrink-0 items-center">
      {summaries.map((summary) => (
        <UsageRing key={summary.driver} summary={summary} onOpen={openUsage} />
      ))}
    </SidebarMenuItem>
  );
});
