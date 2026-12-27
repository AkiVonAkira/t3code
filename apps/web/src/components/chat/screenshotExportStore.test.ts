import { MessageId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import {
  buildScreenshotFilename,
  closeScreenshotExport,
  openScreenshotExport,
  setScreenshotPreviewOpen,
  useScreenshotExportStore,
  isSelectableScreenshotRow,
  orderSelectedScreenshotRows,
  resolveScreenshotCanvasScale,
  toggleScreenshotRowSelection,
} from "./screenshotExportStore";

function makeMessageRow(
  id: string,
  role: "user" | "assistant",
  text = "hello",
): MessagesTimelineRow {
  return {
    kind: "message",
    id,
    createdAt: "2026-12-11T08:00:00.000Z",
    message: {
      id: MessageId.make(id),
      role,
      text,
      createdAt: "2026-12-11T08:00:00.000Z",
      updatedAt: "2026-12-11T08:00:00.000Z",
      streaming: false,
    },
    groupedWithPrevious: false,
    groupedWithNext: false,
    showAssistantMeta: role === "assistant",
    showAssistantCopyButton: role === "assistant",
    assistantCopyStreaming: false,
    suppressEmptyResponse: false,
    revertTurnCount: null,
  } as unknown as MessagesTimelineRow;
}

describe("screenshotExportStore logic", () => {
  it("starts a separate selection when exporting another thread", () => {
    try {
      openScreenshotExport("first", "a");
      openScreenshotExport("first", "b");
      expect(useScreenshotExportStore.getState().selectedRowIds).toEqual(["a", "b"]);
      setScreenshotPreviewOpen(true);
      openScreenshotExport("second");
      expect(useScreenshotExportStore.getState()).toMatchObject({
        selectedRowIds: [],
        lastClickedRowId: null,
        previewOpen: false,
      });
    } finally {
      closeScreenshotExport();
    }
  });

  it("classifies selectable conversation bubbles and skips work rows", () => {
    expect(isSelectableScreenshotRow(makeMessageRow("u1", "user"))).toBe(true);
    expect(isSelectableScreenshotRow(makeMessageRow("a1", "assistant"))).toBe(true);
    expect(
      isSelectableScreenshotRow({
        kind: "sent-message",
        id: "sm1",
        text: "Done",
        createdAt: "2026-12-11T08:00:00.000Z",
      } as unknown as MessagesTimelineRow),
    ).toBe(true);
    expect(
      isSelectableScreenshotRow({
        kind: "proposed-plan",
        id: "p1",
        proposedPlan: { planMarkdown: "# Plan" },
      } as unknown as MessagesTimelineRow),
    ).toBe(true);
    expect(
      isSelectableScreenshotRow({
        kind: "html-render",
        id: "h1",
        htmlRender: { attachmentId: "a1", title: "Chart", height: 320 },
      } as unknown as MessagesTimelineRow),
    ).toBe(true);
    expect(
      isSelectableScreenshotRow({
        kind: "work",
        id: "w1",
      } as unknown as MessagesTimelineRow),
    ).toBe(false);
    expect(
      isSelectableScreenshotRow({
        kind: "turn-fold",
        id: "tf1",
      } as unknown as MessagesTimelineRow),
    ).toBe(false);
  });

  it("toggles single bubbles and supports Shift+click contiguous range selection", () => {
    const order = ["m1", "m2", "m3", "m4", "m5"];

    const first = toggleScreenshotRowSelection({
      selectedIds: [],
      orderedSelectableIds: order,
      rowId: "m2",
      lastClickedRowId: null,
      shiftKey: false,
    });
    expect(first).toEqual({ selectedIds: ["m2"], lastClickedRowId: "m2" });

    // Shift+click selects contiguous range m2..m5 even when earlier items weren't selected.
    const range = toggleScreenshotRowSelection({
      selectedIds: first.selectedIds,
      orderedSelectableIds: order,
      rowId: "m5",
      lastClickedRowId: first.lastClickedRowId,
      shiftKey: true,
    });
    expect(range).toEqual({ selectedIds: ["m2", "m3", "m4", "m5"], lastClickedRowId: "m5" });

    // Plain click on a selected bubble deselects only that bubble while keeping chronological order.
    const deselected = toggleScreenshotRowSelection({
      selectedIds: range.selectedIds,
      orderedSelectableIds: order,
      rowId: "m3",
      lastClickedRowId: range.lastClickedRowId,
      shiftKey: false,
    });
    expect(deselected).toEqual({ selectedIds: ["m2", "m4", "m5"], lastClickedRowId: "m3" });
  });

  it("orders selected rows chronologically regardless of click order", () => {
    const rows = [{ id: "m1" }, { id: "m2" }, { id: "m3" }, { id: "m4" }];
    expect(orderSelectedScreenshotRows(rows, ["m4", "m1", "m3"]).map((row) => row.id)).toEqual([
      "m1",
      "m3",
      "m4",
    ]);
  });

  it("clamps canvas scale cleanly for very tall screenshots", () => {
    expect(resolveScreenshotCanvasScale(720, 2400, 2)).toBe(2);
    expect(resolveScreenshotCanvasScale(720, 12000, 2)).toBeLessThan(2);
    expect(720 * resolveScreenshotCanvasScale(720, 12000, 2)).toBeLessThanOrEqual(16000);
    expect(12000 * resolveScreenshotCanvasScale(720, 12000, 2)).toBeLessThanOrEqual(16000);
  });

  it("builds sanitized export filenames", () => {
    const stamp = new Date(2026, 11, 11, 16, 5);
    expect(buildScreenshotFilename("设计: 导出/长截图?", stamp)).toBe(
      "设计-导出-长截图-20261211-1605.png",
    );
    expect(buildScreenshotFilename("   ", stamp)).toBe("t3-code-chat-20261211-1605.png");
  });
});
