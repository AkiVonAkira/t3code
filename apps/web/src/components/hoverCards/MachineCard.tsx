import { useAtomValue } from "@effect/atom-react";
import {
  connectionRouteAddress,
  connectionRouteId,
  connectionRoutes,
  connectionStatusText,
} from "@t3tools/client-runtime/connection";
import { hostPressureTitle } from "@t3tools/client-runtime/host-pressure-dismissals";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { hostPressureWarningKinds } from "@t3tools/contracts/resourceTelemetry";
import { useGT, useMessages } from "gt-react";
import { ArrowLeftRightIcon, BoxesIcon, CircleIcon } from "lucide-react";
import { useEnvironment, useEnvironmentProvidersIgnoringCheckedAt } from "~/state/environments";
import { environmentHostPressureAtom } from "~/state/presentation";
import { usePreparedConnection } from "~/state/session";
import {
  HoverCardCallout,
  HoverCardFooter,
  HoverCardRow,
  ThreadHoverCard,
} from "../ThreadHoverCard";

export function MachineCard({
  environmentId,
  label,
  hint,
}: {
  environmentId: EnvironmentId;
  label: string;
  hint?: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const environment = useEnvironment(environmentId);
  const prepared = usePreparedConnection(environmentId);
  const pressure = useAtomValue(environmentHostPressureAtom).get(environmentId);
  const providers = useEnvironmentProvidersIgnoringCheckedAt().get(environmentId);
  const connected = environment?.connection.phase === "connected";
  const active = connected && prepared._tag === "Some" ? prepared.value : null;
  const target = active?.target ?? environment?.entry.target;
  const route =
    environment &&
    target &&
    connectionRoutes(environment.entry).find(
      (candidate) => connectionRouteId(candidate.target) === connectionRouteId(target),
    );
  const transport =
    target?._tag === "RelayConnectionTarget"
      ? gt`Relay`
      : target?._tag === "SshConnectionTarget"
        ? gt`SSH tunnel`
        : gt`Direct`;
  const address = route ? connectionRouteAddress(route) : null;
  const host =
    target?._tag === "SshConnectionTarget"
      ? address
      : URL.parse(active?.httpBaseUrl ?? address ?? "")?.host;
  const warnings = connected && pressure ? hostPressureWarningKinds(pressure) : [];
  const ready = providers?.filter(
    (provider) => provider.enabled && provider.status === "ready",
  ).length;
  return (
    <ThreadHoverCard
      title={environment?.label ?? label}
      footer={hint && <HoverCardFooter>{hint}</HoverCardFooter>}
    >
      <HoverCardRow
        icon={CircleIcon}
        tone={connected ? "success" : "muted"}
        trailing={target && transport}
      >
        {environment
          ? connectionStatusText(environment.connection, m)
          : gt`Machine not in this app`}
      </HoverCardRow>
      {host && (
        <HoverCardRow icon={ArrowLeftRightIcon}>
          <bdi dir="ltr" className="font-mono">
            {host}
          </bdi>
        </HoverCardRow>
      )}
      {warnings.map((kind) => (
        <HoverCardCallout key={kind} tone="warning">
          {m(hostPressureTitle(kind, null))}
        </HoverCardCallout>
      ))}
      {connected && providers && ready !== undefined && (
        <HoverCardRow
          icon={BoxesIcon}
        >{gt`${{ ready }} of ${{ total: providers.length }} providers ready`}</HoverCardRow>
      )}
    </ThreadHoverCard>
  );
}
