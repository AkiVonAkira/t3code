import { useAtomValue } from "@effect/atom-react";
import {
  type HostStorageSummary,
  percentOf,
  summarizeHostStorage,
} from "@t3tools/client-runtime/host-storage";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  HostPressure,
  HostPressureLevel,
  HostResourcesSnapshot,
} from "@t3tools/contracts/resourceTelemetry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT, plural, part } from "gt-react";
import { CpuIcon, HardDriveIcon } from "lucide-react";
import { Fragment, use, useState, useSyncExternalStore, type ReactNode } from "react";

import { isPageInView, subscribePageInView } from "../../lib/documentActivity";
import { formatBytes } from "../../lib/formatBytes";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { cn } from "../../lib/utils";
import { environmentHostPressureAtom, environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { HiddenThreadContext } from "./backgroundThread";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { usageToneTextColor, type UsageTone } from "./ThreadDetailsMeter";
import { UsageRow } from "./ThreadDetailsUsage";
import { METER_ROW_CLASS, THREAD_DETAILS_PANEL_ICON_CLASS } from "./threadDetailsPanelStyles";

const IDLE_HOST_RESOURCES_ATOM = Atom.make(
  AsyncResult.initial<HostResourcesSnapshot, never>(),
).pipe(Atom.withLabel("thread-details:machine-load:idle"));

const toneOf = (level: HostPressureLevel | undefined): UsageTone =>
  level === "severe" ? "error" : level === "elevated" ? "warning" : null;

function DiskTooltip({
  storage,
  diskPressure,
  pressureFreeBytes,
}: {
  readonly storage: HostStorageSummary;
  readonly diskPressure: HostPressureLevel | undefined;
  readonly pressureFreeBytes: number | null | undefined;
}) {
  const gt = useGT();
  const primaryFree = formatBytes(storage.primary.freeBytes);
  const primaryTotal = formatBytes(storage.primary.totalBytes);
  const diskCount = storage.disks.length;
  const hasWarning = diskPressure === "severe" || diskPressure === "elevated";
  const warningFreeBytes =
    storage.primarySource === "t3"
      ? pressureFreeBytes != null
        ? Math.min(storage.primary.freeBytes, pressureFreeBytes)
        : storage.primary.freeBytes
      : (pressureFreeBytes ?? null);
  const warningFree = warningFreeBytes === null ? null : formatBytes(warningFreeBytes);
  const singleDiskMatchesGauge =
    diskCount === 1 &&
    (storage.primarySource === "disks" ||
      (storage.disks[0]!.totalBytes === storage.primary.totalBytes &&
        storage.disks[0]!.freeBytes === storage.primary.freeBytes));
  const showDiskBreakdown = diskCount > 1 || (diskCount === 1 && !singleDiskMatchesGauge);

  let summaryHeadline: string;
  let summaryDetail: string;
  if (diskCount > 1 && storage.combined !== null) {
    const totalUsed = formatBytes(storage.combined.usedBytes);
    const totalCapacity = formatBytes(storage.combined.totalBytes);
    const totalFree = formatBytes(storage.combined.freeBytes);
    summaryHeadline = gt`${{ free: totalFree }} free across ${plural(
      { count: diskCount },
      {
        one: part`${{ count: diskCount }} disk`,
        other: part`${{ count: diskCount }} disks`,
      },
    )}`;
    summaryDetail = gt`${{ used: totalUsed }} / ${{ total: totalCapacity }} used (${{ percent: storage.combined.usedPercent }}%)`;
  } else if (singleDiskMatchesGauge) {
    summaryHeadline = gt`${{ free: primaryFree }} free of ${{ total: primaryTotal }}`;
    summaryDetail = gt`${{ percent: storage.primary.usedPercent }}% used · 1 disk · ${{ name: storage.disks[0]!.displayName }}`;
  } else {
    summaryHeadline = gt`${{ free: primaryFree }} free of ${{ total: primaryTotal }}`;
    summaryDetail = gt`${{ percent: storage.primary.usedPercent }}% used`;
  }

  return (
    <>
      {diskPressure === "severe" ? (
        <>
          <span className="text-error-foreground">
            {warningFree !== null
              ? gt`Almost out of disk space · ${{ free: warningFree }} free`
              : gt`Almost out of disk space`}
          </span>
          <span className="text-muted-foreground">
            {gt`Agents fail once the disk is full. Free space or remove unused worktrees.`}
          </span>
        </>
      ) : diskPressure === "elevated" ? (
        <span className="text-warning-foreground">
          {warningFree !== null
            ? gt`Running low on disk space · ${{ free: warningFree }} free`
            : gt`Running low on disk space`}
        </span>
      ) : null}
      <div
        className={
          hasWarning
            ? "mt-1.5 flex flex-col gap-0.5 border-t border-border/60 pt-1.5"
            : "flex flex-col gap-0.5"
        }
      >
        <span className="text-foreground">{summaryHeadline}</span>
        <span className="text-muted-foreground">{summaryDetail}</span>
      </div>
      {showDiskBreakdown ? (
        <div className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-3 gap-y-0.5 border-t border-border/60 pt-1.5 tabular-nums">
          {storage.disks.map((disk) => (
            <div key={disk.mount} className="col-span-3 grid grid-cols-subgrid items-baseline">
              <span className="flex min-w-0 items-baseline gap-1.5">
                <span
                  dir={disk.displayName === disk.mount ? "ltr" : "auto"}
                  className="truncate text-foreground"
                >
                  {disk.displayName}
                </span>
                {disk.isT3Storage ? (
                  <span className="shrink-0 text-3xs text-muted-foreground">T3</span>
                ) : null}
              </span>
              <span className="whitespace-nowrap text-end text-foreground/80">
                {`${formatBytes(disk.usedBytes)} / ${formatBytes(disk.totalBytes)}`}
              </span>
              <span className="whitespace-nowrap text-end text-muted-foreground">
                {`${disk.usedPercent}%`}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}

interface MachineGauge {
  readonly id: "cpu" | "memory" | "disk";
  readonly label: string;
  readonly summary: string | null;
  readonly tone: UsageTone;
  readonly amount: string;
  readonly spokenAmount: string;
  readonly detail: ReactNode;
}

/** CPU, memory and disk on the machine the thread runs on, colored by whether work there stalls. */
export function ThreadDetailsMachineLoad({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const hiddenThread = use(HiddenThreadContext);
  const view = useOwnerWindow();
  const inView = useSyncExternalStore(
    (listener) => subscribePageInView(listener, view),
    () => isPageInView(view),
  );
  const pollingActive = !hiddenThread && inView;
  const result = useAtomValue(
    pollingActive
      ? serverEnvironment.liveHostResources({ environmentId, input: {} })
      : IDLE_HOST_RESOURCES_ATOM,
  );
  const pressure = useAtomValue(environmentHostPressureAtom, (pressures) =>
    pressures.get(environmentId),
  );
  const connected = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => presentations.get(environmentId)?.connection.phase === "connected",
  );
  // A reconnecting query keeps its last sample, also briefly after it reconnects. Live gauges
  // stay hidden until a sample newer than the one held when the connection dropped arrives.
  const sample = result._tag === "Success" ? result.value : null;
  const [staleSample, setStaleSample] = useState<typeof sample>(null);
  if (!connected && sample !== null && sample !== staleSample) setStaleSample(sample);
  if (!connected || sample === null || sample === staleSample) return null;
  return <MachineLoadSection snapshot={sample} pressure={pressure} />;
}

export function MachineLoadSection({
  snapshot,
  pressure,
}: {
  readonly snapshot: HostResourcesSnapshot;
  readonly pressure: HostPressure | undefined;
}) {
  const gt = useGT();
  const usedMemory = snapshot.totalMemoryBytes - snapshot.availableMemoryBytes;
  const storage = summarizeHostStorage(snapshot);
  const cpuTone = toneOf(pressure?.cpu);
  const ioTone = toneOf(pressure?.io);
  const ioDetail = gt`Some tasks are waiting for disk reads or writes.`;
  const cpuPercent = snapshot.cpuUtilization === null ? null : percentOf(snapshot.cpuUtilization);
  const memoryPercent =
    snapshot.totalMemoryBytes > 0 ? percentOf(usedMemory / snapshot.totalMemoryBytes) : null;
  const memoryAmount = `${formatBytes(usedMemory)} / ${formatBytes(snapshot.totalMemoryBytes)}`;
  const memoryStalls = pressure?.memory !== undefined && pressure.memory !== "none";
  const gauges: ReadonlyArray<MachineGauge> = [
    {
      id: "cpu",
      label: gt({ context: "machine load row label" })`CPU`,
      summary: cpuPercent === null ? null : gt`CPU ${{ percent: cpuPercent }}%`,
      tone: cpuTone,
      amount: cpuPercent === null ? gt`Unavailable` : `${cpuPercent}%`,
      spokenAmount: cpuPercent === null ? gt`Unavailable` : `${cpuPercent}%`,
      detail:
        cpuTone === null
          ? gt`${plural(
              { count: snapshot.cpuCount },
              {
                one: part`${{ count: snapshot.cpuCount }} CPU`,
                other: part`${{ count: snapshot.cpuCount }} CPUs`,
              },
            )}`
          : gt`Some tasks are waiting for a free CPU.`,
    },
    {
      id: "memory",
      label: gt({ context: "machine load row label" })`Memory`,
      summary: memoryPercent === null ? null : gt`Memory ${{ percent: memoryPercent }}%`,
      tone: toneOf(pressure?.memory),
      amount: memoryAmount,
      spokenAmount: memoryAmount,
      detail: memoryStalls
        ? gt`Agents keep waiting while the system frees up memory.`
        : gt`${{ available: formatBytes(snapshot.availableMemoryBytes) }} available`,
    },
    ...(storage === null
      ? []
      : [
          {
            id: "disk" as const,
            label: gt({ context: "machine load row label" })`Disk`,
            summary: gt`Disk ${{ percent: storage.primary.usedPercent }}%`,
            tone: toneOf(pressure?.disk),
            amount: `${formatBytes(storage.primary.usedBytes)} / ${formatBytes(storage.primary.totalBytes)}`,
            spokenAmount: gt`${{ used: formatBytes(storage.primary.usedBytes) }} of ${{ total: formatBytes(storage.primary.totalBytes) }} used, ${{ free: formatBytes(storage.primary.freeBytes) }} free`,
            detail: (
              <DiskTooltip
                storage={storage}
                diskPressure={pressure?.disk}
                pressureFreeBytes={pressure?.diskFreeBytes}
              />
            ),
          },
        ]),
  ];
  const summaries = gauges.filter((gauge) => gauge.summary !== null);
  return (
    <ThreadDetailsSection
      headingId="thread-details-machine-load-heading"
      title={gt`Machine load`}
      showHeading={false}
    >
      <div className="flex flex-col">
        <Tooltip>
          <TooltipTrigger
            render={
              // Without a role, NVDA browse mode ignores the label and reads the visible text.
              <div
                role="img"
                tabIndex={0}
                aria-label={gauges
                  .map(({ label, spokenAmount }) => gt`${{ label }}: ${{ value: spokenAmount }}`)
                  .join(". ")}
                className={cn(METER_ROW_CLASS, "cursor-default")}
              />
            }
          >
            <CpuIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
            <span className="min-w-0 flex-1 truncate text-xs font-normal text-muted-foreground tabular-nums">
              {summaries.map(({ id, summary, tone }, index) => (
                <Fragment key={id}>
                  {index > 0 ? " · " : null}
                  <span className={cn(usageToneTextColor(tone))}>{summary}</span>
                </Fragment>
              ))}
            </span>
          </TooltipTrigger>
          <TooltipPopup side="left" sideOffset={16}>
            <div className="flex flex-col gap-1.5">
              {gauges.map(({ id, label, amount, tone, detail }) => (
                <div
                  key={id}
                  className="flex flex-col gap-0.5 not-first:border-t not-first:border-border/60 not-first:pt-1.5"
                >
                  <span className="flex justify-between gap-4 text-foreground tabular-nums">
                    <span>{label}</span>
                    <span className={cn(usageToneTextColor(tone))}>{amount}</span>
                  </span>
                  {typeof detail === "string" ? (
                    <span className="text-muted-foreground">{detail}</span>
                  ) : (
                    detail
                  )}
                </div>
              ))}
            </div>
          </TooltipPopup>
        </Tooltip>
        {ioTone !== null ? (
          <UsageRow
            icon={<HardDriveIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />}
            label={gt({ context: "machine load row label" })`Disk I/O`}
            fill={null}
            tone={ioTone}
            value={
              ioTone === "error"
                ? gt({ context: "disk I/O wait time" })`High wait time`
                : gt({ context: "disk I/O wait time" })`Elevated wait time`
            }
            description={[ioDetail]}
            tooltip={ioDetail}
          />
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}
