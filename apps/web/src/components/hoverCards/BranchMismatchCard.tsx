import { useGT } from "gt-react";
import { GitBranchIcon } from "lucide-react";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { HoverCardFooter, HoverCardRow, ThreadHoverCard } from "../ThreadHoverCard";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";

export function CopyBranchButton({ branch }: { branch: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () =>
      toastManager.add(
        stackedThreadToast({ type: "error", title: gt`Failed to copy branch name` }),
      ),
  });
  return (
    <Button variant="outline" size="xs" onClick={() => copyToClipboard(branch)}>
      {isCopied ? gt`Copied` : gt`Copy thread branch`}
    </Button>
  );
}

export function BranchMismatchRows({
  threadBranch,
  currentBranch,
}: {
  threadBranch: string;
  currentBranch: string;
}) {
  const gt = useGT();
  return (
    <div className="grid min-w-0 select-text gap-1.5">
      <HoverCardRow
        icon={GitBranchIcon}
        trailing={
          <bdi dir="ltr" className="block max-w-40 font-mono wrap-anywhere text-foreground">
            {threadBranch}
          </bdi>
        }
      >
        {gt`Thread`}
      </HoverCardRow>
      <HoverCardRow
        icon={GitBranchIcon}
        trailing={
          <bdi dir="ltr" className="block max-w-40 font-mono wrap-anywhere text-warning">
            {currentBranch}
          </bdi>
        }
      >
        {gt`Checked out`}
      </HoverCardRow>
    </div>
  );
}

export function BranchMismatchCard(props: { threadBranch: string; currentBranch: string }) {
  const gt = useGT();
  return (
    <ThreadHoverCard
      title={gt`Branch differs`}
      footer={
        <HoverCardFooter>
          <CopyBranchButton branch={props.threadBranch} />
        </HoverCardFooter>
      }
    >
      <BranchMismatchRows {...props} />
    </ThreadHoverCard>
  );
}
