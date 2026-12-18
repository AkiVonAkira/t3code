import type { ProviderMentionSkill } from "@t3tools/client-runtime/providerSkills";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  resolveProjectDisplayTitle,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { useLocale } from "gt-react";
export { useLocale as useScreenshotExportLocale } from "gt-react";
import {
  CameraIcon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  ListChecksIcon,
  LoaderCircleIcon,
  XIcon,
} from "lucide-react";
import {
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useClientSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { useProjects, useQuietThreadShell } from "~/state/entities";
import type { ThemeAppearance } from "~/themePalette";
import { Button } from "../ui/button";
import { Toggle } from "../ui/toggle";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import {
  captureElementToPngBlob,
  copyPngBlobToClipboard,
  downloadPngBlob,
  resolveScreenshotTheme,
} from "./screenshotCapture";
import {
  buildScreenshotFilename,
  clearScreenshotSelection,
  closeScreenshotExport,
  getScreenshotExportCopy,
  isSelectableScreenshotRow,
  openScreenshotExport,
  orderSelectedScreenshotRows,
  selectAllScreenshotRows,
  setScreenshotPreviewOpen,
  toggleScreenshotExport,
  toggleScreenshotRow,
  updateScreenshotExportOptions,
  useScreenshotExportStore,
  type ScreenshotThemeMode,
  type ScreenshotWidthPreset,
} from "./screenshotExportStore";
import { ThreadScreenshotCard } from "./ThreadScreenshotCard";
import {
  TimelineRowCtx,
  type TimelineRow,
  type TimelineRowSharedState,
} from "./timelineRowContext";

const EMPTY_SCREENSHOT_ROW_IDS: ReadonlyArray<string> = [];

export function useScreenshotTimelineSelection(
  routeThreadKey: string,
  rows: ReadonlyArray<MessagesTimelineRow>,
): {
  readonly active: boolean;
  readonly selectableRowIds: ReadonlyArray<string>;
  readonly extraDataKey: string;
  readonly rowContext: Pick<
    TimelineRowSharedState,
    "screenshotSelectionActive" | "screenshotSelectedRowIds" | "onToggleScreenshotRow"
  >;
} {
  const active = useScreenshotExportStore((state) => state.threadKey === routeThreadKey);
  const selectedIds = useScreenshotExportStore((state) =>
    state.threadKey === routeThreadKey ? state.selectedRowIds : EMPTY_SCREENSHOT_ROW_IDS,
  );
  const selectableRowIds = active
    ? rows.filter(isSelectableScreenshotRow).map((row) => row.id)
    : EMPTY_SCREENSHOT_ROW_IDS;
  const selectedIdSet = new Set(selectedIds);
  const onToggleScreenshotRow = useStableCallback((rowId: string, shiftKey: boolean) => {
    toggleScreenshotRow(rowId, selectableRowIds, shiftKey);
  });

  return {
    active,
    selectableRowIds,
    extraDataKey: active ? `on:${selectedIds.join(",")}` : "off",
    rowContext: {
      screenshotSelectionActive: active,
      screenshotSelectedRowIds: selectedIdSet,
      onToggleScreenshotRow,
    },
  };
}

export function ScreenshotSelectableRow({
  row,
  children,
}: {
  readonly row: TimelineRow;
  readonly children: ReactNode;
}) {
  const ctx = use(TimelineRowCtx);
  const selectionMode = ctx.screenshotSelectionActive === true;
  if (!selectionMode) {
    return <>{children}</>;
  }
  const selectable = isSelectableScreenshotRow(row);
  if (!selectable) {
    return (
      <div className="pointer-events-none select-none opacity-40 transition-opacity">
        {children}
      </div>
    );
  }
  const selected = ctx.screenshotSelectedRowIds?.has(row.id) ?? false;
  return (
    <div
      role="checkbox"
      tabIndex={0}
      aria-checked={selected}
      data-screenshot-selectable="true"
      data-screenshot-selected={selected ? "true" : "false"}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        ctx.onToggleScreenshotRow?.(row.id, event.shiftKey);
      }}
      onKeyDown={(event) => {
        if (event.key === " " || event.key === "Enter") {
          event.preventDefault();
          ctx.onToggleScreenshotRow?.(row.id, event.shiftKey);
        }
      }}
      // Marks never resize or move the row. A bubble (user message or steer chip) gets a ring
      // inside its own edge, since the lane clips anything past its width; other rows get a tint
      // and a bar that stay inside the lane.
      data-screenshot-mark={isBubbleRow(row) ? "bubble" : "block"}
      className="group/select-row relative cursor-pointer outline-none"
    >
      <div className="pointer-events-none select-none">{children}</div>
      {isBubbleRow(row) ? null : (
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-0 rounded-md transition-colors group-focus-visible/select-row:ring-2 group-focus-visible/select-row:ring-ring group-focus-visible/select-row:ring-inset",
            selected ? "bg-primary/[0.07]" : "group-hover/select-row:bg-muted/30",
          )}
        >
          {selected ? (
            <span className="absolute inset-y-1 left-0 w-0.5 rounded-full bg-primary" />
          ) : null}
        </span>
      )}
    </div>
  );
}

function isBubbleRow(row: TimelineRow): boolean {
  return row.kind === "sent-message" || (row.kind === "message" && row.message.role === "user");
}

function SelectionBarAction({
  compact,
  label,
  icon,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, "size"> & {
  readonly compact: boolean;
  readonly label: string;
  readonly icon: ReactNode;
}) {
  if (!compact) {
    return (
      <Button type="button" size="xs" {...props}>
        {icon}
        {children ?? label}
      </Button>
    );
  }
  return (
    <SharedTooltipTrigger render={<span className="flex" />} label={label}>
      <Button type="button" size="icon-xs" aria-label={label} {...props}>
        {icon}
      </Button>
    </SharedTooltipTrigger>
  );
}

const SELECTION_BAR_GAP = 12;

/** Right edge of the text and icons inside `root`; flex boxes stretch past what they show. */
function inkRight(root: Element): number | null {
  let right: number | null = null;
  const range = root.ownerDocument.createRange();
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue;
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (rect.width > 0) right = Math.max(right ?? rect.right, rect.right);
  }
  for (const icon of root.querySelectorAll("svg")) {
    const rect = icon.getBoundingClientRect();
    if (rect.width > 0) right = Math.max(right ?? rect.right, rect.right);
  }
  return right;
}

interface SelectionBarSlot {
  readonly header: HTMLElement;
  readonly left: number;
  readonly compact: boolean;
  readonly placed: boolean;
}

/**
 * Places the selection bar in the chat header, centered on the message column and clear of the
 * breadcrumb and panel toggles. It drops its labels when the full bar, centered, would overlap either.
 */
function useSelectionBarSlot() {
  const laneRef = useRef<HTMLSpanElement>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const placeRef = useRef<(() => void) | null>(null);
  const stopBarRef = useRef<(() => void) | null>(null);
  const fullWidthRef = useRef(0);
  const [slot, setSlot] = useState<SelectionBarSlot | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the header, breadcrumb, toggles and message column, which live outside this layer
  useLayoutEffect(() => {
    const lane = laneRef.current;
    const header = lane
      ?.closest("[data-chat-column]")
      ?.querySelector<HTMLElement>("[data-chat-header]");
    if (!lane || !header) return;
    const breadcrumb = header.querySelector("[data-chat-header-content]");
    const place = () => {
      const headerRect = header.getBoundingClientRect();
      const laneRect = lane.getBoundingClientRect();
      let minLeft = SELECTION_BAR_GAP;
      const crumbRight = breadcrumb ? inkRight(breadcrumb) : null;
      if (crumbRight !== null) {
        minLeft = Math.max(minLeft, crumbRight - headerRect.left + SELECTION_BAR_GAP);
      }
      let maxRight = headerRect.width - SELECTION_BAR_GAP;
      const toggles = header.ownerDocument.querySelector("[data-panel-layout-controls]");
      const togglesRect = toggles?.getBoundingClientRect();
      if (
        togglesRect &&
        togglesRect.top < headerRect.bottom &&
        togglesRect.bottom > headerRect.top
      ) {
        maxRight = Math.min(maxRight, togglesRect.left - headerRect.left - SELECTION_BAR_GAP);
      }
      const bar = barRef.current;
      const barCompact = bar?.dataset.compact === "true";
      if (bar && !barCompact) fullWidthRef.current = bar.offsetWidth;

      const center = laneRect.left - headerRect.left + laneRect.width / 2;
      const fullWidth = fullWidthRef.current;
      const compact = center - fullWidth / 2 < minLeft || center + fullWidth / 2 > maxRight;
      const width = bar && barCompact === compact ? bar.offsetWidth : 0;
      const left = Math.round(Math.max(minLeft, Math.min(center - width / 2, maxRight - width)));
      const placed = width > 0;
      setSlot((previous) =>
        previous?.header === header &&
        previous.left === left &&
        previous.compact === compact &&
        previous.placed === placed
          ? previous
          : { header, left, compact, placed },
      );
    };
    placeRef.current = place;
    const stop = observeResize(breadcrumb ? [header, lane, breadcrumb] : [header, lane], place);
    place();
    return () => {
      stop();
      placeRef.current = null;
    };
  }, []);

  const setBar = (node: HTMLDivElement | null) => {
    barRef.current = node;
    stopBarRef.current?.();
    stopBarRef.current = node && placeRef.current ? observeResize(node, placeRef.current) : null;
  };
  return { laneRef, setBar, slot };
}

export function buildScreenshotExportCommandItem(input: {
  readonly threadRef: ScopedThreadRef;
  readonly locale: string;
  readonly iconClassName: string;
}) {
  const threadKey = scopedThreadKey(input.threadRef);
  const copy = getScreenshotExportCopy(input.locale.startsWith("zh"));
  return {
    kind: "action" as const,
    value: "action:export-thread-screenshot",
    searchTerms: [
      "screenshot",
      "export",
      "share",
      "image",
      "png",
      "bubble",
      "长截图",
      "截图",
      "导出",
      "分享",
      "气泡",
    ],
    title: copy.paletteAction,
    icon: <CameraIcon className={input.iconClassName} />,
    run: async () => {
      openScreenshotExport(threadKey);
    },
  };
}

export function ScreenshotExportHeaderButton({
  threadRef,
}: {
  readonly threadRef: ScopedThreadRef;
}) {
  const threadKey = scopedThreadKey(threadRef);
  const locale = useLocale();
  const copy = getScreenshotExportCopy(locale.startsWith("zh"));
  const active = useScreenshotExportStore((state) => state.threadKey === threadKey);

  return (
    // Same Toggle, size and icon as the panel toggles it sits beside.
    <SharedTooltipTrigger
      render={<span className="flex shrink-0" />}
      label={active ? copy.exitAction : copy.entryAction}
    >
      <Toggle
        className="shrink-0 [-webkit-app-region:no-drag]"
        pressed={active}
        onPressedChange={() => toggleScreenshotExport(threadKey)}
        aria-label={active ? copy.exitAction : copy.entryAction}
        data-testid="chat-header-screenshot-export-button"
        variant="ghost"
        size="sm"
      >
        <CameraIcon aria-hidden className="size-4" />
      </Toggle>
    </SharedTooltipTrigger>
  );
}

interface ThreadScreenshotExportLayerProps {
  readonly routeThreadKey: string;
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  readonly selectableRowIds: ReadonlyArray<string>;
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null;
  readonly markdownCwd: string | undefined;
  readonly resolvedTheme: ThemeAppearance;
  readonly timestampFormat: TimestampFormat;
  readonly skills: ReadonlyArray<ProviderMentionSkill>;
}

type ExportActionKind = "copy" | "download";

export function ThreadScreenshotExportLayer({
  routeThreadKey,
  rows,
  selectableRowIds,
  environmentId,
  threadRef,
  markdownCwd,
  resolvedTheme: currentAppearance,
  timestampFormat,
  skills,
}: ThreadScreenshotExportLayerProps) {
  const locale = useLocale();
  const copy = getScreenshotExportCopy(locale.startsWith("zh"));
  const selectedRowIds = useScreenshotExportStore((state) =>
    state.threadKey === routeThreadKey ? state.selectedRowIds : EMPTY_SCREENSHOT_ROW_IDS,
  );
  const previewOpen = useScreenshotExportStore(
    (state) => state.threadKey === routeThreadKey && state.previewOpen,
  );
  const options = useScreenshotExportStore((state) => state.options);

  const threadShell = useQuietThreadShell(threadRef);
  const projects = useProjects();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const activeProject =
    threadShell !== null
      ? (projects.find(
          (project) =>
            project.environmentId === threadShell.environmentId &&
            project.id === threadShell.projectId,
        ) ?? null)
      : null;
  const projectName =
    activeProject && !activeProject.isScratch
      ? resolveProjectDisplayTitle(activeProject, projects, projectGroupingSettings)
      : null;
  const threadTitle = threadShell?.title.trim() || "T3 Code";

  const selectedRows = orderSelectedScreenshotRows(rows, selectedRowIds);
  const selectedCount = selectedRows.length;
  const totalSelectableCount = selectableRowIds.length;
  const allSelected = totalSelectableCount > 0 && selectedCount >= totalSelectableCount;

  const previewCardRef = useRef<HTMLDivElement>(null);
  const offscreenCardRef = useRef<HTMLDivElement>(null);
  const [busyAction, setBusyAction] = useState<ExportActionKind | null>(null);
  const [pendingOffscreenAction, setPendingOffscreenAction] = useState<ExportActionKind | null>(
    null,
  );
  const [exportedAt, setExportedAt] = useState(() => new Date());

  const resolvedExportTheme = resolveScreenshotTheme(options.themeMode, currentAppearance);
  const barSlot = useSelectionBarSlot();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape key exits bubble selection mode while preview dialog is closed
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || previewOpen) return;
      event.preventDefault();
      closeScreenshotExport();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [previewOpen]);

  const executeCaptureFromElement = async (
    element: HTMLElement,
    action: ExportActionKind,
    stampDate: Date,
  ) => {
    setBusyAction(action);
    try {
      const result = await captureElementToPngBlob(element, {
        resolvedTheme: resolvedExportTheme,
      });
      if (action === "copy") {
        await copyPngBlobToClipboard(result.blob);
        toastManager.add({
          type: "success",
          title: copy.copiedOk,
          description: copy.formatCopiedDims(result.pixelWidth, result.pixelHeight),
        });
      } else {
        const filename = buildScreenshotFilename(threadTitle, stampDate);
        downloadPngBlob(result.blob, filename);
        toastManager.add({
          type: "success",
          title: copy.savedOk,
          description: filename,
        });
      }
    } catch (error) {
      const isClipboardUnsupported =
        error instanceof Error && error.message === "CLIPBOARD_IMAGE_UNSUPPORTED";
      toastManager.add({
        type: "error",
        title: copy.failedOp,
        description: isClipboardUnsupported
          ? copy.clipboardUnsupported
          : error instanceof Error
            ? error.message
            : undefined,
      });
    } finally {
      setBusyAction(null);
      setPendingOffscreenAction(null);
    }
  };

  const runOffscreenCapture = useEffectEvent((action: ExportActionKind) => {
    const element = offscreenCardRef.current;
    if (!element) {
      setPendingOffscreenAction(null);
      return;
    }
    void executeCaptureFromElement(element, action, exportedAt);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- triggers offscreen DOM-to-PNG capture once the hidden card finishes mounting
  useEffect(() => {
    if (pendingOffscreenAction === null) return;
    runOffscreenCapture(pendingOffscreenAction);
  }, [pendingOffscreenAction]);

  const triggerInstantExport = (action: ExportActionKind) => {
    if (selectedCount === 0 || busyAction !== null) return;
    const now = new Date();
    setExportedAt(now);
    if (previewOpen && previewCardRef.current) {
      void executeCaptureFromElement(previewCardRef.current, action, now);
      return;
    }
    setPendingOffscreenAction(action);
  };

  const widthPresets: ReadonlyArray<{ id: ScreenshotWidthPreset; label: string }> = [
    { id: "compact", label: copy.widthCompact },
    { id: "standard", label: copy.widthStandard },
    { id: "wide", label: copy.widthWide },
  ];
  const themeModes: ReadonlyArray<{ id: ScreenshotThemeMode; label: string }> = [
    { id: "current", label: copy.themeCurrent },
    { id: "light", label: copy.themeLight },
    { id: "dark", label: copy.themeDark },
  ];

  return (
    <>
      {/* A zero-height copy of the banner lane, so the header bar can center on the message column. */}
      <span
        ref={barSlot.laneRef}
        aria-hidden
        className="chat-banner-lane pointer-events-none absolute top-0 h-0"
      />
      {barSlot.slot
        ? createPortal(
            <div
              ref={barSlot.setBar}
              data-testid="screenshot-selection-bar"
              data-compact={barSlot.slot.compact ? "true" : "false"}
              style={{ left: barSlot.slot.left }}
              className={cn(
                "absolute top-1/2 z-10 flex -translate-y-1/2 items-center gap-1 whitespace-nowrap text-xs [-webkit-app-region:no-drag]",
                !barSlot.slot.placed && "invisible",
              )}
            >
              <span className="flex items-center gap-1.5 pr-1">
                <CameraIcon aria-hidden className="size-3.5 text-primary" />
                {selectedCount > 0 ? (
                  <span className="font-medium text-foreground tabular-nums">
                    {barSlot.slot.compact
                      ? `${selectedCount}/${totalSelectableCount}`
                      : copy.formatSelectedCount(selectedCount, totalSelectableCount)}
                  </span>
                ) : (
                  <span className="text-muted-foreground">
                    {barSlot.slot.compact
                      ? copy.emptyPrompt
                      : `${copy.emptyPrompt} · ${copy.shiftGuide}`}
                  </span>
                )}
              </span>
              <div className="h-4 w-px bg-border/70" aria-hidden />
              <SelectionBarAction
                compact={barSlot.slot.compact}
                variant="ghost"
                label={allSelected ? copy.clearSelection : copy.selectAll}
                icon={<ListChecksIcon aria-hidden className="size-3.5" />}
                disabled={totalSelectableCount === 0}
                onClick={() =>
                  allSelected
                    ? clearScreenshotSelection()
                    : selectAllScreenshotRows(selectableRowIds)
                }
              />
              <div className="h-4 w-px bg-border/70" aria-hidden />
              <SelectionBarAction
                compact={barSlot.slot.compact}
                variant="ghost"
                label={copy.openPreview}
                icon={<EyeIcon aria-hidden className="size-3.5" />}
                disabled={selectedCount === 0 || busyAction !== null}
                onClick={() => {
                  setExportedAt(new Date());
                  setScreenshotPreviewOpen(true);
                }}
              />
              <SelectionBarAction
                compact={barSlot.slot.compact}
                variant="ghost"
                label={busyAction === "copy" ? copy.exporting : copy.copyPng}
                icon={
                  busyAction === "copy" ? (
                    <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
                  ) : (
                    <CopyIcon aria-hidden className="size-3.5" />
                  )
                }
                disabled={selectedCount === 0 || busyAction !== null}
                onClick={() => triggerInstantExport("copy")}
              />
              <SelectionBarAction
                compact={barSlot.slot.compact}
                variant="default"
                label={busyAction === "download" ? copy.exporting : copy.savePng}
                icon={
                  busyAction === "download" ? (
                    <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
                  ) : (
                    <DownloadIcon aria-hidden className="size-3.5" />
                  )
                }
                disabled={selectedCount === 0 || busyAction !== null}
                onClick={() => triggerInstantExport("download")}
              />
              <SharedTooltipTrigger render={<span className="flex" />} label={copy.close}>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={copy.close}
                  onClick={closeScreenshotExport}
                >
                  <XIcon aria-hidden className="size-3.5" />
                </Button>
              </SharedTooltipTrigger>
            </div>,
            barSlot.slot.header,
          )
        : null}

      {pendingOffscreenAction !== null && !previewOpen && selectedRows.length > 0 ? (
        <div
          aria-hidden="true"
          style={{
            position: "fixed",
            left: "-100000px",
            top: 0,
            pointerEvents: "none",
            zIndex: -1,
          }}
        >
          <ThreadScreenshotCard
            ref={offscreenCardRef}
            rows={selectedRows}
            threadTitle={threadTitle}
            projectName={projectName}
            environmentId={environmentId}
            threadRef={threadRef}
            markdownCwd={markdownCwd}
            skills={skills}
            timestampFormat={timestampFormat}
            options={options}
            resolvedTheme={resolvedExportTheme}
            copy={copy}
            exportedAt={exportedAt}
          />
        </div>
      ) : null}

      <Dialog
        open={previewOpen}
        onOpenChange={(open) => {
          if (!open && busyAction === null) setScreenshotPreviewOpen(false);
        }}
      >
        <DialogPopup className="max-w-5xl">
          <DialogHeader>
            <DialogTitle>{copy.modalName}</DialogTitle>
            <DialogDescription>{copy.modalSub}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border/70 bg-muted/30 px-3 py-2 text-xs">
                <div className="flex items-center gap-1.5">
                  <span className="text-muted-foreground">{copy.widthGroup}</span>
                  <div className="inline-flex rounded-lg border border-border/70 bg-background p-0.5">
                    {widthPresets.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => updateScreenshotExportOptions({ widthPreset: preset.id })}
                        className={cn(
                          "cursor-pointer rounded-md px-2 py-0.5 font-medium transition-colors",
                          options.widthPreset === preset.id
                            ? "bg-primary text-primary-foreground"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-muted-foreground">{copy.themeGroup}</span>
                  <div className="inline-flex rounded-lg border border-border/70 bg-background p-0.5">
                    {themeModes.map((mode) => (
                      <button
                        key={mode.id}
                        type="button"
                        onClick={() => updateScreenshotExportOptions({ themeMode: mode.id })}
                        className={cn(
                          "cursor-pointer rounded-md px-2 py-0.5 font-medium transition-colors",
                          options.themeMode === mode.id
                            ? "bg-primary text-primary-foreground"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {mode.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      ["includeHeader", copy.optHeader],
                      ["includeTimestamps", copy.optTimestamp],
                      ["includeFooter", copy.optFooter],
                    ] as const
                  ).map(([key, label]) => {
                    const enabled = options[key];
                    return (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={enabled}
                        onClick={() => updateScreenshotExportOptions({ [key]: !enabled })}
                        className={cn(
                          "inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 font-medium transition-colors",
                          enabled
                            ? "border-primary/40 bg-primary/10 text-foreground"
                            : "border-border/70 bg-background text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <span
                          aria-hidden
                          className={cn(
                            "flex size-3.5 items-center justify-center rounded-sm border",
                            enabled
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-border bg-transparent",
                          )}
                        >
                          {enabled ? <CheckIcon className="size-2.5" /> : null}
                        </span>
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div
                className="overflow-auto rounded-xl border border-border/70 bg-muted/25 p-4"
                style={{ maxHeight: "62vh" }}
              >
                <div className="flex min-w-fit justify-center">
                  <ThreadScreenshotCard
                    ref={previewCardRef}
                    rows={selectedRows}
                    threadTitle={threadTitle}
                    projectName={projectName}
                    environmentId={environmentId}
                    threadRef={threadRef}
                    markdownCwd={markdownCwd}
                    skills={skills}
                    timestampFormat={timestampFormat}
                    options={options}
                    resolvedTheme={resolvedExportTheme}
                    copy={copy}
                    exportedAt={exportedAt}
                  />
                </div>
              </div>
            </div>
          </DialogPanel>
          <DialogFooter>
            <span className="mr-auto text-xs text-muted-foreground tabular-nums">
              {copy.formatCardCount(selectedRows.length)}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busyAction !== null}
              onClick={() => setScreenshotPreviewOpen(false)}
            >
              {copy.close}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={selectedRows.length === 0 || busyAction !== null}
              onClick={() => triggerInstantExport("copy")}
            >
              {busyAction === "copy" ? (
                <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
              ) : (
                <CopyIcon aria-hidden className="size-3.5" />
              )}
              {busyAction === "copy" ? copy.exporting : copy.copyPng}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="default"
              disabled={selectedRows.length === 0 || busyAction !== null}
              onClick={() => triggerInstantExport("download")}
            >
              {busyAction === "download" ? (
                <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
              ) : (
                <DownloadIcon aria-hidden className="size-3.5" />
              )}
              {busyAction === "download" ? copy.exporting : copy.savePng}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
