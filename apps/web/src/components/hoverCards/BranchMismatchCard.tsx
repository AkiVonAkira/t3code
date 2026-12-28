import { useGT } from "gt-react";
import { GitBranchIcon } from "lucide-react";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import {
  HoverCardCode,
  HoverCardCopyAction,
  HoverCardFooter,
  HoverCardRow,
  ThreadHoverCard,
} from "../ThreadHoverCard";
import { stackedThreadToast, toastManager } from "../ui/toast";

export function CopyBranchButton({ branch, label }: { branch: string; label: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () =>
      toastManager.add(
        stackedThreadToast({ type: "error", title: gt`Failed to copy branch name` }),
      ),
  });
  return (
    <HoverCardCopyAction label={label} isCopied={isCopied} onCopy={() => copyToClipboard(branch)} />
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
      <HoverCardRow icon={GitBranchIcon} trailing={gt`Thread`}>
        <HoverCardCode value={threadBranch} />
      </HoverCardRow>
      <HoverCardRow icon={GitBranchIcon} tone="warning" trailing={gt`Checked out`}>
        <HoverCardCode value={currentBranch} />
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
          <CopyBranchButton branch={props.threadBranch} label={gt`Copy thread branch`} />
        </HoverCardFooter>
      }
    >
      <BranchMismatchRows {...props} />
    </ThreadHoverCard>
  );
}
