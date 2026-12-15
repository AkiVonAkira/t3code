import {
  getStandardThemeColors,
  getThemeColorsForMode,
  getThemeColorVariable,
  getThemeDefinition,
  type ThemeAppearance,
  type ThemeColorRole,
  type ThemeColors,
} from "~/themePalette";
import { resolveScreenshotCanvasScale, type ScreenshotThemeMode } from "./screenshotExportStore";

const XML_INVALID_CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

/** Only the snapshot document needs these: they keep its outer body from constraining the card. */
const SCREENSHOT_DOCUMENT_CSS = `
html, body {
  width: auto !important;
  height: auto !important;
  min-height: 0 !important;
  overflow: visible !important;
  margin: 0 !important;
  padding: 0 !important;
  background: transparent !important;
}
*, *::before, *::after {
  animation: none !important;
  transition: none !important;
}
`;

/**
 * Export-only layout rules. They reflow code and tables, so the snapshot must be laid out with
 * them *before* its size is measured — applying them only inside the serialized document would
 * size the canvas for the pre-export layout and cut off whatever grew.
 */
const SCREENSHOT_CARD_CSS = `
[data-screenshot-hide="true"] {
  display: none !important;
}
[data-screenshot-export-card="true"] .chat-markdown-codeblock button,
[data-screenshot-export-card="true"] .chat-markdown-codeblock-header button {
  display: none !important;
}
[data-screenshot-export-card="true"] pre,
[data-screenshot-export-card="true"] pre code {
  white-space: pre-wrap !important;
  overflow-wrap: anywhere !important;
  word-break: break-word !important;
}
[data-screenshot-export-card="true"] .chat-markdown-table-container,
[data-screenshot-export-card="true"] pre {
  overflow: visible !important;
  scrollbar-width: none !important;
}
/* A table that scrolls in chat would be cut at the card edge in a still image, so let it
   reflow to the export width instead of keeping its scroll viewport. */
[data-screenshot-export-card="true"] .chat-markdown-table-container > div,
[data-screenshot-export-card="true"] .chat-markdown-table-container [data-slot="scroll-area-viewport"] {
  overflow: visible !important;
  height: auto !important;
  max-height: none !important;
  mask: none !important;
}
[data-screenshot-export-card="true"] .chat-markdown-table-container table {
  width: 100% !important;
}
[data-screenshot-export-card="true"] .chat-markdown-table-container :is(th, td) {
  max-width: none !important;
  white-space: normal !important;
  overflow-wrap: anywhere !important;
  word-break: normal !important;
}
[data-screenshot-export-card="true"] .chat-markdown-table-container [data-slot="scroll-area-scrollbar"],
[data-screenshot-export-card="true"] .chat-markdown-table-container [data-slot="scroll-area-corner"] {
  display: none !important;
}
`;

export interface ResolvedScreenshotTheme {
  readonly appearance: ThemeAppearance;
  readonly themeId: string | null;
  readonly themeSelected: boolean;
  readonly cssVariables: Readonly<Record<string, string>>;
  readonly backdropColor: string;
}

const SNAPSHOT_COLOR_VARIABLES = [
  "--background",
  "--foreground",
  "--card",
  "--card-foreground",
  "--popover",
  "--popover-foreground",
  "--primary",
  "--primary-foreground",
  "--secondary",
  "--secondary-foreground",
  "--muted",
  "--muted-foreground",
  "--placeholder",
  "--secondary-label",
  "--icon-muted",
  "--accent",
  "--accent-foreground",
  "--message-surface",
  "--message-foreground",
  "--message-action",
  "--message-action-foreground",
  "--border",
  "--input",
  "--ring",
  "--sidebar",
  "--sidebar-foreground",
  "--sidebar-muted-foreground",
  "--sidebar-border",
  "--code-background",
  "--code-foreground",
  "--contrast-foreground",
  "--contrast-card-foreground",
  "--contrast-popover-foreground",
  "--contrast-secondary-foreground",
  "--contrast-muted-foreground",
  "--contrast-placeholder",
  "--contrast-secondary-label",
  "--contrast-icon-muted",
  "--contrast-accent",
  "--contrast-accent-foreground",
  "--contrast-message-foreground",
  "--contrast-border",
  "--contrast-input",
  "--contrast-ring",
  "--contrast-sidebar-foreground",
  "--contrast-sidebar-muted-foreground",
  "--contrast-sidebar-border",
  "--appearance-contrast-base",
  "--appearance-contrast-boost",
  "--appearance-contrast-border-boost",
  "--appearance-contrast-target",
] as const;

function buildSemanticVariablesFromColors(
  colors: ThemeColors,
  appearance: ThemeAppearance,
): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const [role, value] of Object.entries(colors) as Array<[ThemeColorRole, string]>) {
    vars[getThemeColorVariable(role)] = value;
  }
  vars["--background"] = colors.canvas;
  vars["--foreground"] = colors.text;
  vars["--card"] = colors.surface;
  vars["--card-foreground"] = colors.text;
  vars["--popover"] = colors.surfaceOverlay;
  vars["--popover-foreground"] = colors.text;
  vars["--primary"] = colors.messageAction;
  vars["--primary-foreground"] = colors.messageActionForeground;
  vars["--secondary"] = colors.secondary;
  vars["--secondary-foreground"] = colors.secondaryForeground;
  vars["--muted"] = colors.muted;
  vars["--muted-foreground"] = colors.mutedForeground;
  vars["--placeholder"] = colors.placeholder;
  vars["--secondary-label"] = colors.secondaryLabel;
  vars["--icon-muted"] = colors.iconMuted;
  vars["--accent"] = colors.accentSurface;
  vars["--accent-foreground"] = colors.accentSurfaceForeground;
  vars["--message-surface"] = colors.messageSurface;
  vars["--message-foreground"] = colors.messageForeground;
  vars["--message-action"] = colors.messageAction;
  vars["--message-action-foreground"] = colors.messageActionForeground;
  vars["--border"] = colors.border;
  vars["--input"] = colors.input;
  vars["--ring"] = colors.focus;
  vars["--sidebar"] = colors.sidebar;
  vars["--sidebar-foreground"] = colors.sidebarForeground;
  vars["--sidebar-muted-foreground"] = colors.sidebarMutedForeground;
  vars["--sidebar-border"] = colors.sidebarBorder;
  vars["--code-background"] = colors.codeBackground;
  vars["--code-foreground"] = colors.codeForeground;

  // Override computed :root contrast variables so themeMode overrides and SVG :root match 1:1.
  vars["--contrast-foreground"] = colors.text;
  vars["--contrast-card-foreground"] = colors.text;
  vars["--contrast-popover-foreground"] = colors.text;
  vars["--contrast-secondary-foreground"] = colors.secondaryForeground;
  vars["--contrast-muted-foreground"] = colors.mutedForeground;
  vars["--contrast-placeholder"] = colors.placeholder;
  vars["--contrast-secondary-label"] = colors.secondaryLabel;
  vars["--contrast-icon-muted"] = colors.iconMuted;
  vars["--contrast-accent"] = colors.accentSurface;
  vars["--contrast-accent-foreground"] = colors.accentSurfaceForeground;
  vars["--contrast-message-foreground"] = colors.messageForeground;
  vars["--contrast-border"] = colors.border;
  vars["--contrast-input"] = colors.input;
  vars["--contrast-ring"] = colors.focus;
  vars["--contrast-sidebar-foreground"] = colors.sidebarForeground;
  vars["--contrast-sidebar-muted-foreground"] = colors.sidebarMutedForeground;
  vars["--contrast-sidebar-row-hover"] = colors.sidebarRowHover;
  vars["--contrast-sidebar-row-active"] = colors.sidebarRowActive;
  vars["--contrast-sidebar-row-selected"] = colors.sidebarRowSelected;
  vars["--contrast-sidebar-border"] = colors.sidebarBorder;
  vars["--appearance-contrast-base"] = "100%";
  vars["--appearance-contrast-boost"] = "0%";
  vars["--appearance-contrast-border-boost"] = "0%";
  vars["--appearance-contrast-target"] = appearance === "dark" ? "white" : "black";
  return vars;
}

export function resolveScreenshotTheme(
  mode: ScreenshotThemeMode,
  currentAppearance: ThemeAppearance,
): ResolvedScreenshotTheme {
  if (typeof document === "undefined") {
    const appearance = mode === "current" ? currentAppearance : mode;
    const fallbackColors = getStandardThemeColors(appearance);
    return {
      appearance,
      themeId: null,
      themeSelected: false,
      cssVariables: buildSemanticVariablesFromColors(fallbackColors, appearance),
      backdropColor: fallbackColors.sidebar,
    };
  }
  const root = document.documentElement;
  const activeThemeId = root.dataset.themeId?.trim() || null;
  const activeThemeSelected = root.dataset.themeSelected === "true";

  if (mode === "current") {
    const computed = window.getComputedStyle(root);
    const backdropColor =
      computed.getPropertyValue("--sidebar").trim() ||
      computed.getPropertyValue("--background").trim() ||
      (currentAppearance === "dark" ? "#111111" : "#f7f7f7");
    const vars: Record<string, string> = {};
    for (let index = 0; index < root.style.length; index += 1) {
      const name = root.style.item(index);
      if (name.startsWith("--")) {
        vars[name] = root.style.getPropertyValue(name).trim();
      }
    }
    for (const name of SNAPSHOT_COLOR_VARIABLES) {
      const value = computed.getPropertyValue(name).trim();
      if (value) vars[name] = value;
    }
    return {
      appearance: currentAppearance,
      themeId: activeThemeId,
      themeSelected: activeThemeSelected,
      cssVariables: vars,
      backdropColor,
    };
  }

  const palette = activeThemeId ? getThemeDefinition(activeThemeId) : null;
  const colors =
    (palette ? getThemeColorsForMode(palette, mode) : null) ?? getStandardThemeColors(mode);
  return {
    appearance: mode,
    themeId: palette ? palette.id : null,
    themeSelected: palette !== null,
    cssVariables: buildSemanticVariablesFromColors(colors, mode),
    backdropColor: colors.sidebar,
  };
}

const FONT_FACE_URL_PATTERN = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
const FONT_FAMILY_QUOTES = /^['"]|['"]$/g;
const MAX_EMBEDDED_FONT_BYTES = 6 * 1024 * 1024;
const MAX_FONT_SCAN_ELEMENTS = 6000;

function normalizeFontFamily(value: string): string {
  return value.trim().replace(FONT_FAMILY_QUOTES, "").trim().toLowerCase();
}

/**
 * Fonts referenced by external URLs are dropped by an SVG-as-image render (no network access),
 * which silently falls back to a different typeface and changes glyph shapes and line wrapping.
 * Collect the families actually used by the exported subtree so only those fonts get embedded.
 */
function collectUsedFontFamilies(root: HTMLElement): ReadonlySet<string> {
  const families = new Set<string>();
  const win = root.ownerDocument.defaultView;
  if (win === null || !root.isConnected) return families;
  const elements = [
    root,
    ...Array.from(root.querySelectorAll("*")).slice(0, MAX_FONT_SCAN_ELEMENTS),
  ];
  for (const element of elements) {
    const fontFamily = win.getComputedStyle(element).fontFamily;
    if (!fontFamily) continue;
    for (const family of fontFamily.split(",")) {
      const normalized = normalizeFontFamily(family);
      if (normalized) families.add(normalized);
    }
  }
  return families;
}

function rebuildFontFaceRule(rule: CSSFontFaceRule, src: string): string {
  const declarations: string[] = [];
  for (let index = 0; index < rule.style.length; index += 1) {
    const property = rule.style.item(index);
    if (property === "src") continue;
    const value = rule.style.getPropertyValue(property);
    if (value) declarations.push(`${property}: ${value}`);
  }
  declarations.push(`src: ${src}`);
  return `@font-face { ${declarations.join("; ")} }`;
}

async function inlineFontFaceRule(
  rule: CSSFontFaceRule,
  families: ReadonlySet<string>,
  cache: Map<string, string | null>,
  budget: { bytes: number },
): Promise<string | null> {
  const family = normalizeFontFamily(rule.style.getPropertyValue("font-family"));
  if (family && families.size > 0 && !families.has(family)) return null;

  const src = rule.style.getPropertyValue("src");
  if (!src) return null;
  // Already self-contained (data: URL or local() only) — keep it untouched.
  if (!/url\(/i.test(src) || /url\(\s*['"]?data:/i.test(src)) return rule.cssText;

  const sources: string[] = [];
  for (const segment of src.split(",")) {
    const match = FONT_FACE_URL_PATTERN.exec(segment);
    FONT_FACE_URL_PATTERN.lastIndex = 0;
    if (!match) {
      if (/local\(/i.test(segment)) sources.push(segment.trim());
      continue;
    }
    const sourceUrl = (match[2] ?? "").trim();
    if (!sourceUrl) continue;
    let dataUrl = cache.get(sourceUrl);
    if (dataUrl === undefined) {
      dataUrl = null;
      try {
        const response = await fetch(sourceUrl);
        if (response.ok) {
          const blob = await response.blob();
          if (blob.size > 0 && budget.bytes + blob.size <= MAX_EMBEDDED_FONT_BYTES) {
            budget.bytes += blob.size;
            dataUrl = await blobToDataUrl(blob);
          }
        }
      } catch {
        // Leave the source out; the family falls back like before.
      }
      cache.set(sourceUrl, dataUrl);
    }
    if (!dataUrl) continue;
    sources.push(segment.replace(FONT_FACE_URL_PATTERN, `url("${dataUrl}")`).trim());
  }
  if (sources.length === 0) return null;
  return rebuildFontFaceRule(rule, sources.join(", "));
}

async function collectDocumentCss(root: HTMLElement): Promise<string> {
  const doc = root.ownerDocument;
  const families = collectUsedFontFamilies(root);
  const fontCache = new Map<string, string | null>();
  const fontBudget = { bytes: 0 };
  const chunks: string[] = [];
  // The active theme's CSS is an adopted sheet (see themeCss.ts), already stripped of fetches.
  const sheets = [...Array.from(doc.styleSheets), ...(doc.adoptedStyleSheets ?? [])];
  for (const sheet of sheets) {
    try {
      const rules = sheet.cssRules;
      let text = "";
      for (let index = 0; index < rules.length; index += 1) {
        const rule = rules.item(index);
        if (!rule) continue;
        if (typeof CSSFontFaceRule !== "undefined" && rule instanceof CSSFontFaceRule) {
          const inlined = await inlineFontFaceRule(rule, families, fontCache, fontBudget);
          if (inlined) text += `${inlined}\n`;
          continue;
        }
        text += `${rule.cssText}\n`;
      }
      if (text) chunks.push(text);
    } catch {
      if (sheet.href) {
        try {
          const response = await fetch(sheet.href);
          if (response.ok) {
            const text = await response.text();
            chunks.push(
              text.replace(/@font-face\s*\{[^}]*\}/gi, (block) =>
                /url\(\s*['"]?data:/i.test(block) ? block : "",
              ),
            );
          }
        } catch {
          // Ignore inaccessible cross-origin stylesheets.
        }
      }
    }
  }
  return chunks.join("\n");
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Could not read blob as data URL."));
    };
    reader.onerror = () => reject(reader.error ?? new Error("FileReader failed."));
    reader.readAsDataURL(blob);
  });
}

async function imageElementToDataUrl(img: HTMLImageElement): Promise<string | null> {
  const src = img.currentSrc || img.getAttribute("src") || "";
  if (!src) return null;
  if (src.startsWith("data:")) return src;
  if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
    try {
      const canvas = img.ownerDocument.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(img, 0, 0);
        return canvas.toDataURL("image/png");
      }
    } catch {
      // Canvas tainted by cross-origin image; fall back to fetch below.
    }
  }
  try {
    const response = await fetch(src);
    if (!response.ok) return null;
    return await blobToDataUrl(await response.blob());
  } catch {
    return null;
  }
}

async function waitForImages(root: HTMLElement, timeoutMs = 4500): Promise<void> {
  const images = Array.from(root.querySelectorAll("img"));
  if (images.length === 0) return;
  const win = root.ownerDocument.defaultView;
  await Promise.all(
    images.map(
      (img) =>
        new Promise<void>((resolve) => {
          if (img.complete) {
            resolve();
            return;
          }
          const timer = win?.setTimeout(() => {
            cleanup();
            resolve();
          }, timeoutMs);
          const done = () => {
            cleanup();
            resolve();
          };
          const cleanup = () => {
            if (timer !== undefined) win?.clearTimeout(timer);
            img.removeEventListener("load", done);
            img.removeEventListener("error", done);
          };
          img.addEventListener("load", done, { once: true });
          img.addEventListener("error", done, { once: true });
        }),
    ),
  );
}

function nextAnimationFrame(win: Window = window): Promise<void> {
  return new Promise((resolve) => {
    win.requestAnimationFrame(() => resolve());
  });
}

async function waitForPendingPlaceholders(root: HTMLElement, timeoutMs = 10000): Promise<void> {
  const win = root.ownerDocument.defaultView ?? window;
  const deadline = win.performance.now() + timeoutMs;
  while (win.performance.now() < deadline) {
    if (!root.querySelector("[data-screenshot-pending='true']")) return;
    await nextAnimationFrame(win);
  }
}

function loadSvgImage(svgMarkup: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = "sync";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Failed to rasterize SVG screenshot image."));
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
  });
}

/**
 * An SVG image has nothing behind it to blur, so a glass surface would show the PNG backdrop
 * through its tint. Lay the tint over the theme's solid surface instead.
 */
function flattenBackdropBlur(live: HTMLElement, clone: HTMLElement): void {
  const view = live.ownerDocument.defaultView ?? window;
  const liveElements = [live, ...Array.from(live.querySelectorAll<HTMLElement>("*"))];
  const cloneElements = [clone, ...Array.from(clone.querySelectorAll<HTMLElement>("*"))];
  liveElements.forEach((liveElement, index) => {
    const cloneElement = cloneElements[index];
    if (!cloneElement) return;
    const computed = view.getComputedStyle(liveElement);
    if (computed.backdropFilter === "none" || computed.backdropFilter === "") return;
    const tint = computed.backgroundColor;
    cloneElement.style.setProperty("backdrop-filter", "none", "important");
    cloneElement.style.setProperty("background-color", "var(--card)", "important");
    if (computed.backgroundImage === "none") {
      cloneElement.style.setProperty(
        "background-image",
        `linear-gradient(${tint}, ${tint})`,
        "important",
      );
    }
  });
}

export interface CapturedScreenshotResult {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly scale: number;
}

export async function captureElementToPngBlob(
  element: HTMLElement,
  options?: {
    readonly resolvedTheme?: ResolvedScreenshotTheme;
    readonly preferredScale?: number;
  },
): Promise<CapturedScreenshotResult> {
  const ownerDoc = element.ownerDocument;
  const ownerWin = ownerDoc.defaultView ?? window;
  if (ownerDoc.fonts?.ready) {
    try {
      await ownerDoc.fonts.ready;
    } catch {
      // Ignore font readiness errors.
    }
  }
  await waitForPendingPlaceholders(element);
  await waitForImages(element);
  await nextAnimationFrame(ownerWin);
  await nextAnimationFrame(ownerWin);

  const rect = element.getBoundingClientRect();
  const width = Math.max(1, Math.ceil(rect.width));

  const clone = element.cloneNode(true) as HTMLElement;
  flattenBackdropBlur(element, clone);
  for (const hidden of clone.querySelectorAll("[data-screenshot-hide='true']")) {
    hidden.remove();
  }

  // Measure the copy while it is laid out with the export-only CSS, so a table or code block that
  // reflows wider/taller than the live card cannot outgrow the canvas. A whole page (an
  // `html_render` document) already is its own layout root, so it is measured as-is.
  let height = 1;
  if (element === ownerDoc.documentElement) {
    height = Math.max(1, Math.ceil(Math.max(rect.height, element.scrollHeight)));
  } else {
    const measureHost = ownerDoc.createElement("div");
    measureHost.setAttribute("aria-hidden", "true");
    measureHost.style.cssText = `position:fixed;left:-100000px;top:0;width:${width}px;pointer-events:none;z-index:-1;`;
    const measureStyle = ownerDoc.createElement("style");
    measureStyle.textContent = SCREENSHOT_CARD_CSS;
    measureHost.appendChild(clone);
    ownerDoc.head.appendChild(measureStyle);
    ownerDoc.body.appendChild(measureHost);
    try {
      const cloneRect = clone.getBoundingClientRect();
      height = Math.max(1, Math.ceil(Math.max(cloneRect.height, clone.scrollHeight)));
    } finally {
      clone.remove();
      measureHost.remove();
      measureStyle.remove();
    }
  }

  const preferredScale = options?.preferredScale ?? Math.max(ownerWin.devicePixelRatio || 2, 2);
  const scale = resolveScreenshotCanvasScale(width, height, preferredScale);

  // Inline every <img> as a data URI so the SVG foreignObject never drops or taints images.
  const liveImages = Array.from(element.querySelectorAll("img"));
  const cloneImages = Array.from(clone.querySelectorAll("img"));
  await Promise.all(
    liveImages.map(async (liveImg, index) => {
      const cloneImg = cloneImages[index];
      if (!cloneImg) return;
      const dataUrl = await imageElementToDataUrl(liveImg);
      cloneImg.removeAttribute("srcset");
      cloneImg.removeAttribute("loading");
      if (dataUrl) {
        cloneImg.setAttribute("src", dataUrl);
      } else {
        cloneImg.remove();
      }
    }),
  );

  // Convert any embedded <canvas> elements to static data-URI <img> snapshots.
  const liveCanvases = Array.from(element.querySelectorAll("canvas"));
  const cloneCanvases = Array.from(clone.querySelectorAll("canvas"));
  liveCanvases.forEach((liveCanvas, index) => {
    const cloneCanvas = cloneCanvases[index];
    if (!cloneCanvas) return;
    try {
      const replacement = cloneCanvas.ownerDocument.createElement("img");
      replacement.src = liveCanvas.toDataURL("image/png");
      replacement.className = cloneCanvas.className;
      replacement.style.cssText = cloneCanvas.style.cssText;
      cloneCanvas.replaceWith(replacement);
    } catch {
      // Keep canvas fallback if tainted.
    }
  });

  const documentCss = await collectDocumentCss(element);
  const theme = options?.resolvedTheme;

  const ownerRoot = ownerDoc.documentElement;
  const rootClassName = theme ? (theme.appearance === "dark" ? "dark" : "") : ownerRoot.className;
  const rootThemeId = theme ? theme.themeId : (ownerRoot.dataset.themeId ?? null);
  const rootThemeSelected = theme
    ? theme.themeSelected
    : ownerRoot.dataset.themeSelected === "true";
  const rootVarStyle = theme
    ? Object.entries(theme.cssVariables)
        .map(([key, value]) => `${key}:${value}`)
        .join(";")
    : ownerRoot.style.cssText;

  const xhtmlRoot = document.createElementNS("http://www.w3.org/1999/xhtml", "html");
  if (rootClassName) xhtmlRoot.setAttribute("class", rootClassName);
  if (rootThemeId) xhtmlRoot.setAttribute("data-theme-id", rootThemeId);
  if (rootThemeSelected) xhtmlRoot.setAttribute("data-theme-selected", "true");
  if (rootVarStyle) xhtmlRoot.setAttribute("style", rootVarStyle);

  const head = document.createElementNS("http://www.w3.org/1999/xhtml", "head");
  const styleEl = document.createElementNS("http://www.w3.org/1999/xhtml", "style");
  styleEl.textContent = `${documentCss}\n${SCREENSHOT_DOCUMENT_CSS}\n${SCREENSHOT_CARD_CSS}`;
  head.appendChild(styleEl);

  const body = document.createElementNS("http://www.w3.org/1999/xhtml", "body");
  body.setAttribute("style", `margin:0;padding:0;width:${width}px;background:transparent;`);
  body.appendChild(clone);

  xhtmlRoot.appendChild(head);
  xhtmlRoot.appendChild(body);

  // Mirror root theme attributes & CSS variables onto <svg> itself, because inside an SVG
  // document :root matches <svg> rather than the nested XHTML <html>.
  const svgEl = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svgEl.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  svgEl.setAttribute("width", String(width));
  svgEl.setAttribute("height", String(height));
  svgEl.setAttribute("viewBox", `0 0 ${width} ${height}`);
  if (rootClassName) svgEl.setAttribute("class", rootClassName);
  if (rootThemeId) svgEl.setAttribute("data-theme-id", rootThemeId);
  if (rootThemeSelected) svgEl.setAttribute("data-theme-selected", "true");
  if (rootVarStyle) svgEl.setAttribute("style", rootVarStyle);

  const foreignObject = document.createElementNS("http://www.w3.org/2000/svg", "foreignObject");
  foreignObject.setAttribute("x", "0");
  foreignObject.setAttribute("y", "0");
  foreignObject.setAttribute("width", "100%");
  foreignObject.setAttribute("height", "100%");
  foreignObject.appendChild(xhtmlRoot);
  svgEl.appendChild(foreignObject);

  const svgMarkup = new XMLSerializer()
    .serializeToString(svgEl)
    .replace(XML_INVALID_CONTROL_CHARS, "");

  const svgImage = await loadSvgImage(svgMarkup);
  const pixelWidth = Math.max(1, Math.round(width * scale));
  const pixelHeight = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Could not initialize 2D canvas context.");
  }
  ctx.scale(scale, scale);
  if (theme?.backdropColor) {
    ctx.fillStyle = theme.backdropColor;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.drawImage(svgImage, 0, 0, width, height);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result) resolve(result);
      else reject(new Error("Canvas failed to encode PNG blob."));
    }, "image/png");
  });

  return {
    blob,
    width,
    height,
    pixelWidth,
    pixelHeight,
    scale,
  };
}

export async function copyPngBlobToClipboard(blob: Blob): Promise<void> {
  if (
    typeof navigator === "undefined" ||
    !navigator.clipboard?.write ||
    typeof ClipboardItem === "undefined"
  ) {
    throw new Error("CLIPBOARD_IMAGE_UNSUPPORTED");
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

export function downloadPngBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
