import { type ChatImageAttachment, isImageAttachment } from "../../types";
import { useAssetUrls } from "../../assets/assetUrls";
import { selectMessageImageResources } from "../../session-logic";
import { buildExpandedImagePreview } from "./ExpandedImagePreview";
import { messageCopyHtml } from "~/scient/clipboard/messageCopyHtml";
import { ScientForkMessageButton } from "./scient-fork/ScientForkMessageButton";
import { WhatsAppSendButton } from "~/scient/extensions/WhatsAppSendButton";
import { ScientChatImageGallery } from "~/scient/images/ScientChatImageGallery";
import { htmlRenderCitation } from "@t3tools/client-runtime/html-render-citation";
import { ReadAloudButton, toastReadAloudError } from "./ReadAloudButton";
import {
  clearReadAloudHover,
  hoverReadAloudWord,
  jumpReadAloudOnClick,
  readAloudHighlightRoot,
} from "../../speech/readAloudHighlight";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { MessageId, type TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  agentDelegateWorktrees,
  agentGitDirectories,
  agentWorkingDirectories,
} from "@t3tools/client-runtime/workspace-basename-lookup";
import { T, useGT } from "gt-react";
import { use } from "react";
import { type ChatMessage } from "../../types";
import ChatMarkdown from "../ChatMarkdown";
import { LayoutGridIcon, PodcastIcon, ReplyIcon } from "lucide-react";
import {
  applyPodcastPrompt,
  readPodcastPromptReply,
  usePodcastPromptAvailable,
} from "~/scient/podcast/threadPodcastDraft";
import {
  captureAssistantMessageOpening,
  type AssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import { responseContextRecord } from "~/lib/composerContextRecords";
import { Button } from "../ui/button";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { ThreadFindTimelineContext } from "./ThreadFindProvider";
import { HtmlRenderFrame } from "./HtmlRenderFrame";
import { McpAppFrame } from "./McpAppFrame";
import { readResponseSubagents, useAssistantMessageText } from "../../state/entities";
import { MessageCopyButton } from "./MessageCopyButton";
import { AssistantCitationSource } from "./AssistantCitationSource";
import { resolveAssistantMessageCopyState } from "./MessagesTimeline.logic";
import { cn } from "~/lib/utils";
import { readEnvironmentThreadsWithFamily, readThreadTurnItems } from "../../state/entities";
import { TimelineRowCtx, TimelineRowActivityCtx, type TimelineRow } from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL, MessageAuthorHeading, MessageTimestamp } from "./TimelineRowParts";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

// Cached Markdown link handlers must retain only the inputs needed for directory lookup.
function createAgentDirectoriesReader(
  threadRef: Parameters<typeof readThreadTurnItems>[0] | null,
  projectedItem: Extract<TimelineRow, { kind: "message" }>["projectedItem"],
  cwd: string | undefined,
) {
  return () => {
    if (!threadRef || !projectedItem || !cwd) return { worked: [] };
    const items = readThreadTurnItems(threadRef);
    const visited = agentWorkingDirectories(items, projectedItem, cwd);
    return {
      git: () => agentGitDirectories(items, projectedItem, cwd, [cwd, ...visited]),
      worked: [
        () => visited,
        async () =>
          agentDelegateWorktrees(
            items,
            projectedItem,
            [cwd, ...visited],
            await readEnvironmentThreadsWithFamily(
              threadRef.environmentId,
              projectedItem.sourceThreadId,
            ),
          ),
      ],
    };
  };
}

// SCIENT-FORK:START — only mounted replies with images need asset subscriptions.
function AssistantImageGallery({
  images,
  className,
}: {
  images: ReadonlyArray<ChatImageAttachment>;
  className: string | undefined;
}) {
  const ctx = use(TimelineRowCtx);
  const resources = selectMessageImageResources(images.filter((image) => !image.previewUrl));
  const urls = useAssetUrls(ctx.activeThreadEnvironmentId, resources);
  const urlsById = new Map(
    resources.map((resource, index) => [resource.attachmentId, urls[index]]),
  );
  const previews = images.map((image) => {
    const previewUrl = urlsById.get(image.id);
    return previewUrl ? { ...image, previewUrl } : image;
  });
  return (
    <ScientChatImageGallery
      className={className}
      images={previews}
      onExpand={(imageId) => {
        const preview = buildExpandedImagePreview(previews, imageId);
        if (preview) ctx.onImageExpand(preview);
      }}
    />
  );
}
// SCIENT-FORK:END

export function AssistantTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "message" }> }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  // The timeline holds a streaming message's row while only its text grows.
  const liveText = useAssistantMessageText(
    row.message.streaming ? ctx.threadRef : null,
    row.projectedItem?.item.id,
  );
  const text = liveText ?? row.message.text;
  const readAloudId = `${ctx.routeThreadKey}:${row.message.id}`;
  const emptyResponse = !row.message.streaming && text.trim().length === 0;
  // SCIENT-FORK:START — an answer that is only images is not empty.
  const assistantImages = (row.message.attachments ?? []).filter(isImageAttachment);
  const messageText =
    emptyResponse && !row.suppressEmptyResponse && assistantImages.length === 0
      ? gt`(empty response)`
      : text;
  // SCIENT-FORK:END

  return (
    <>
      <div className="relative min-w-0 px-1 py-0.5">
        {/* SCIENT-FORK:START — Scient product label. */}
        <MessageAuthorHeading>Scient</MessageAuthorHeading>
        {/* SCIENT-FORK:END */}
        <div
          data-thread-find-text="true"
          ref={readAloudHighlightRoot(readAloudId)}
          onMouseMove={(event) => hoverReadAloudWord(readAloudId, event.nativeEvent)}
          onMouseLeave={() => clearReadAloudHover(readAloudId)}
          onClick={(event) => {
            const reading = jumpReadAloudOnClick(readAloudId, text, event.nativeEvent);
            if (reading)
              void reading.then(() => toastReadAloudError(readAloudId, gt`Could not read aloud`));
          }}
        >
          <AssistantCitationSource
            messageId={row.message.id}
            {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
            itemKey={row.id}
            request={ctx.citationRequest}
            listRef={ctx.listRef}
          >
            {/* SCIENT-FORK:START — the answer's file links, content direction and images
                (scient/images/ScientChatImageGallery.tsx). */}
            <>
              <ChatMarkdown
                text={messageText}
                // Adding offsets only at completion replaces static list HTML and clears selections.
                speechOffsets={ctx.readAloudEnabled && !emptyResponse}
                className="scient-reply-prose"
                renderInsights
                previewMarkdownFences
                cwd={ctx.markdownCwd}
                agentDirectories={createAgentDirectoriesReader(
                  ctx.threadRef,
                  row.projectedItem,
                  ctx.markdownCwd,
                )}
                threadRef={ctx.threadRef ?? undefined}
                isStreaming={Boolean(row.message.streaming)}
                streamingId={row.message.id}
                messageId={row.message.id}
                changedFiles={row.assistantTurnChangedFiles}
                directionHint={row.assistantDirectionHint}
                lineBreaks={shouldPreserveAssistantLineBreaks(messageText)}
                skills={ctx.skills}
                headingLevelOffset={MESSAGE_HEADING_LEVEL}
                onUseArtifactTemplate={ctx.onUseArtifactTemplate}
                onRunShellCommand={ctx.onRunShellCommand}
                onImageExpand={ctx.onImageExpand}
                mediaSizes={row.message.mediaSizes}
              />
              {assistantImages.length > 0 && (
                <AssistantImageGallery
                  className={messageText.length > 0 ? "mt-3" : undefined}
                  images={assistantImages}
                />
              )}
              {/* The end of the answer's readable content (withReadingEnd). */}
              <span data-reading-end="true" aria-hidden="true" className="block h-0" />
            </>
            {/* SCIENT-FORK:END */}
          </AssistantCitationSource>
        </div>
        {/* SCIENT-FORK:START — a kept answer shows its copy button and time like the final answer. */}
        {!(row.showAssistantMeta || row.keptAnswer === true) &&
        !row.assistantMetaBelow &&
        row.projectedItem?.item.status === "interrupted" ? (
          <div className="mt-1.5 flex">
            <AssistantStatusBadge status="interrupted" />
          </div>
        ) : null}
        {row.showAssistantMeta || row.keptAnswer === true ? (
          // SCIENT-FORK:END
          <AssistantMessageMeta
            className="mt-1.5"
            projectedItem={row.projectedItem}
            message={row.message}
            showCopyButton={row.showAssistantCopyButton}
            copyStreaming={row.assistantCopyStreaming}
            // SCIENT-FORK:START — Scient fork V2 from the final answer.
            canForkConversation={row.canForkConversation}
            // SCIENT-FORK:END
          />
        ) : null}
      </div>
    </>
  );
}

/** A phone Home Screen widget an agent saved; only the mobile app can place it. */
export function HomeWidgetTimelineRow() {
  return (
    <div className="mx-1 flex items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5 text-sm">
      <LayoutGridIcon className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0">
        <p className="font-medium">
          <T>Home Screen widget</T>
        </p>
        <p className="text-muted-foreground text-xs">
          {/* SCIENT-FORK:START — no commitment to a mobile release. */}
          <T>Home Screen widgets aren't supported in this app.</T>
          {/* SCIENT-FORK:END */}
        </p>
      </div>
    </div>
  );
}

/** Text an agent sent with `send_to_user`, shown as its own words. */
export function SentMessageTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "sent-message" }>;
}) {
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <MessageAuthorHeading>Scient</MessageAuthorHeading>
      {/* Sent messages have no message id; citations name their turn item instead. */}
      <AssistantCitationSource
        messageId={MessageId.make(row.id)}
        {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
        itemKey={row.id}
        request={ctx.citationRequest}
        listRef={ctx.listRef}
      >
        <ChatMarkdown
          text={row.text}
          // SCIENT-FORK:START — reply leading (scient/typography).
          className="scient-reply-prose"
          // SCIENT-FORK:END
          previewMarkdownFences
          cwd={ctx.markdownCwd}
          threadRef={ctx.threadRef ?? undefined}
          lineBreaks={shouldPreserveAssistantLineBreaks(row.text)}
          skills={ctx.skills}
          headingLevelOffset={MESSAGE_HEADING_LEVEL}
          onUseArtifactTemplate={ctx.onUseArtifactTemplate}
          onRunShellCommand={ctx.onRunShellCommand}
          onImageExpand={ctx.onImageExpand}
        />
      </AssistantCitationSource>
    </div>
  );
}

export function AssistantMetaTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "assistant-meta" }>;
}) {
  return (
    <div className="px-1">
      <AssistantMessageMeta
        className="mt-0.5"
        projectedItem={row.projectedItem}
        message={row.message}
        showCopyButton={row.showAssistantCopyButton}
        copyStreaming={row.assistantCopyStreaming}
        // SCIENT-FORK:START
        canForkConversation={row.canForkConversation}
        // SCIENT-FORK:END
        alwaysVisible
      />
    </div>
  );
}

function AssistantMessageMeta({
  className,
  projectedItem,
  message,
  showCopyButton,
  copyStreaming,
  // SCIENT-FORK:START
  canForkConversation,
  // SCIENT-FORK:END
  alwaysVisible = false,
}: {
  className?: string;
  projectedItem?: Extract<TimelineRow, { kind: "message" }>["projectedItem"];
  message: ChatMessage;
  showCopyButton: boolean;
  copyStreaming: boolean;
  // SCIENT-FORK:START
  canForkConversation?: boolean | undefined;
  // SCIENT-FORK:END
  alwaysVisible?: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const { threadRef, workspaceRoot } = ctx;
  const podcastPrompt = readPodcastPromptReply(message.text);

  return (
    <div
      data-assistant-actions="true"
      className={cn(
        "flex items-center gap-2 text-xs tabular-nums transition-opacity duration-200",
        alwaysVisible
          ? "opacity-100"
          : "opacity-0 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/assistant:opacity-100 has-[[aria-describedby]]:opacity-100",
        className,
      )}
    >
      {projectedItem && projectedItem.item.status !== "completed" ? (
        <AssistantStatusBadge status={projectedItem.item.status} />
      ) : null}
      <AssistantCopyButton
        message={message}
        showCopyButton={showCopyButton}
        streaming={copyStreaming}
      />
      {/* SCIENT-FORK:START — Scient fork V2 replaces upstream's "Fork from this response". */}
      {canForkConversation === true && ctx.onForkAssistantMessage ? (
        <ScientForkMessageButton onFork={() => ctx.onForkAssistantMessage?.(message.id)} />
      ) : null}
      {/* SCIENT-FORK:END */}
      {!message.streaming && projectedItem ? (
        <AssistantReplyButton message={message} itemId={projectedItem.sourceItemId} />
      ) : null}
      {!message.streaming && podcastPrompt && threadRef && workspaceRoot && (
        <UsePodcastPromptButton threadRef={threadRef} prompt={podcastPrompt} />
      )}
      {/* SCIENT-FORK:START — Talk to Scient sends a finished answer to a chosen WhatsApp chat. */}
      {!message.streaming && ctx.threadRef && message.text.trim() ? (
        <WhatsAppSendButton threadRef={ctx.threadRef} messageId={message.id} />
      ) : null}
      {/* SCIENT-FORK:END */}
      {!copyStreaming && message.text?.trim() && (
        <ReadAloudButton
          id={`${ctx.routeThreadKey}:${message.id}`}
          text={message.text}
          environmentId={ctx.activeThreadEnvironmentId}
          windowsDrivePaths={ctx.windowsDrivePaths}
        />
      )}
      {!message.streaming && (
        <MessageTimestamp at={message.updatedAt} timestampFormat={ctx.timestampFormat} />
      )}
    </div>
  );
}

function UsePodcastPromptButton({
  threadRef,
  prompt,
}: {
  threadRef: ScopedThreadRef;
  prompt: string;
}) {
  const gt = useGT();
  const available = usePodcastPromptAvailable(threadRef);
  if (!available) return null;
  const label = gt`Use as podcast prompt`;
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          aria-label={label}
          onClick={() => applyPodcastPrompt(threadRef, prompt)}
        />
      }
    >
      <PodcastIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}

function AssistantReplyButton({ message, itemId }: { message: ChatMessage; itemId: TurnItemId }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { threadRef, onReplyToResponse } = ctx;
  if (!threadRef || !onReplyToResponse || !message.text.trim()) return null;

  const reply = (ownerDocument: Document) => {
    // The meta row can sit below trailing tool rows, so the message may be virtualized away.
    const source = [
      ...ownerDocument.querySelectorAll<HTMLElement>("[data-assistant-citation-source]"),
    ].find(
      (element) =>
        element.dataset.assistantCitationSource === message.id &&
        element.dataset.assistantCitationThread === threadRef.threadId &&
        element.dataset.assistantCitationEnvironment === threadRef.environmentId,
    );
    const opening = captureAssistantMessageOpening(source ?? null, message.text);
    if (!opening) return;
    onReplyToResponse(
      responseContextRecord({
        citation: { version: 1, ...threadRef, messageId: message.id, ...opening },
        itemId,
        subagents: readResponseSubagents(threadRef, itemId),
      }),
    );
  };

  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          onClick={(event) => reply(event.currentTarget.ownerDocument)}
          aria-label={gt`Reply to this response`}
        />
      }
      label={
        <>
          <T>Reply to this response</T>
        </>
      }
    >
      <ReplyIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}

function AssistantStatusBadge({ status }: { status: string }) {
  return (
    <span className="rounded-full border border-border/70 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
      {status}
    </span>
  );
}

function AssistantCopyButton({
  message,
  showCopyButton,
  streaming,
}: {
  message: ChatMessage;
  showCopyButton: boolean;
  streaming: boolean;
}) {
  const assistantCopyState = resolveAssistantMessageCopyState({
    text: message.text ?? null,
    showCopyButton,
    streaming,
  });

  if (!assistantCopyState.visible) {
    return null;
  }

  return (
    <MessageCopyButton
      text={assistantCopyState.text ?? ""}
      // SCIENT-FORK:START — right-to-left messages also copy as direction-marked HTML
      resolveHtml={(anchor) =>
        messageCopyHtml({
          anchor,
          messageId: message.id,
          markdown: assistantCopyState.text ?? "",
          lineBreaks: shouldPreserveAssistantLineBreaks(assistantCopyState.text ?? ""),
          parseRawHtml: true,
        })
      }
      // SCIENT-FORK:END
      variant="ghost"
    />
  );
}

export function ProposedPlanTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "proposed-plan" }>;
}) {
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <ProposedPlanCard
        planMarkdown={row.proposedPlan.planMarkdown}
        environmentId={ctx.activeThreadEnvironmentId}
        threadRef={ctx.threadRef ?? undefined}
        cwd={ctx.markdownCwd}
        workspaceRoot={ctx.workspaceRoot}
        findActive={ctx.findActive}
        citationSource={{
          messageId: MessageId.make(row.id),
          ...(ctx.threadRef ? { threadRef: ctx.threadRef } : {}),
          itemKey: row.id,
          request: ctx.citationRequest,
          listRef: ctx.listRef,
        }}
      />
    </div>
  );
}

export function HtmlRenderTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "html-render" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const active = use(ThreadFindTimelineContext)?.activeFindMatch?.entryId === row.id;
  const { onAppFullscreenChange } = ctx;
  const onFullscreenChange = (fullscreen: boolean) => onAppFullscreenChange(row.id, fullscreen);
  const { threadRef } = ctx;
  const selectionAction = (action: typeof ctx.onCiteAssistantText) =>
    threadRef && action
      ? (text: string, sourceAnchor?: AssistantCitationSourceAnchor) =>
          action(htmlRenderCitation(threadRef, row.id, text), sourceAnchor)
      : undefined;

  if (ctx.renderHtmlRender) {
    return <div className="min-w-0 px-1">{ctx.renderHtmlRender(row)}</div>;
  }
  return (
    <div className="html-preview-lane relative min-w-0 px-1">
      <AssistantCitationSource
        messageId={MessageId.make(row.id)}
        itemKey={row.id}
        {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
        request={ctx.citationRequest}
        listRef={ctx.listRef}
        textInFrame
      >
        <HtmlRenderFrame
          onCite={selectionAction(ctx.onCiteAssistantText)}
          onAskInSideChat={selectionAction(ctx.onAskAssistantTextInSideChat)}
          key={row.htmlRender.attachmentId}
          environmentId={ctx.activeThreadEnvironmentId}
          htmlRender={row.htmlRender}
          threadRef={ctx.threadRef ?? undefined}
          onFullscreenChange={onFullscreenChange}
          // SCIENT-FORK:START — Open in panel (source, Save) beside upstream's full screen.
          onOpen={ctx.onFileOpen}
          // SCIENT-FORK:END
        />
      </AssistantCitationSource>
      {/* The highlight observer needs a data-thread-find-text node to notice this row mounting. */}
      <span
        aria-hidden
        data-thread-find-text
        data-thread-find-visual
        className={cn(
          "pointer-events-none absolute inset-0 rounded-md",
          active &&
            "outline-2 outline-(color:--app-theme-search-match-active-background,oklch(0.774202_0.151946_74.331))",
        )}
      />
    </div>
  );
}

export function McpAppTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "mcp-app" }> }) {
  const ctx = use(TimelineRowCtx);
  const { awaitingUser } = use(TimelineRowActivityCtx);

  return (
    <div className="min-w-0 px-1">
      <McpAppFrame
        key={row.mcpApp.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={row.sourceThreadId}
        conversationThreadId={ctx.threadRef?.threadId ?? row.sourceThreadId}
        itemId={row.itemId}
        revision={row.revision}
        app={row.mcpApp}
        onSendMessage={ctx.onSendAppMessage}
        awaitingUser={awaitingUser}
        onFullscreenChange={(fullscreen) => ctx.onAppFullscreenChange(row.id, fullscreen)}
      />
    </div>
  );
}
