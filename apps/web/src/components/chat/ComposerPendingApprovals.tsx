import {
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
  PUSH_HOOKS_APPROVAL_LABEL,
  PUSH_HOOKS_APPROVAL_QUESTION,
} from "@t3tools/client-runtime/state/thread-requests";
import { msg, T, useMessages, type Msg } from "gt-react";
import { ShieldIcon } from "lucide-react";
import { memo, useState, type ComponentProps } from "react";
import { type PendingApproval } from "../../session-logic";
import { InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ApprovalText } from "./ApprovalText";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";
import { PushHooksApprovalDetails } from "./PushHooksApprovalDetails";
import { ComposerBanner } from "./ComposerBanner";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import type { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";

const APPROVAL_PRESENTATION = {
  command: {
    label: msg("Command approval"),
    detailLabel: msg({ context: "noun, shell command awaiting approval" })`Command`,
  },
  "file-change": { label: msg("File change approval"), detailLabel: msg("File change") },
  "file-read": { label: msg("File read approval"), detailLabel: msg("File to read") },
  permission: { label: msg("App permission approval"), detailLabel: msg("Permission request") },
  "mcp-elicitation": { label: msg("App access approval"), detailLabel: msg("App access request") },
} satisfies Record<PendingApproval["requestKind"], { label: string; detailLabel: string | Msg }>;

type ApprovalProps = Pick<
  ComponentProps<typeof ComposerPendingApprovalActions>,
  "environmentId" | "onRespondToApproval"
> & {
  canOperateThread: boolean;
  respondingRequestIds: readonly RuntimeRequestId[];
};

export function ComposerPendingApprovals({
  pendingApprovals,
  heldRequestIds,
  ...props
}: ApprovalProps & {
  pendingApprovals: readonly PendingApproval[];
  heldRequestIds: ReadonlySet<string>;
}) {
  const visible = pendingApprovals.filter((approval) => !heldRequestIds.has(approval.requestId));
  if (!visible.length) return null;
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root>
        <div
          data-approval-dock
          className="max-h-[35dvh] divide-y divide-border overflow-y-auto group-has-[[data-waiting-strip-rows]]/banners:max-h-[max(1.75rem,calc(25dvh-5rem))]"
        >
          {visible.map((approval) => (
            <Approval key={approval.requestId} approval={approval} {...props} />
          ))}
        </div>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}

const Approval = memo(function Approval({
  approval,
  respondingRequestIds,
  canOperateThread,
  onRespondToApproval,
  environmentId,
}: ApprovalProps & { approval: PendingApproval }) {
  const [open, setOpen] = useState(true);
  const m = useMessages();
  const presentation = APPROVAL_PRESENTATION[approval.requestKind];
  const { pushHooks } = approval;
  const label = pushHooks ? PUSH_HOOKS_APPROVAL_LABEL : presentation.label;
  const canRespond = approval.responseCapability === "live";
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      role="group"
      aria-label={m(label)}
      data-v2-item-type="approval_request"
    >
      <CollapsibleTrigger
        render={<ComposerBanner.Row render={<button type="button" />} />}
        className="py-1"
      >
        <ComposerBanner.Icon className="text-warning [&>svg]:size-3.5">
          <ShieldIcon />
        </ComposerBanner.Icon>
        <ComposerBanner.Content>
          <span className="truncate text-warning-foreground">{m(label)}</span>
          {approval.appName ? (
            <span className="truncate text-muted-foreground">{approval.appName}</span>
          ) : null}
        </ComposerBanner.Content>
        <ComposerBanner.Actions>
          <ComposerBanner.ToggleIcon expanded={open} />
        </ComposerBanner.Actions>
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="flex min-w-0 flex-col gap-2 px-1.5 pb-1.5">
          {approval.fullAccessOverride ? (
            <span className="ms-auto">
              <Popover>
                <PopoverTrigger openOnHover render={<InlineButton tone="muted" />}>
                  {m(FULL_ACCESS_OVERRIDE_QUESTION)}
                </PopoverTrigger>
                <PopoverPopup
                  aria-label={m(FULL_ACCESS_OVERRIDE_QUESTION)}
                  tooltipStyle
                  side="top"
                  className="max-w-[min(22rem,calc(100vw-2rem))] whitespace-normal"
                >
                  {fullAccessOverrideExplanation(approval.fullAccessOverride, m)}
                </PopoverPopup>
              </Popover>
            </span>
          ) : null}
          <div className="flex min-w-0 flex-col gap-2 rounded-md bg-background px-2 py-1.5">
            {pushHooks ? (
              <>
                <span className="block min-w-0 text-foreground select-text! wrap-anywhere">
                  {m(PUSH_HOOKS_APPROVAL_QUESTION)}
                </span>
                <PushHooksApprovalDetails pushHooks={pushHooks} />
              </>
            ) : (
              <ApprovalText
                text={approval.detail || m(presentation.label)}
                label={m(presentation.detailLabel)}
                {...(approval.requestKind === "command"
                  ? {}
                  : { className: "font-sans text-muted-foreground" })}
              />
            )}
          </div>
          {approval.reason ? (
            <p className="text-muted-foreground select-text wrap-anywhere">{approval.reason}</p>
          ) : null}
          {canRespond ? (
            <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
              <ComposerPendingApprovalActions
                environmentId={environmentId}
                requestId={approval.requestId}
                disabled={!canOperateThread}
                isResponding={respondingRequestIds.includes(approval.requestId)}
                canRespond={canRespond}
                options={approval.options}
                onRespondToApproval={onRespondToApproval}
              />
            </div>
          ) : (
            <p className="text-warning-foreground">
              <T>Provider process is gone. Interrupt or restart the run to respond.</T>
            </p>
          )}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
});
