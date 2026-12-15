import { blobToDataUrl, captureElementToPngBlob } from "./screenshotCapture";

const SNAPSHOT_MARKER = "__t3ScreenshotHtmlSnapshot";
const SNAPSHOT_TIMEOUT_MS = 8000;
const SETTLE_MS = 350;
const STATIC_TIMEOUT_MS = 6000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

export interface HtmlRenderImage {
  readonly dataUrl: string;
  readonly width: number;
  readonly height: number;
}

interface HtmlSnapshotMessage {
  readonly [SNAPSHOT_MARKER]: true;
  readonly html: string;
  readonly height: number;
}

/**
 * Runs after the page's own scripts, so JS-built charts are already in the DOM, then posts the
 * settled markup; the sandbox gives it no other way out.
 */
function buildSnapshotScript(): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- inert script injected into the render sandbox
  return `(function () {
  var MARK = ${JSON.stringify(SNAPSHOT_MARKER)};
  function settle() {
    return new Promise(function (resolve) {
      if (document.readyState === "complete") resolve();
      else window.addEventListener("load", function () { resolve(); }, { once: true });
    });
  }
  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }
  function snapshotMarkup() {
    var clone = document.documentElement.cloneNode(true);
    var scripts = clone.querySelectorAll("script");
    for (var i = 0; i < scripts.length; i++) scripts[i].remove();
    var liveCanvases = document.querySelectorAll("canvas");
    var cloneCanvases = clone.querySelectorAll("canvas");
    for (var j = 0; j < liveCanvases.length; j++) {
      var source = liveCanvases[j];
      var target = cloneCanvases[j];
      if (!target) continue;
      try {
        var image = document.createElement("img");
        image.src = source.toDataURL("image/png");
        image.className = source.className;
        image.setAttribute("style", source.getAttribute("style") || "");
        target.replaceWith(image);
      } catch (error) {
        void error;
      }
    }
    return clone.outerHTML;
  }
  Promise.resolve()
    .then(settle)
    .then(function () { return document.fonts && document.fonts.ready; })
    .then(function () { return wait(0); })
    .then(function () { return wait(${SETTLE_MS}); })
    .then(function () {
      parent.postMessage(
        { [MARK]: true, html: snapshotMarkup(), height: document.documentElement.scrollHeight },
        "*",
      );
    })
    .catch(function () {});
})();`;
}

function injectIntoHead(html: string, head: string): string {
  if (/<head(\s[^>]*)?>/i.test(html)) {
    return html.replace(/<head(\s[^>]*)?>/i, (match) => `${match}${head}`);
  }
  if (/<html(\s[^>]*)?>/i.test(html)) {
    return html.replace(/<html(\s[^>]*)?>/i, (match) => `${match}<head>${head}</head>`);
  }
  return `<!doctype html><html><head>${head}</head><body>${html}</body></html>`;
}

function appendToBody(html: string, markup: string): string {
  const index = html.search(/<\/body\s*>/i);
  return index === -1 ? `${html}${markup}` : `${html.slice(0, index)}${markup}${html.slice(index)}`;
}

function buildThemeStyle(appearance: "light" | "dark", variables: Record<string, string>): string {
  const declarations = Object.entries(variables)
    .map(([name, value]) => `${name}:${value};`)
    .join("");
  return `<style data-t3-screenshot-theme>:root{color-scheme:${appearance};${declarations}}</style>`;
}

function waitForFrameLoad(frame: HTMLIFrameElement, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      cleanup();
      resolve();
    }, timeoutMs);
    const done = () => {
      cleanup();
      resolve();
    };
    const cleanup = () => {
      window.clearTimeout(timer);
      frame.removeEventListener("load", done);
    };
    frame.addEventListener("load", done, { once: true });
  });
}

function createFrame(html: string, sandbox: string, width: number): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", sandbox);
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute("tabindex", "-1");
  frame.style.cssText = `position:fixed;left:-100000px;top:0;width:${width}px;height:900px;border:0;opacity:0;pointer-events:none;`;
  frame.srcdoc = html;
  document.body.appendChild(frame);
  return frame;
}

function collectSettledHtml(html: string, width: number): Promise<HtmlSnapshotMessage | null> {
  return new Promise((resolve) => {
    const frame = createFrame(
      appendToBody(html, `<script>${buildSnapshotScript()}</script>`),
      "allow-scripts",
      width,
    );
    let settled = false;
    const finish = (value: HtmlSnapshotMessage | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      frame.remove();
      resolve(value);
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow) return;
      const data = event.data as Partial<HtmlSnapshotMessage> | null;
      if (!data || data[SNAPSHOT_MARKER] !== true || typeof data.html !== "string") return;
      finish({ [SNAPSHOT_MARKER]: true, html: data.html, height: Number(data.height) || 0 });
    };
    const timer = window.setTimeout(() => finish(null), SNAPSHOT_TIMEOUT_MS);
    window.addEventListener("message", onMessage);
  });
}

async function rasterizeStaticHtml(
  html: string,
  width: number,
  preferredScale: number,
): Promise<HtmlRenderImage | null> {
  const frame = createFrame(html, "allow-same-origin", width);
  await waitForFrameLoad(frame, STATIC_TIMEOUT_MS);
  const doc = frame.contentDocument;
  if (!doc?.documentElement || doc.body === null) {
    frame.remove();
    return null;
  }
  try {
    // Shrink the viewport first: at the default height a short page reports the frame's height.
    frame.style.height = "10px";
    await delay(50);
    // A page wider than the card (a wide table, a fixed-width figure) would be cut at the frame
    // edge, so render at its own width and let the export scale the still image down to fit.
    const contentWidth = Math.max(width, Math.ceil(doc.documentElement.scrollWidth));
    if (contentWidth > width) {
      frame.style.width = `${contentWidth}px`;
      await delay(80);
    }
    const contentHeight = Math.max(1, doc.documentElement.scrollHeight);
    frame.style.height = `${contentHeight + 1}px`;
    await delay(100);
    const result = await captureElementToPngBlob(doc.documentElement, { preferredScale });
    const dataUrl = await blobToDataUrl(result.blob);
    return { dataUrl, width: result.width, height: result.height };
  } catch {
    return null;
  } finally {
    frame.remove();
  }
}

export interface HtmlRenderCaptureInput {
  /** The published `html_render` document (already carries T3's bootstrap and inlined images). */
  readonly html: string;
  readonly width: number;
  readonly appearance: "light" | "dark";
  readonly themeVariables: Readonly<Record<string, string>>;
  readonly fontFamilySans?: string;
  readonly fontFamilyMono?: string;
}

/**
 * A live frame cannot be rasterized (iframe content is dropped from `foreignObject`, and the page
 * is cross-origin). Page scripts run sandboxed without same-origin access and post back settled
 * markup, so only inert HTML is rasterized with the app's fonts and images.
 */
export async function captureHtmlRenderToImage(
  input: HtmlRenderCaptureInput,
): Promise<HtmlRenderImage> {
  const themeVariables: Record<string, string> = { ...input.themeVariables };
  if (input.fontFamilySans) themeVariables["--font-sans"] = input.fontFamilySans;
  if (input.fontFamilyMono) themeVariables["--font-mono"] = input.fontFamilyMono;
  const themeStyle = buildThemeStyle(input.appearance, themeVariables);

  const settled = await collectSettledHtml(injectIntoHead(input.html, themeStyle), input.width);
  const source =
    settled?.html ??
    injectIntoHead(input.html, themeStyle).replace(/<script[\s\S]*?<\/script>/gi, "");
  const image = await rasterizeStaticHtml(injectIntoHead(source, themeStyle), input.width, 2);
  if (image !== null) return image;

  throw new Error("HTML render could not be rasterized.");
}
