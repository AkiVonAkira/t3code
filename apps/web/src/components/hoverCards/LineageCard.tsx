import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  isThreadPullRequestDismissed,
  threadPullRequestsOf,
  visibleThreadPullRequests,
} from "@t3tools/client-runtime/thread-pull-requests";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { FolderIcon, GitBranchIcon } from "lucide-react";
import { useProject, useQuietThreadShell } from "~/state/entities";
import { useEnvironmentConnected } from "~/state/environments";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentQuery } from "~/state/query";
import { providersIgnoringCheckedAtAtom } from "~/state/server";
import { HoverCardFooter, HoverCardRow, ThreadHoverCard } from "../ThreadHoverCard";
import { ThreadPullRequestsMiniList } from "../ThreadStatusIndicators";
import { SubagentTooltipContent } from "../chat/SubagentTooltipContent";

export function LineageCard({
  threadRef,
  fallback,
  title,
  hint,
}: {
  threadRef: ScopedThreadRef;
  fallback?: OrchestrationV2ThreadShell | null | undefined;
  title: string;
  hint: string;
}) {
  const { environmentId, threadId } = threadRef;
  const shell = useQuietThreadShell(threadRef)?.source ?? fallback;
  const connected = useEnvironmentConnected(environmentId);
  const family = useEnvironmentQuery(
    !shell && connected
      ? orchestrationEnvironment.threadFamily({ environmentId, input: { threadId } })
      : null,
  );
  const thread = shell ?? family.data?.threads.find((candidate) => candidate.id === threadId);
  const project = useProject(thread ? scopeProjectRef(environmentId, thread.projectId) : null);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const footer = <HoverCardFooter>{hint}</HoverCardFooter>;
  if (!thread) {
    return (
      <ThreadHoverCard title={title} footer={footer}>
        {null}
      </ThreadHoverCard>
    );
  }
  const links = threadPullRequestsOf(thread);
  const branchPr = thread.branchPullRequest;
  const pullRequests =
    branchPr &&
    !visibleThreadPullRequests(links).length &&
    !isThreadPullRequestDismissed(links, branchPr.url)
      ? threadPullRequestsOf({ linkedPullRequest: branchPr })
      : links;
  const selection = thread.modelSelection;
  const status = thread.activityRunStatus ?? thread.status;
  return (
    <SubagentTooltipContent
      title={title}
      model={selection.model}
      providerInstanceId={selection.instanceId}
      origin="app_owned"
      modelSelection={selection}
      providers={providers}
      provider={providers?.find((provider) => provider.instanceId === selection.instanceId)}
      status={
        status === "preparing" || status === "queued" || status === "starting"
          ? "pending"
          : status === "rolled_back"
            ? "interrupted"
            : status
      }
      footer={
        <>
          <div className="grid gap-1.5 pl-0.5 text-xs text-muted-foreground">
            {project && <HoverCardRow icon={FolderIcon}>{project.title}</HoverCardRow>}
            {thread.branch && <HoverCardRow icon={GitBranchIcon}>{thread.branch}</HoverCardRow>}
            {pullRequests.length > 0 ? (
              <ThreadPullRequestsMiniList
                environmentId={environmentId}
                projectId={thread.projectId}
                pullRequests={pullRequests}
              />
            ) : null}
          </div>
          {footer}
        </>
      }
    />
  );
}
