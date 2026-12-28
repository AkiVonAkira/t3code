import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  formatSelectedEffort,
  threadLimitNoticeResetAt,
} from "@t3tools/client-runtime/state/thread-execution";
import { resolveThreadRequest } from "@t3tools/client-runtime/state/thread-status";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatModelSlugName } from "@t3tools/shared/model";
import { part, plural, useGT, useMessages } from "gt-react";
import {
  ArrowRightLeftIcon,
  BotIcon,
  BoxIcon,
  FolderGit2Icon,
  GitBranchIcon,
  MoonIcon,
  TargetIcon,
  TerminalIcon,
} from "lucide-react";
import { configuredHostedAppUrl } from "~/hostedPairing";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useClientSettings } from "~/hooks/useSettings";
import { copyThreadReference } from "~/lib/copyThreadReference";
import { useProject, useQuietThreadShell } from "~/state/entities";
import { useEnvironmentIdentities, useEnvironmentMachineKind } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { environmentProvidersIgnoringCheckedAtAtom } from "~/state/server";
import { useThreadRunningTerminalIds } from "~/state/terminalSessions";
import { threadFamilies } from "~/state/threads";
import { textDirection } from "~/textDirection";
import { formatUpcomingTimestamp } from "~/timestampFormat";
import type { SidebarThreadSummary } from "~/types";
import { formatWorktreePathForDisplay } from "~/worktreeCleanup";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ProjectFavicon } from "../ProjectFavicon";
import {
  HoverCardAction,
  HoverCardCallout,
  HoverCardCode,
  HoverCardCopyAction,
  HoverCardFooter,
  HoverCardRow,
  ThreadHoverCard,
} from "../ThreadHoverCard";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { ThreadPullRequestsMiniList } from "../ThreadStatusIndicators";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { SidebarThreadHostPressureLine } from "../sidebar/SidebarThreadHostPressure";
import { BranchMismatchRows, CopyBranchButton } from "./BranchMismatchCard";

function isWaitingForAgents({
  runtime,
  blockedOnThreadWait,
  runningSubagentCount = 0,
}: SidebarThreadSummary) {
  return (
    runningSubagentCount > 0 &&
    (blockedOnThreadWait || runtime?.status === "waiting" || runtime?.status === "idle")
  );
}

function ThreadBlocker({
  thread,
  formatTime,
  now,
}: {
  thread: SidebarThreadSummary;
  formatTime: (date: string) => string;
  now: number;
}) {
  const gt = useGT();
  const { runtime, runningSubagentCount: count = 0 } = thread;
  const request = resolveThreadRequest(thread);
  const waiting = isWaitingForAgents(thread);
  const reason =
    request === "approval"
      ? gt`Needs approval`
      : request === "input"
        ? gt`Needs input`
        : request === "action"
          ? gt`Needs action`
          : request === "request"
            ? gt`Guest request`
            : null;
  if (reason || waiting) {
    return (
      <HoverCardCallout tone="warning">
        {waiting
          ? gt`${plural({ count }, { one: part`Waiting for ${{ count }} agent`, other: part`Waiting for ${{ count }} agents` })}`
          : null}
        {waiting && reason ? " · " : null}
        {reason}
      </HoverCardCallout>
    );
  }
  const limited = runtime?.lastErrorClass === "usage_limit";
  if (!limited && !runtime?.lastError) return null;
  const reset = limited ? threadLimitNoticeResetAt(thread, now) : null;
  return (
    <HoverCardCallout tone={limited ? "warning" : "destructive"}>
      <span className="line-clamp-4 wrap-anywhere">
        {runtime?.lastError || gt`Usage limit reached`}
      </span>
      {reset ? gt`Resets ${{ time: formatTime(reset) }}` : null}
    </HoverCardCallout>
  );
}

export function SidebarThreadCard({
  threadRef,
  branch,
  worktreePath,
  currentBranch,
}: {
  threadRef: ScopedThreadRef;
  branch: string | null;
  worktreePath: string | null;
  currentBranch: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const [now] = useState(() => Date.now());
  const { environmentId, threadId } = threadRef;
  const shell = useQuietThreadShell(threadRef);
  const family = useEnvironmentQuery(
    shell ? null : threadFamilies.familyAtom(environmentId, threadId),
  );
  const row = family.data?.threads.find((entry) => entry.id === threadId);
  const thread = shell ?? (row ? presentThreadShell(environmentId, row) : null);
  const project = useProject(thread ? scopeProjectRef(environmentId, thread.projectId) : null);
  const environment = useEnvironmentIdentities().find(
    (entry) => entry.environmentId === environmentId,
  );
  const machine = useEnvironmentMachineKind(environmentId);
  const terminals = useThreadRunningTerminalIds(threadRef).length;
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const selection = thread?.modelSelection ?? null;
  const speed = selection?.options?.find(
    ({ id }) => id === "serviceTier" || id === "speed" || id === "fastMode",
  );
  const providersAtom = environmentProvidersIgnoringCheckedAtAtom(environmentId);
  const modelLabel = useAtomValue(providersAtom, (providers) => {
    if (!selection) return "";
    const provider = providers?.find((p) => p.instanceId === selection.instanceId);
    const model = provider?.models.find((entry) => entry.slug === selection.model);
    return model
      ? getTriggerDisplayModelName(model, provider?.driver)
      : formatModelSlugName(selection.model);
  });
  const effort = useAtomValue(providersAtom, (providers) => {
    if (!selection) return null;
    const provider = providers?.find((p) => p.instanceId === selection.instanceId);
    const model = provider?.models.find((entry) => entry.slug === selection.model);
    return formatSelectedEffort(selection, model?.capabilities?.optionDescriptors);
  });
  const speedDescriptorLabel = useAtomValue(providersAtom, (providers) => {
    if (!selection || !speed || typeof speed.value === "boolean") return null;
    const provider = providers?.find((p) => p.instanceId === selection.instanceId);
    const model = provider?.models.find((entry) => entry.slug === selection.model);
    const descriptor = model?.capabilities?.optionDescriptors?.find(({ id }) => id === speed.id);
    return descriptor?.type === "select"
      ? (descriptor.options.find((item) => item.id === speed.value)?.label ?? null)
      : null;
  });
  const previousNames = useAtomValue(providersAtom, (providers) => {
    if (!thread || !selection) return "";
    return thread.providerInstanceHistory
      .filter((id) => id !== selection.instanceId)
      .map((id) => providers?.find((p) => p.instanceId === id)?.displayName ?? id)
      .join(", ");
  });
  if (!thread) return null;
  const formatTime = (date: string) =>
    formatUpcomingTimestamp(date, timestampFormat, now, undefined, m);
  const speedLabel =
    typeof speed?.value === "boolean"
      ? speed.value
        ? gt`Fast`
        : gt`Fast off`
      : (speedDescriptorLabel ?? speed?.value);
  const count = isWaitingForAgents(thread) ? 0 : (thread.runningSubagentCount ?? 0);
  const pr = thread.linkedPullRequest ?? thread.branchPullRequest;
  return (
    <ThreadHoverCard
      title={thread.title}
      footer={
        <HoverCardFooter>
          {branch ? (
            <CopyBranchButton
              branch={branch}
              label={currentBranch ? gt`Copy thread branch` : gt`Copy branch`}
            />
          ) : (
            <HoverCardCopyAction
              label={gt`Copy thread ID`}
              isCopied={isCopied}
              onCopy={() => copyToClipboard(threadId)}
            />
          )}
          <HoverCardAction
            onClick={() =>
              void copyThreadReference(
                threadChipCopyTarget(threadRef, thread.title, configuredHostedAppUrl(), m),
                { notifySuccess: true },
              )
            }
          >{gt`Copy thread`}</HoverCardAction>
        </HoverCardFooter>
      }
    >
      {thread.captain?.status ? (
        <div className="text-foreground/75" dir={textDirection(thread.captain.status)}>
          {thread.captain.status}
        </div>
      ) : null}
      <ThreadBlocker now={now} thread={thread} formatTime={formatTime} />
      <SidebarThreadHostPressureLine environmentId={environmentId} threadId={threadId} />
      {thread.snoozedUntil && Date.parse(thread.snoozedUntil) > now ? (
        <HoverCardRow
          icon={MoonIcon}
        >{gt`Snoozed until ${{ time: formatTime(thread.snoozedUntil) }}`}</HoverCardRow>
      ) : null}
      <HoverCardRow icon={BoxIcon}>
        <span className="font-medium text-foreground">{modelLabel}</span>
        {effort ? ` · ${effort}` : null}
        {speedLabel ? ` · ${speedLabel}` : null}
      </HoverCardRow>
      {thread.goal ? (
        <HoverCardRow
          icon={TargetIcon}
        >{gt`Goal: ${{ goal: thread.goal.objective }}`}</HoverCardRow>
      ) : null}
      {count > 0 ? (
        <HoverCardRow
          icon={BotIcon}
        >{gt`${plural({ count }, { one: part`${{ count }} agent running`, other: part`${{ count }} agents running` })}`}</HoverCardRow>
      ) : null}
      {terminals ? (
        <HoverCardRow
          icon={TerminalIcon}
        >{gt`${plural({ count: terminals }, { one: part`${{ count: terminals }} terminal process running`, other: part`${{ count: terminals }} terminal processes running` })}`}</HoverCardRow>
      ) : null}
      {branch && currentBranch ? (
        <BranchMismatchRows threadBranch={branch} currentBranch={currentBranch} />
      ) : branch ? (
        <HoverCardRow icon={GitBranchIcon}>
          <HoverCardCode value={branch} />
        </HoverCardRow>
      ) : null}
      {thread.pullRequests.some((link) => link.source !== "stack-dismissed") ? (
        <ThreadPullRequestsMiniList
          environmentId={environmentId}
          projectId={thread.projectId}
          pullRequests={thread.pullRequests}
        />
      ) : pr ? (
        <HoverCardRow icon={PullRequestGlyph.pullRequest}>
          #{pr.number} · {pr.repository}
        </HoverCardRow>
      ) : null}
      {project ? (
        <div className="flex min-w-0 items-center gap-2">
          <ProjectFavicon project={project} className="size-3 shrink-0" />
          <span className="truncate" dir={textDirection(project.title)}>
            {project.title}
          </span>
        </div>
      ) : null}
      {environment?.label ? (
        <div className="flex min-w-0 items-center gap-2">
          <EnvironmentMachineIcon kind={machine} className="size-3 shrink-0" />
          <span className="truncate" dir={textDirection(environment.label)}>
            {environment.label}
          </span>
        </div>
      ) : null}
      {worktreePath ? (
        <HoverCardRow icon={FolderGit2Icon}>
          <HoverCardCode value={formatWorktreePathForDisplay(worktreePath)} />
        </HoverCardRow>
      ) : null}
      {previousNames ? (
        <HoverCardRow
          icon={ArrowRightLeftIcon}
        >{gt`Handed off from ${{ names: previousNames }}`}</HoverCardRow>
      ) : null}
    </ThreadHoverCard>
  );
}
