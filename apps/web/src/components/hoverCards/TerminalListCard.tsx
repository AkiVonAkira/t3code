import { useRouter } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { part, plural, useGT } from "gt-react";
import { TerminalIcon } from "lucide-react";
import { dispatchCommandPalette } from "~/commandPaletteStore";
import { readRightPanelSheetLayout } from "~/hooks/useRightPanelSheetLayout";
import { revealThreadTerminal } from "~/lib/revealThreadTerminal";
import { useKnownTerminalSessions } from "~/state/terminalSessions";
import { threadPopoutWindow } from "~/threadPopoutStore";
import { buildThreadRouteParams } from "~/threadRoutes";
import { HoverCardCode, HoverCardFooter, HoverCardRow, ThreadHoverCard } from "../ThreadHoverCard";

export function openThreadTerminal(threadRef: ScopedThreadRef, terminalId: string) {
  revealThreadTerminal(threadRef, terminalId, {
    sheetLayout: readRightPanelSheetLayout(threadPopoutWindow(threadRef) ?? window),
  });
}

export function TerminalListCard({
  threadRef,
  onThreadActivate,
}: {
  threadRef: ScopedThreadRef;
  onThreadActivate?: (threadRef: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const router = useRouter();
  const sessions = useKnownTerminalSessions(threadRef);
  const terminals =
    sessions?.flatMap(({ state }) =>
      state.summary?.status === "running" ? [state.summary] : [],
    ) ?? [];
  const count = terminals.length;
  return (
    <ThreadHoverCard
      title={gt`${plural({ count }, { one: part`${{ count }} terminal running`, other: part`${{ count }} terminals running` })}`}
      footer={<HoverCardFooter>{gt`Click a terminal to open it`}</HoverCardFooter>}
    >
      <div className="-mx-1 grid max-h-64 min-w-0 gap-0.5 overflow-y-auto overscroll-contain">
        {terminals.map((terminal) => (
          <button
            key={terminal.terminalId}
            type="button"
            className="grid min-w-0 cursor-pointer rounded-sm px-1 py-1 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => {
              openThreadTerminal(threadRef, terminal.terminalId);
              if (onThreadActivate) onThreadActivate(threadRef);
              else {
                dispatchCommandPalette({ _tag: "SetOpen", open: false });
                void router.navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(threadRef),
                });
              }
            }}
          >
            <HoverCardRow
              icon={TerminalIcon}
              trailing={terminal.pid !== null ? gt`PID ${{ pid: String(terminal.pid) }}` : null}
            >
              <span className="font-medium text-foreground">
                {terminal.label || terminal.terminalId}
              </span>
            </HoverCardRow>
            <span className="flex min-w-0 items-center gap-1 pl-5">
              <HoverCardCode value={terminal.cwd} />
              {terminal.hasRunningSubprocess ? (
                <span className="shrink-0">· {gt`Running a command`}</span>
              ) : null}
            </span>
          </button>
        ))}
      </div>
    </ThreadHoverCard>
  );
}
