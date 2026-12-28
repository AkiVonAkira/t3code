import type { ContextMenuItem, DesktopBridge } from "@t3tools/contracts/ipc";
import { isMacPlatform } from "@t3tools/shared/keybindingMatching";
import { isWebUrl } from "@t3tools/shared/url";
import { getMessages, msg } from "gt-react";

import { isContextMenuOpen, showContextMenuFallback } from "../contextMenuFallback";
import { contextMenuSourceOf } from "../contextMenuSource";
import type { MessageResolver } from "../i18n/messages";
import { focusedClipboard, focusedThreadPopout } from "../threadPopoutStore";

export type EditMenuAction = "copy-link" | "copy-email" | "cut" | "copy" | "paste" | "select-all";

export interface EditMenuTarget {
  readonly editable: boolean;
  readonly writable: boolean;
  readonly hasSelection: boolean;
  /** Password fields, which Chromium never lets the page cut or copy from. */
  readonly secret: boolean;
  readonly link: string | null;
  readonly email: string | null;
}

const TEXT_INPUT_TYPES = new Set(["text", "search", "url", "tel", "email", "password", "number"]);
// The desktop app's own menu keeps these: it can copy image pixels, and guests are other pages.
const NATIVE_MENU_TARGETS = "img, video, canvas, iframe, webview";

export function buildEditMenuItems(
  target: EditMenuTarget,
  resolve: MessageResolver,
  mac: boolean,
): ReadonlyArray<ContextMenuItem<EditMenuAction>> {
  const shortcut = (key: string) => (mac ? `\u2318${key}` : `Ctrl+${key}`);
  const linkItems: ContextMenuItem<EditMenuAction>[] = [
    ...(target.link
      ? [{ id: "copy-link" as const, label: resolve(msg("Copy link")), icon: "link" }]
      : []),
    ...(target.email
      ? [{ id: "copy-email" as const, label: resolve(msg("Copy email address")), icon: "mail" }]
      : []),
  ];
  return [
    ...linkItems,
    {
      id: "cut",
      label: resolve(msg({ context: "Edit menu item" })`Cut`),
      icon: "scissors",
      detail: shortcut("X"),
      disabled: !(target.writable && target.hasSelection && !target.secret),
      separatorBefore: linkItems.length > 0,
    },
    {
      id: "copy",
      label: resolve(msg({ context: "Edit menu item" })`Copy`),
      icon: "copy",
      detail: shortcut("C"),
      disabled: !(target.hasSelection && !target.secret),
    },
    {
      id: "paste",
      label: resolve(msg({ context: "Edit menu item" })`Paste`),
      icon: "clipboard-paste",
      detail: shortcut("V"),
      disabled: !target.writable,
    },
    {
      id: "select-all",
      label: resolve(msg({ context: "Edit menu item" })`Select all`),
      icon: "text-select",
      detail: shortcut("A"),
    },
  ];
}

function readLinks(target: Element): Pick<EditMenuTarget, "link" | "email"> {
  const href = target.closest("a[href]")?.getAttribute("href") ?? null;
  if (href === null) return { link: null, email: null };
  const resolved = new URL(href, target.ownerDocument.baseURI);
  if (resolved.protocol === "mailto:") {
    const address = decodeURIComponent(resolved.pathname);
    return { link: null, email: address === "" ? null : address };
  }
  return { link: isWebUrl(resolved.href) ? resolved.href : null, email: null };
}

export function readEditMenuTarget(target: Element): EditMenuTarget {
  const links = readLinks(target);
  const field = target.closest("input, textarea");
  if (field !== null) {
    // Not `instanceof`: a thread pop-out's nodes belong to its own window.
    const input = field as HTMLInputElement | HTMLTextAreaElement;
    const type = field.tagName === "TEXTAREA" ? "textarea" : (input as HTMLInputElement).type;
    if (type === "textarea" || TEXT_INPUT_TYPES.has(type)) {
      // Email and number fields report no selection range.
      const start = input.selectionStart;
      return {
        ...links,
        editable: true,
        writable: !input.readOnly && !input.disabled,
        hasSelection: start !== null && start !== input.selectionEnd,
        secret: type === "password",
      };
    }
  }
  const editable = (target as HTMLElement).isContentEditable === true;
  const selection = target.ownerDocument.getSelection();
  return {
    ...links,
    editable,
    writable: editable,
    hasSelection: selection !== null && !selection.isCollapsed && selection.toString() !== "",
    secret: false,
  };
}

/** Paste goes through the desktop app, which runs a real paste, so images and rich text paste too. */
export function installDesktopEditMenu(
  doc: Document,
  bridge: Pick<DesktopBridge, "pasteAsText"> | undefined,
): () => void {
  const onContextMenu = (event: MouseEvent) => {
    if (event.defaultPrevented) return;
    const target = event.target as Element | null;
    if (target === null || typeof target.closest !== "function") return;
    if (isContextMenuOpen()) {
      event.preventDefault();
      return;
    }
    if (target.closest(NATIVE_MENU_TARGETS) !== null) return;
    event.preventDefault();
    const state = readEditMenuTarget(target);
    const selection = doc.getSelection();
    const savedRange =
      !state.editable && selection !== null && selection.rangeCount > 0
        ? selection.getRangeAt(0).cloneRange()
        : null;
    const position = { x: event.clientX, y: event.clientY };
    const source = contextMenuSourceOf(event);
    void (async () => {
      const m = await getMessages();
      const items = buildEditMenuItems(state, m, isMacPlatform(navigator.platform));
      const action = await showContextMenuFallback(items, position, source, m);
      if (action === null) return;
      if (savedRange !== null && doc.getSelection()?.isCollapsed) {
        doc.getSelection()?.addRange(savedRange);
      }
      runEditMenuAction(action, doc, state, bridge);
    })();
  };
  doc.addEventListener("contextmenu", onContextMenu);
  return () => doc.removeEventListener("contextmenu", onContextMenu);
}

function runEditMenuAction(
  action: EditMenuAction,
  doc: Document,
  state: EditMenuTarget,
  bridge: Pick<DesktopBridge, "pasteAsText"> | undefined,
): void {
  switch (action) {
    case "copy-link":
      if (state.link) void focusedClipboard().writeText(state.link);
      return;
    case "copy-email":
      if (state.email) void focusedClipboard().writeText(state.email);
      return;
    case "cut":
    case "copy":
      doc.execCommand(action);
      return;
    case "select-all":
      doc.execCommand("selectAll");
      return;
    case "paste":
      if (typeof bridge?.pasteAsText === "function") {
        void bridge.pasteAsText(focusedThreadPopout()?.name);
        return;
      }
      void focusedClipboard()
        .readText()
        .then((text) => doc.execCommand("insertText", false, text));
      return;
  }
}
