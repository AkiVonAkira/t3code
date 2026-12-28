import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { part, plural, useGT, useMessages } from "gt-react";
import { FileDiffIcon, GitBranchIcon, CheckIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useQuietThreadShellSelector } from "~/state/entities";
import { useLinkedThreadPullRequestSummary } from "~/state/pullRequests";
import { HoverCardRow, ThreadHoverCard } from "../ThreadHoverCard";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { linkedPullRequestRowDetails } from "../pullRequest/pullRequestList.logic";
import {
  pullRequestChecksStatePresentation,
  PullRequestDiffStat,
  resolvePullRequestState,
  reviewDecisionPresentation,
} from "../pullRequest/pullRequestPresentation";

export function PullRequestReadinessCard({
  threadRef,
  url,
  children,
}: {
  threadRef: ScopedThreadRef;
  url: string;
  children?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const projectId = useQuietThreadShellSelector(threadRef, (thread) => thread?.projectId ?? null);
  const link = useQuietThreadShellSelector(
    threadRef,
    (thread) => thread?.pullRequests.find((item) => item.url === url) ?? null,
  );
  const ref = link ?? sourceControlClients.parseChangeRequestUrl(url)?.link ?? null;
  const summary = useLinkedThreadPullRequestSummary(threadRef.environmentId, projectId, ref);
  const snapshot = link?.snapshot ?? null;
  const pr = summary ?? snapshot;
  if (!ref || !pr)
    return (
      children ?? (
        <ThreadHoverCard title={ref ? `${ref.repository} #${ref.number}` : url}>
          {null}
        </ThreadHoverCard>
      )
    );
  const state = resolvePullRequestState({ state: pr.state, isDraft: pr.isDraft ?? false }, m);
  const { checksState, reviewDecision, author, updatedAt } = linkedPullRequestRowDetails(
    summary,
    snapshot,
  );
  const checks = checksState ? pullRequestChecksStatePresentation(checksState, m) : null;
  const review = reviewDecision ? reviewDecisionPresentation(reviewDecision) : null;
  const mergeability = pr.mergeability ?? snapshot?.mergeability;
  const additions = pr.additions ?? snapshot?.additions;
  const deletions = pr.deletions ?? snapshot?.deletions;
  const count = pr.changedFiles ?? snapshot?.changedFiles;
  return (
    <ThreadHoverCard title={`#${ref.number} ${pr.title}`}>
      <HoverCardRow icon={state.Icon} trailing={state.label}>
        {ref.repository}
        {author ? ` · @${author.login}` : null}
      </HoverCardRow>
      <HoverCardRow
        icon={GitBranchIcon}
        trailing={updatedAt ? formatCompactRelativeTime(updatedAt, m) : null}
      >
        <bdi dir="ltr">
          {pr.baseBranch} ← {pr.headBranch}
        </bdi>
      </HoverCardRow>
      {checks ? (
        <HoverCardRow
          icon={checks.Icon}
          tone={
            checksState === "passing"
              ? "success"
              : checksState === "failing"
                ? "destructive"
                : "warning"
          }
        >
          {checks.label}
        </HoverCardRow>
      ) : null}
      {review ? (
        <HoverCardRow
          icon={review.Icon}
          tone={reviewDecision === "approved" ? "success" : "warning"}
        >
          {m(review.label)}
        </HoverCardRow>
      ) : null}
      {pr.state === "open" && mergeability === "conflicting" ? (
        <HoverCardRow
          icon={PullRequestGlyph.conflicting}
          tone="destructive"
        >{gt`Conflicts with ${{ baseBranch: pr.baseBranch }}`}</HoverCardRow>
      ) : pr.state === "open" && mergeability === "mergeable" ? (
        <HoverCardRow icon={CheckIcon} tone="success">{gt`No conflicts`}</HoverCardRow>
      ) : null}
      {count !== undefined || (additions !== undefined && deletions !== undefined) ? (
        <HoverCardRow
          icon={FileDiffIcon}
          trailing={
            count === undefined
              ? null
              : gt`${plural({ count }, { one: part`${{ count }} file`, other: part`${{ count }} files` })}`
          }
        >
          {additions !== undefined && deletions !== undefined ? (
            <PullRequestDiffStat additions={additions} deletions={deletions} />
          ) : null}
        </HoverCardRow>
      ) : null}
    </ThreadHoverCard>
  );
}
