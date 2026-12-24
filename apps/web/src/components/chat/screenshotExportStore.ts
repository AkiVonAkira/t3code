import { isThreadMoveMessage } from "@t3tools/contracts/orchestratorMcp";
import { create } from "zustand";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

export type ScreenshotThemeMode = "current" | "light" | "dark";
export type ScreenshotWidthPreset = "compact" | "standard" | "wide";

export const SCREENSHOT_WIDTH_BY_PRESET: Record<ScreenshotWidthPreset, number> = {
  compact: 600,
  standard: 720,
  wide: 860,
};

export interface ScreenshotExportOptions {
  readonly includeHeader: boolean;
  readonly includeTimestamps: boolean;
  readonly includeFooter: boolean;
  readonly themeMode: ScreenshotThemeMode;
  readonly widthPreset: ScreenshotWidthPreset;
}

export const DEFAULT_SCREENSHOT_EXPORT_OPTIONS: ScreenshotExportOptions = {
  includeHeader: true,
  includeTimestamps: true,
  includeFooter: true,
  themeMode: "current",
  widthPreset: "standard",
};

export interface ScreenshotExportState {
  readonly threadKey: string | null;
  readonly selectedRowIds: ReadonlyArray<string>;
  readonly lastClickedRowId: string | null;
  readonly previewOpen: boolean;
  readonly options: ScreenshotExportOptions;
}

const CLOSED_SCREENSHOT_EXPORT: ScreenshotExportState = {
  threadKey: null,
  selectedRowIds: [],
  lastClickedRowId: null,
  previewOpen: false,
  options: DEFAULT_SCREENSHOT_EXPORT_OPTIONS,
};

export const useScreenshotExportStore = create<ScreenshotExportState>(
  () => CLOSED_SCREENSHOT_EXPORT,
);

export function isSelectableScreenshotRow(row: MessagesTimelineRow): boolean {
  if (row.kind === "message") {
    if (row.message.role === "assistant") return true;
    if (row.message.role === "user") return !isThreadMoveMessage(row.message);
    return false;
  }
  return row.kind === "sent-message" || row.kind === "proposed-plan" || row.kind === "html-render";
}

export function toggleScreenshotRowSelection(input: {
  readonly selectedIds: ReadonlyArray<string>;
  readonly orderedSelectableIds: ReadonlyArray<string>;
  readonly rowId: string;
  readonly lastClickedRowId: string | null;
  readonly shiftKey: boolean;
}): {
  readonly selectedIds: ReadonlyArray<string>;
  readonly lastClickedRowId: string;
} {
  const { selectedIds, orderedSelectableIds, rowId, lastClickedRowId, shiftKey } = input;
  const next = new Set(selectedIds);
  if (shiftKey && lastClickedRowId !== null) {
    const startIndex = orderedSelectableIds.indexOf(lastClickedRowId);
    const endIndex = orderedSelectableIds.indexOf(rowId);
    if (startIndex !== -1 && endIndex !== -1) {
      const low = Math.min(startIndex, endIndex);
      const high = Math.max(startIndex, endIndex);
      for (let index = low; index <= high; index += 1) {
        const id = orderedSelectableIds[index];
        if (id !== undefined) next.add(id);
      }
      return {
        selectedIds: orderedSelectableIds.filter((id) => next.has(id)),
        lastClickedRowId: rowId,
      };
    }
  }
  if (next.has(rowId)) {
    next.delete(rowId);
  } else {
    next.add(rowId);
  }
  const ordered = orderedSelectableIds.filter((id) => next.has(id));
  for (const id of next) {
    if (!ordered.includes(id)) ordered.push(id);
  }
  return {
    selectedIds: ordered,
    lastClickedRowId: rowId,
  };
}

export function orderSelectedScreenshotRows<T extends { readonly id: string }>(
  rows: ReadonlyArray<T>,
  selectedIds: ReadonlyArray<string>,
): ReadonlyArray<T> {
  if (selectedIds.length === 0) return [];
  const selectedSet = new Set(selectedIds);
  return rows.filter((row) => selectedSet.has(row.id));
}

const MAX_CANVAS_EDGE_PX = 16000;
const MAX_CANVAS_AREA_PX = 96_000_000;
const MIN_CANVAS_SCALE = 0.5;

export function resolveScreenshotCanvasScale(
  width: number,
  height: number,
  preferredScale = 2,
): number {
  const safeWidth = Math.max(1, width);
  const safeHeight = Math.max(1, height);
  const edgeCap = Math.min(MAX_CANVAS_EDGE_PX / safeWidth, MAX_CANVAS_EDGE_PX / safeHeight);
  const areaCap = Math.sqrt(MAX_CANVAS_AREA_PX / (safeWidth * safeHeight));
  const clamped = Math.min(preferredScale, edgeCap, areaCap);
  return Math.max(MIN_CANVAS_SCALE, Math.round(clamped * 100) / 100);
}

export function buildScreenshotFilename(threadTitle: string, date = new Date()): string {
  const sanitized = threadTitle
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001F]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const base = sanitized.length > 0 ? sanitized : "t3-code-chat";
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
  return `${base}-${stamp}.png`;
}

export function openScreenshotExport(threadKey: string, initialRowId?: string): void {
  const current = useScreenshotExportStore.getState();
  const sameThread = current.threadKey === threadKey;
  const nextSelected =
    initialRowId === undefined
      ? sameThread
        ? current.selectedRowIds
        : []
      : sameThread
        ? current.selectedRowIds.includes(initialRowId)
          ? current.selectedRowIds
          : [...current.selectedRowIds, initialRowId]
        : [initialRowId];
  useScreenshotExportStore.setState({
    threadKey,
    selectedRowIds: nextSelected,
    lastClickedRowId: initialRowId ?? (sameThread ? current.lastClickedRowId : null),
    previewOpen: false,
  });
}

export function toggleScreenshotExport(threadKey: string): void {
  const current = useScreenshotExportStore.getState();
  if (current.threadKey === threadKey) {
    closeScreenshotExport();
  } else {
    openScreenshotExport(threadKey);
  }
}

export function closeScreenshotExport(): void {
  const current = useScreenshotExportStore.getState();
  useScreenshotExportStore.setState({
    ...CLOSED_SCREENSHOT_EXPORT,
    options: current.options,
  });
}

export function toggleScreenshotRow(
  rowId: string,
  orderedSelectableIds: ReadonlyArray<string>,
  shiftKey: boolean,
): void {
  const current = useScreenshotExportStore.getState();
  const result = toggleScreenshotRowSelection({
    selectedIds: current.selectedRowIds,
    orderedSelectableIds,
    rowId,
    lastClickedRowId: current.lastClickedRowId,
    shiftKey,
  });
  useScreenshotExportStore.setState({
    selectedRowIds: result.selectedIds,
    lastClickedRowId: result.lastClickedRowId,
  });
}

export function selectAllScreenshotRows(orderedSelectableIds: ReadonlyArray<string>): void {
  useScreenshotExportStore.setState({
    selectedRowIds: [...orderedSelectableIds],
    lastClickedRowId: orderedSelectableIds.at(-1) ?? null,
  });
}

export function clearScreenshotSelection(): void {
  useScreenshotExportStore.setState({
    selectedRowIds: [],
    lastClickedRowId: null,
  });
}

export function setScreenshotPreviewOpen(open: boolean): void {
  useScreenshotExportStore.setState({ previewOpen: open });
}

export function updateScreenshotExportOptions(patch: Partial<ScreenshotExportOptions>): void {
  const current = useScreenshotExportStore.getState();
  useScreenshotExportStore.setState({
    options: {
      ...current.options,
      ...patch,
    },
  });
}

export interface ScreenshotExportCopy {
  readonly entryAction: string;
  readonly exitAction: string;
  readonly paletteAction: string;
  readonly emptyPrompt: string;
  readonly shiftGuide: string;
  readonly formatSelectedCount: (selected: number, total: number) => string;
  readonly formatCardCount: (count: number) => string;
  readonly selectAll: string;
  readonly clearSelection: string;
  readonly openPreview: string;
  readonly copyPng: string;
  readonly savePng: string;
  readonly exporting: string;
  readonly close: string;
  readonly modalName: string;
  readonly modalSub: string;
  readonly widthGroup: string;
  readonly widthCompact: string;
  readonly widthStandard: string;
  readonly widthWide: string;
  readonly themeGroup: string;
  readonly themeCurrent: string;
  readonly themeLight: string;
  readonly themeDark: string;
  readonly optHeader: string;
  readonly optTimestamp: string;
  readonly optFooter: string;
  readonly planBadge: string;
  readonly assistantAuthor: string;
  readonly userAuthor: string;
  readonly copiedOk: string;
  readonly formatCopiedDims: (width: number, height: number) => string;
  readonly savedOk: string;
  readonly failedOp: string;
  readonly clipboardUnsupported: string;
}

export function getScreenshotExportCopy(isZh: boolean): ScreenshotExportCopy {
  if (isZh) {
    return {
      entryAction: "选择气泡导出长截图",
      exitAction: "退出长截图选择",
      paletteAction: "导出长截图（选择对话气泡）",
      emptyPrompt: "点击对话气泡进行选择",
      shiftGuide: "Shift+点击可连选",
      formatSelectedCount: (selected, total) => `已选 ${selected} / ${total} 条气泡`,
      formatCardCount: (count) => `${count} 条对话`,
      selectAll: "全选",
      clearSelection: "清空",
      openPreview: "预览与设置",
      copyPng: "复制长图",
      savePng: "保存 PNG",
      exporting: "生成中...",
      close: "关闭",
      modalName: "长截图预览",
      modalSub: "确认排版与配色后即可复制或保存为高清 PNG",
      widthGroup: "宽度",
      widthCompact: "紧凑",
      widthStandard: "标准",
      widthWide: "宽屏",
      themeGroup: "外观",
      themeCurrent: "跟随当前",
      themeLight: "浅色",
      themeDark: "深色",
      optHeader: "标题栏",
      optTimestamp: "时间戳",
      optFooter: "底部标识",
      planBadge: "方案",
      assistantAuthor: "T3 Code",
      userAuthor: "我",
      copiedOk: "长截图已复制到剪贴板",
      formatCopiedDims: (width, height) => `PNG · ${width} × ${height}`,
      savedOk: "长截图已保存",
      failedOp: "导出长截图失败",
      clipboardUnsupported: "当前环境不支持直接复制图片，请使用「保存 PNG」",
    };
  }
  return {
    entryAction: "Select messages to export screenshot",
    exitAction: "Exit screenshot selection",
    paletteAction: "Export long screenshot (select messages)",
    emptyPrompt: "Click bubbles to select",
    shiftGuide: "Shift+click to select range",
    formatSelectedCount: (selected, total) => `${selected} of ${total} selected`,
    formatCardCount: (count) => (count === 1 ? "1 message" : `${count} messages`),
    selectAll: "Select all",
    clearSelection: "Clear",
    openPreview: "Preview",
    copyPng: "Copy PNG",
    savePng: "Save PNG",
    exporting: "Rendering...",
    close: "Close",
    modalName: "Screenshot preview",
    modalSub: "Adjust layout or theme before copying or saving a high-DPI PNG",
    widthGroup: "Width",
    widthCompact: "Compact",
    widthStandard: "Standard",
    widthWide: "Wide",
    themeGroup: "Theme",
    themeCurrent: "Current",
    themeLight: "Light",
    themeDark: "Dark",
    optHeader: "Header",
    optTimestamp: "Timestamps",
    optFooter: "Footer",
    planBadge: "Plan",
    assistantAuthor: "T3 Code",
    userAuthor: "You",
    copiedOk: "Long screenshot copied to clipboard",
    formatCopiedDims: (width, height) => `PNG · ${width} × ${height}`,
    savedOk: "Long screenshot saved",
    failedOp: "Failed to export screenshot",
    clipboardUnsupported: "Image clipboard is unavailable here. Use Save PNG instead.",
  };
}
