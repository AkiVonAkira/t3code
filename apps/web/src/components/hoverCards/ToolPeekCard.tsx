import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { terminalOutputPlainText } from "@t3tools/shared/terminalOutput";
import { turnItemOutputText } from "@t3tools/client-runtime/work-log/item-detail";
import * as DateTime from "effect/DateTime";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, ClockIcon, FolderIcon, XIcon } from "lucide-react";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import type { WorkLogEntry } from "~/session-logic";
import {
  HoverCardAction,
  HoverCardCode,
  HoverCardCopyAction,
  HoverCardFooter,
  HoverCardRow,
  ThreadHoverCard,
} from "../ThreadHoverCard";

export function ToolPeekCard({
  entry,
  cwd,
  onInspect,
}: {
  entry: WorkLogEntry;
  cwd: string | undefined;
  onInspect: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const item = entry.projectedItem?.item ?? entry.structuredPayload;
  const command =
    item?.type === "command_execution" ? item.input : (entry.rawCommand ?? entry.command);
  const code = item?.type === "command_execution" ? item.exitCode : undefined;
  const duration =
    item?.startedAt && item.completedAt
      ? DateTime.toEpochMillis(item.completedAt) - DateTime.toEpochMillis(item.startedAt)
      : null;
  const time = duration !== null && duration >= 0 ? formatDuration(duration, m) : null;
  const output = item ? turnItemOutputText(item) : entry.detail;
  const tail = terminalOutputPlainText(output?.slice(-2048) ?? "")
    .trimEnd()
    .split(/\r?\n/)
    .slice(-4)
    .join("\n");
  return (
    <ThreadHoverCard
      title={command || entry.label || entry.toolTitle || ""}
      footer={
        <HoverCardFooter>
          {command && (
            <HoverCardCopyAction
              label={gt`Copy command`}
              isCopied={isCopied}
              onCopy={() => copyToClipboard(command)}
            />
          )}
          <HoverCardAction onClick={onInspect}>{gt`Show details`}</HoverCardAction>
        </HoverCardFooter>
      }
    >
      {code !== undefined ? (
        <HoverCardRow
          icon={code === 0 ? CheckIcon : XIcon}
          tone={code === 0 ? "success" : "destructive"}
          trailing={time}
        >
          {gt`Exit ${{ code }}`}
        </HoverCardRow>
      ) : time ? (
        <HoverCardRow icon={ClockIcon}>{time}</HoverCardRow>
      ) : null}
      {cwd && (
        <HoverCardRow icon={FolderIcon}>
          <HoverCardCode value={cwd} />
        </HoverCardRow>
      )}
      {tail && (
        <pre
          dir="ltr"
          className="min-w-0 overflow-hidden rounded-md bg-muted/60 px-2 py-1.5 text-2xs text-ellipsis text-foreground/85"
        >
          {tail}
        </pre>
      )}
    </ThreadHoverCard>
  );
}
