import { terminalOutputPlainText } from "@t3tools/shared/terminalOutput";
import { turnItemOutputText } from "@t3tools/client-runtime/work-log/item-detail";
import * as DateTime from "effect/DateTime";
import { useGT } from "gt-react";
import { FolderIcon, TerminalIcon } from "lucide-react";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import type { WorkLogEntry } from "~/session-logic";
import { HoverCardFooter, HoverCardRow, ThreadHoverCard } from "../ThreadHoverCard";
import { Button } from "../ui/button";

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
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const item = entry.projectedItem?.item ?? entry.structuredPayload;
  const command =
    item?.type === "command_execution" ? item.input : (entry.rawCommand ?? entry.command);
  const code = item?.type === "command_execution" ? item.exitCode : undefined;
  const duration =
    item?.startedAt && item.completedAt
      ? DateTime.toEpochMillis(item.completedAt) - DateTime.toEpochMillis(item.startedAt)
      : null;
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
            <Button size="xs" variant="outline" onClick={() => copyToClipboard(command)}>
              {isCopied ? gt`Copied` : gt`Copy command`}
            </Button>
          )}
          <Button size="xs" variant="outline" onClick={onInspect}>{gt`Open inspector`}</Button>
        </HoverCardFooter>
      }
    >
      {code !== undefined || duration !== null ? (
        <HoverCardRow
          icon={TerminalIcon}
          tone={code === undefined ? "muted" : code === 0 ? "success" : "destructive"}
          trailing={
            duration !== null && duration >= 0
              ? duration < 1000
                ? gt`${{ duration }} ms`
                : gt`${{ seconds: Math.round(duration / 100) / 10 }}s`
              : null
          }
        >
          {code !== undefined ? gt`exit ${{ code }}` : null}
        </HoverCardRow>
      ) : null}
      {cwd && (
        <HoverCardRow icon={FolderIcon}>
          <bdi dir="ltr">{cwd}</bdi>
        </HoverCardRow>
      )}
      {tail && (
        <pre
          dir="ltr"
          className="min-w-0 overflow-hidden rounded-md bg-muted/60 p-2 text-2xs leading-4 text-foreground/85"
        >
          {tail}
        </pre>
      )}
    </ThreadHoverCard>
  );
}
