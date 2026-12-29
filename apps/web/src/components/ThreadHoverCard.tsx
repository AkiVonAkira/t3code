import type { ComponentProps, ComponentType, ReactNode } from "react";
import { useGT } from "gt-react";
import { Button } from "./ui/button";
import { MiddleTruncate } from "./ui/middle-truncate";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { TooltipPopup } from "./ui/tooltip";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";

const HOVER_CARD_CLASS_NAME = "max-w-80 text-left whitespace-normal";

export function ThreadHoverCardPopup({ className, ...props }: ComponentProps<typeof TooltipPopup>) {
  return (
    <TooltipPopup {...props} variant="glass" className={cn(HOVER_CARD_CLASS_NAME, className)} />
  );
}

/** A thread hover card on `render`, drawn by the shared tooltip so a list of rows mounts none. */
export function ThreadHoverCardTrigger({
  card,
  side = "right",
  align = "start",
  sideOffset = 4,
  ...props
}: Omit<ComponentProps<typeof SharedTooltipTrigger>, "label" | "variant" | "className"> & {
  card: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      {...props}
      label={card}
      side={side}
      align={align}
      sideOffset={sideOffset}
      variant="glass"
      className={HOVER_CARD_CLASS_NAME}
    />
  );
}

export function ThreadHoverCard({
  title,
  children,
  footer,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 max-w-80 flex-col gap-2 px-1 py-2">
      <div
        className="line-clamp-2 min-w-0 text-xs leading-4 font-medium wrap-anywhere text-foreground"
        dir={textDirection(title)}
      >
        {title}
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5 text-xs text-muted-foreground empty:hidden">
        {children}
      </div>
      {footer}
    </div>
  );
}

const HOVER_CARD_TONE_CLASS = {
  muted: "text-muted-foreground",
  info: "text-info-foreground",
  success: "text-success-foreground",
  warning: "text-warning-foreground",
  destructive: "text-destructive-foreground",
} as const;

export type HoverCardTone = keyof typeof HOVER_CARD_TONE_CLASS;

/** One line of a hover card: an icon, the value, and an optional right-aligned detail. */
export function HoverCardRow(props: {
  icon?: ComponentType<{ className?: string; "aria-hidden"?: boolean }> | undefined;
  tone?: HoverCardTone | undefined;
  trailing?: ReactNode;
  children: ReactNode;
}) {
  const Icon = props.icon;
  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-2",
        HOVER_CARD_TONE_CLASS[props.tone ?? "muted"],
      )}
    >
      {Icon ? <Icon aria-hidden className="size-3 shrink-0" /> : null}
      <span className="min-w-0 flex-1 truncate">{props.children}</span>
      {props.trailing != null ? (
        <span className="shrink-0 text-muted-foreground tabular-nums">{props.trailing}</span>
      ) : null}
    </div>
  );
}

/** A branch, path or host: monospace, cut in the middle so both ends stay readable. */
export function HoverCardCode({ value }: { value: string }) {
  return (
    <span className="flex min-w-0 font-mono text-2xs">
      <MiddleTruncate value={value} />
    </span>
  );
}

/** A short highlighted line at the top of a card, such as why a thread is stuck. */
export function HoverCardCallout(props: {
  tone: Extract<HoverCardTone, "warning" | "destructive" | "info">;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "rounded-md px-2 py-1 text-xs leading-4",
        HOVER_CARD_TONE_CLASS[props.tone],
        props.tone === "warning" && "bg-warning-surface",
        props.tone === "destructive" && "bg-error-surface",
        props.tone === "info" && "bg-info/8 dark:bg-info/16",
      )}
    >
      {props.children}
    </div>
  );
}

/** The divider line under a card's rows: the click hint, or a few small actions. */
export function HoverCardFooter(props: { children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-t border-border/60 pt-2 text-xs text-muted-foreground">
      {props.children}
    </div>
  );
}

/** A button in a card's footer. */
export function HoverCardAction(props: { onClick: () => void; children: ReactNode }) {
  return (
    <Button size="micro" variant="outline" onClick={props.onClick}>
      {props.children}
    </Button>
  );
}

/** A footer button that copies, and keeps its width while it reads "Copied". */
export function HoverCardCopyAction(props: {
  label: string;
  isCopied: boolean;
  onCopy: () => void;
}) {
  const gt = useGT();
  return (
    <HoverCardAction onClick={props.onCopy}>
      <span className="grid *:[grid-area:1/1]">
        <span className={cn(props.isCopied && "invisible")}>{props.label}</span>
        <span className={cn(!props.isCopied && "invisible")}>{gt`Copied`}</span>
      </span>
    </HoverCardAction>
  );
}
