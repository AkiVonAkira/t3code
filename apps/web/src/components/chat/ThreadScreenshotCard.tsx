import type { ProviderMentionSkill } from "@t3tools/client-runtime/providerSkills";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { composerFileLinksToPlainText } from "@t3tools/shared/composerInlineTokens";
import { htmlRenderFileName } from "@t3tools/shared/htmlRender";
import { useMessages } from "gt-react";
import { FileTextIcon } from "lucide-react";
import { Suspense, type CSSProperties, type Ref, useEffect, useState } from "react";
import { useAssetUrls } from "~/assets/assetUrls";
import { useLongLivedAssetUrl } from "~/assets/longLivedAssetUrls";
import { resolveUserMessageContext } from "~/lib/composerContextRecords";
import { cn } from "~/lib/utils";
import { selectMessageImageResources } from "~/session-logic";
import { useAssistantMessageText } from "~/state/entities";
import { textDirection } from "~/textDirection";
import { formatDayAwareTimestamp } from "~/timestampFormat";
import { isFileAttachment, isImageAttachment } from "~/types";
import ChatMarkdown from "../ChatMarkdown";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { captureHtmlRenderToImage, type HtmlRenderImage } from "./htmlRenderCapture";
import { resolveScreenshotTheme, type ResolvedScreenshotTheme } from "./screenshotCapture";
import {
  SCREENSHOT_WIDTH_BY_PRESET,
  type ScreenshotExportCopy,
  type ScreenshotExportOptions,
} from "./screenshotExportStore";

interface ThreadScreenshotCardProps {
  readonly ref?: Ref<HTMLDivElement>;
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  readonly threadTitle: string;
  readonly projectName: string | null;
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null;
  readonly markdownCwd: string | undefined;
  readonly skills: ReadonlyArray<ProviderMentionSkill>;
  readonly timestampFormat: TimestampFormat;
  readonly options: ScreenshotExportOptions;
  readonly resolvedTheme: ResolvedScreenshotTheme;
  readonly copy: ScreenshotExportCopy;
  readonly exportedAt: Date;
}

function formatFooterDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function ScreenshotUserBubble({
  row,
  environmentId,
  includeTimestamps,
  timestampFormat,
}: {
  readonly row: Extract<MessagesTimelineRow, { kind: "message" }>;
  readonly environmentId: EnvironmentId;
  readonly includeTimestamps: boolean;
  readonly timestampFormat: TimestampFormat;
}) {
  const messages = useMessages();
  const imageResources = selectMessageImageResources(row.message.attachments);
  const imageUrls = useAssetUrls(environmentId, imageResources);
  const imageUrlById = new Map(
    imageResources.flatMap((resource, index) => {
      const url = imageUrls[index];
      return url ? [[resource.attachmentId, url] as const] : [];
    }),
  );
  const images = (row.message.attachments ?? [])
    .filter(isImageAttachment)
    .map((attachment) => ({
      id: attachment.id,
      name: attachment.name,
      url: attachment.previewUrl ?? imageUrlById.get(attachment.id) ?? null,
    }))
    .filter((entry): entry is { id: string; name: string; url: string } => entry.url !== null);
  const files = (row.message.attachments ?? []).filter(isFileAttachment);

  const presented = resolveUserMessagePresentation(row.message);
  const resolvedContext = resolveUserMessageContext({ ...row.message, text: presented.text });
  const cleanText = composerFileLinksToPlainText(
    replaceComposerContextReferences(resolvedContext.text, (reference) => reference.label),
  ).trim();

  return (
    <div className="flex flex-col items-end gap-1.5">
      {images.length > 0 ? (
        <div
          className={cn(
            "flex flex-wrap justify-end gap-2",
            images.length === 1 ? "max-w-md" : "max-w-lg",
          )}
        >
          {images.map((image) => (
            <div
              key={image.id}
              className="overflow-hidden rounded-xl border border-border/70 bg-card"
            >
              <img
                src={image.url}
                alt={image.name}
                className="block max-h-80 w-auto max-w-full object-contain"
              />
            </div>
          ))}
        </div>
      ) : null}
      {files.length > 0 ? (
        <div className="flex flex-wrap justify-end gap-1.5" style={{ maxWidth: "85%" }}>
          {files.map((file) => (
            <span
              key={file.id}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-card px-2.5 py-1 text-xs text-muted-foreground"
            >
              <FileTextIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="truncate">{file.name}</span>
            </span>
          ))}
        </div>
      ) : null}
      {cleanText.length > 0 ? (
        <div
          data-user-message-bubble=""
          dir={textDirection(cleanText)}
          style={{ maxWidth: "85%" }}
          className="rounded-2xl bg-message px-4 py-2.5 text-sm leading-relaxed text-message-foreground whitespace-pre-wrap break-words"
        >
          {cleanText}
        </div>
      ) : null}
      {includeTimestamps && row.message.createdAt ? (
        <span className="px-1 text-2xs text-muted-foreground tabular-nums">
          {formatDayAwareTimestamp(
            row.message.createdAt,
            timestampFormat,
            undefined,
            undefined,
            messages,
          )}
        </span>
      ) : null}
    </div>
  );
}

function ScreenshotAssistantBubble({
  row,
  threadRef,
  markdownCwd,
  skills,
  includeTimestamps,
  timestampFormat,
  assistantAuthor,
}: {
  readonly row: Extract<MessagesTimelineRow, { kind: "message" }>;
  readonly threadRef: ScopedThreadRef | null;
  readonly markdownCwd: string | undefined;
  readonly skills: ReadonlyArray<ProviderMentionSkill>;
  readonly includeTimestamps: boolean;
  readonly timestampFormat: TimestampFormat;
  readonly assistantAuthor: string;
}) {
  const messages = useMessages();
  const liveText = useAssistantMessageText(
    row.message.streaming ? threadRef : null,
    row.projectedItem?.item.id,
  );
  const text = liveText ?? row.message.text;
  if (!text.trim()) return null;

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {includeTimestamps ? (
        <div className="flex items-center gap-2 text-2xs text-muted-foreground tabular-nums">
          <span className="font-medium text-foreground/75">{assistantAuthor}</span>
          {row.message.updatedAt ? (
            <span>
              {formatDayAwareTimestamp(
                row.message.updatedAt,
                timestampFormat,
                undefined,
                undefined,
                messages,
              )}
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="min-w-0">
        <Suspense
          fallback={
            <div
              data-screenshot-pending="true"
              className="text-sm whitespace-pre-wrap text-foreground"
            >
              {text}
            </div>
          }
        >
          <ChatMarkdown
            text={text}
            renderInsights
            previewMarkdownFences
            cwd={markdownCwd}
            threadRef={threadRef ?? undefined}
            lineBreaks={shouldPreserveAssistantLineBreaks(text)}
            skills={skills}
          />
        </Suspense>
      </div>
    </div>
  );
}

function ScreenshotSentMessageBubble({
  row,
  threadRef,
  markdownCwd,
  skills,
  includeTimestamps,
  timestampFormat,
  assistantAuthor,
}: {
  readonly row: Extract<MessagesTimelineRow, { kind: "sent-message" }>;
  readonly threadRef: ScopedThreadRef | null;
  readonly markdownCwd: string | undefined;
  readonly skills: ReadonlyArray<ProviderMentionSkill>;
  readonly includeTimestamps: boolean;
  readonly timestampFormat: TimestampFormat;
  readonly assistantAuthor: string;
}) {
  const messages = useMessages();
  if (!row.text.trim()) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {includeTimestamps ? (
        <div className="flex items-center gap-2 text-2xs text-muted-foreground tabular-nums">
          <span className="font-medium text-foreground/75">{assistantAuthor}</span>
          {row.createdAt ? (
            <span>
              {formatDayAwareTimestamp(
                row.createdAt,
                timestampFormat,
                undefined,
                undefined,
                messages,
              )}
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="min-w-0">
        <Suspense
          fallback={
            <div
              data-screenshot-pending="true"
              className="text-sm whitespace-pre-wrap text-foreground"
            >
              {row.text}
            </div>
          }
        >
          <ChatMarkdown
            text={row.text}
            previewMarkdownFences
            cwd={markdownCwd}
            threadRef={threadRef ?? undefined}
            lineBreaks={shouldPreserveAssistantLineBreaks(row.text)}
            skills={skills}
          />
        </Suspense>
      </div>
    </div>
  );
}

function ScreenshotPlanBubble({
  row,
  threadRef,
  markdownCwd,
  skills,
  planBadge,
}: {
  readonly row: Extract<MessagesTimelineRow, { kind: "proposed-plan" }>;
  readonly threadRef: ScopedThreadRef | null;
  readonly markdownCwd: string | undefined;
  readonly skills: ReadonlyArray<ProviderMentionSkill>;
  readonly planBadge: string;
}) {
  return (
    <div className="min-w-0 rounded-xl border border-border bg-card/60 px-4 py-3.5">
      <div className="mb-2 inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
        {planBadge}
      </div>
      <Suspense
        fallback={
          <div
            data-screenshot-pending="true"
            className="text-sm whitespace-pre-wrap text-foreground"
          >
            {row.proposedPlan.planMarkdown}
          </div>
        }
      >
        <ChatMarkdown
          text={row.proposedPlan.planMarkdown}
          previewMarkdownFences
          cwd={markdownCwd}
          threadRef={threadRef ?? undefined}
          lineBreaks={shouldPreserveAssistantLineBreaks(row.proposedPlan.planMarkdown)}
          skills={skills}
        />
      </Suspense>
    </div>
  );
}

function ScreenshotHtmlRenderBubble({
  row,
  environmentId,
  width,
  themeMode,
  appearance,
}: {
  readonly row: Extract<MessagesTimelineRow, { kind: "html-render" }>;
  readonly environmentId: EnvironmentId;
  readonly width: number;
  readonly themeMode: ScreenshotExportOptions["themeMode"];
  readonly appearance: "light" | "dark";
}) {
  const htmlRender = row.htmlRender;
  const fileName = htmlRenderFileName(htmlRender.title);
  const assetUrl = useLongLivedAssetUrl(environmentId, {
    _tag: "attachment",
    attachmentId: htmlRender.attachmentId,
    fileName,
    mimeType: "text/html",
    disposition: "inline",
  });
  const src = assetUrl._tag === "Success" ? assetUrl.url : null;
  const [image, setImage] = useState<HtmlRenderImage | null>(null);
  const [failed, setFailed] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the stored HTML render attachment and rasterizes it once for the export
  useEffect(() => {
    if (src === null) return;
    let cancelled = false;
    void (async () => {
      const response = await fetch(src);
      if (!response.ok) throw new Error(`HTML render request failed (${response.status}).`);
      const html = await response.text();
      const theme = resolveScreenshotTheme(themeMode, appearance);
      const rootStyle = getComputedStyle(document.documentElement);
      const shot = await captureHtmlRenderToImage({
        html,
        width,
        appearance: theme.appearance,
        themeVariables: theme.cssVariables,
        fontFamilySans:
          rootStyle.getPropertyValue("--font-sans").trim() ||
          getComputedStyle(document.body).fontFamily,
        fontFamilyMono:
          rootStyle.getPropertyValue("--font-mono").trim() ||
          "ui-monospace, SFMono-Regular, monospace",
      });
      if (!cancelled) setImage(shot);
    })().catch(() => {
      if (!cancelled) setFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [src, width, themeMode, appearance]);

  if (image !== null) {
    return (
      <img
        src={image.dataUrl}
        alt={htmlRender.title}
        draggable={false}
        className="block w-full rounded-lg"
        style={{ aspectRatio: `${image.width} / ${image.height}` }}
      />
    );
  }

  return (
    <div
      {...(failed ? {} : { "data-screenshot-pending": "true" })}
      className="flex min-h-20 flex-col justify-center gap-1.5 rounded-lg border border-border/70 bg-card/60 px-4 py-5"
    >
      <span className="inline-flex w-fit items-center rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
        HTML
      </span>
      <span className="text-sm font-medium text-foreground/85 break-words">{htmlRender.title}</span>
    </div>
  );
}

export function ThreadScreenshotCard({
  ref,
  rows,
  threadTitle,
  projectName,
  environmentId,
  threadRef,
  markdownCwd,
  skills,
  timestampFormat,
  options,
  resolvedTheme,
  copy,
  exportedAt,
}: ThreadScreenshotCardProps) {
  const widthPx = SCREENSHOT_WIDTH_BY_PRESET[options.widthPreset];
  const cardStyle: CSSProperties = {
    width: `${widthPx}px`,
    ...(options.themeMode !== "current" ? resolvedTheme.cssVariables : undefined),
  };

  return (
    <div
      ref={ref}
      data-screenshot-export-card="true"
      data-theme-id={resolvedTheme.themeId ?? undefined}
      style={cardStyle}
      className={cn(
        options.themeMode === "dark" && "dark",
        "box-border bg-sidebar p-5 text-foreground antialiased",
      )}
    >
      {/* The live chat's hooks, so a theme styles the card like the thread. The card has no
          desktop resize lane, so the lane inset a theme reads is zero here. */}
      <div
        data-slot="sidebar-inset"
        className="overflow-hidden rounded-2xl border border-border bg-background text-foreground shadow-sm [--desktop-window-right-resize-inset:0px]"
      >
        {options.includeHeader ? (
          <div className="flex items-start justify-between gap-3 border-b border-border/70 px-6 py-4">
            <div className="min-w-0 flex-1">
              {projectName ? (
                <div className="mb-0.5 truncate text-xs font-medium text-muted-foreground">
                  {projectName}
                </div>
              ) : null}
              <h1
                dir={textDirection(threadTitle)}
                className="text-base font-semibold leading-snug text-foreground break-words"
              >
                {threadTitle}
              </h1>
            </div>
            <span className="mt-0.5 shrink-0 rounded-full border border-border/70 bg-muted/40 px-2.5 py-0.5 text-xs text-muted-foreground tabular-nums">
              {copy.formatCardCount(rows.length)}
            </span>
          </div>
        ) : null}

        <div data-chat-canvas className="flex flex-col gap-5 px-6 py-5">
          {rows.map((row) => {
            if (row.kind === "message" && row.message.role === "user") {
              return (
                <ScreenshotUserBubble
                  key={row.id}
                  row={row}
                  environmentId={environmentId}
                  includeTimestamps={options.includeTimestamps}
                  timestampFormat={timestampFormat}
                />
              );
            }
            if (row.kind === "message" && row.message.role === "assistant") {
              return (
                <ScreenshotAssistantBubble
                  key={row.id}
                  row={row}
                  threadRef={threadRef}
                  markdownCwd={markdownCwd}
                  skills={skills}
                  includeTimestamps={options.includeTimestamps}
                  timestampFormat={timestampFormat}
                  assistantAuthor={copy.assistantAuthor}
                />
              );
            }
            if (row.kind === "html-render") {
              return (
                <ScreenshotHtmlRenderBubble
                  key={`${row.id}:${options.themeMode}:${resolvedTheme.appearance}:${resolvedTheme.themeId ?? ""}`}
                  row={row}
                  environmentId={environmentId}
                  width={widthPx - 48}
                  themeMode={options.themeMode}
                  appearance={resolvedTheme.appearance}
                />
              );
            }
            if (row.kind === "sent-message") {
              return (
                <ScreenshotSentMessageBubble
                  key={row.id}
                  row={row}
                  threadRef={threadRef}
                  markdownCwd={markdownCwd}
                  skills={skills}
                  includeTimestamps={options.includeTimestamps}
                  timestampFormat={timestampFormat}
                  assistantAuthor={copy.assistantAuthor}
                />
              );
            }
            if (row.kind === "proposed-plan") {
              return (
                <ScreenshotPlanBubble
                  key={row.id}
                  row={row}
                  threadRef={threadRef}
                  markdownCwd={markdownCwd}
                  skills={skills}
                  planBadge={copy.planBadge}
                />
              );
            }
            return null;
          })}
        </div>

        {options.includeFooter ? (
          <div className="flex items-center justify-between gap-3 border-t border-border/60 bg-muted/20 px-6 py-3 text-xs text-muted-foreground">
            <span className="font-medium text-foreground/75">
              {projectName ? `T3 Code · ${projectName}` : "T3 Code"}
            </span>
            <span className="tabular-nums">{formatFooterDate(exportedAt)}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
