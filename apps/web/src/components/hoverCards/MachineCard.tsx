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
import { ArrowLeftRightIcon, BoxesIcon, CircleCheckIcon, CircleDashedIcon } from "lucide-react";
import { environmentCatalog } from "~/connection/catalog";
import { environmentHostPressureAtom, environmentPresentations } from "~/state/presentation";
import { environmentProvidersIgnoringCheckedAtAtom } from "~/state/server";
import { usePreparedConnection } from "~/state/session";
import {
  HoverCardCallout,
  HoverCardCode,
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
  const entry = useAtomValue(
    environmentCatalog.catalogValueAtom,
    (catalog) => catalog.entries.get(environmentId) ?? null,
  );
  const connection = useAtomValue(environmentPresentations.connectionAtom(environmentId));
  const prepared = usePreparedConnection(environmentId);
  const warningKey = useAtomValue(environmentHostPressureAtom, (pressures) => {
    const pressure = pressures.get(environmentId);
    return pressure ? hostPressureWarningKinds(pressure).join(",") : "";
  });
  const providerCounts = useAtomValue(
    environmentProvidersIgnoringCheckedAtAtom(environmentId),
    (providers) => {
      if (!providers) return null;
      let ready = 0;
      for (const provider of providers) {
        if (provider.enabled && provider.status === "ready") ready += 1;
      }
      return `${ready}/${providers.length}`;
    },
  );
  const connected = connection?.phase === "connected";
  const active = connected && prepared._tag === "Some" ? prepared.value : null;
  const target = active?.target ?? entry?.target;
  const route =
    entry &&
    target &&
    connectionRoutes(entry).find(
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
  const warnings =
    connected && warningKey
      ? (warningKey.split(",") as ReturnType<typeof hostPressureWarningKinds>)
      : [];
  const counts =
    connected && providerCounts !== null
      ? (() => {
          const [readyText, totalText] = providerCounts.split("/");
          return { ready: Number(readyText), total: Number(totalText) };
        })()
      : null;
  return (
    <ThreadHoverCard
      title={entry?.target.label ?? label}
      footer={hint && <HoverCardFooter>{hint}</HoverCardFooter>}
    >
      {warnings.map((kind) => (
        <HoverCardCallout key={kind} tone="warning">
          {m(hostPressureTitle(kind, null))}
        </HoverCardCallout>
      ))}
      <HoverCardRow
        icon={connected ? CircleCheckIcon : CircleDashedIcon}
        tone={connected ? "success" : "muted"}
        trailing={target && transport}
      >
        {entry && connection ? connectionStatusText(connection, m) : gt`Machine not in this app`}
      </HoverCardRow>
      {host && (
        <HoverCardRow icon={ArrowLeftRightIcon}>
          <HoverCardCode value={host} />
        </HoverCardRow>
      )}
      {counts && (
        <HoverCardRow
          icon={BoxesIcon}
        >{gt`${{ ready: counts.ready }} of ${{ total: counts.total }} providers ready`}</HoverCardRow>
      )}
    </ThreadHoverCard>
  );
}
