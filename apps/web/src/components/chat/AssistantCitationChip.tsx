import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { ResponseContextRecord } from "@t3tools/contracts/composerContext";
import {
  assistantCitationLabel,
  serializeAssistantCitation,
} from "@t3tools/shared/assistantCitations";
// SCIENT-FORK:START — quotes from Markdown files (scient-file-citation://) share this chip; its
// labels, copy text and navigation come from the composer-citation owners.
import {
  isBrowserCitation,
  isComputeCitation,
  isFileCitation,
  isOfficeCitation,
  isPdfCitation,
  type ComposerCitation,
} from "@t3tools/contracts/fileCitations";
import {
  composerCitationLabel,
  serializeComposerCitation,
} from "@t3tools/shared/composerCitations";
import { computeCitationPlaceLabel } from "@t3tools/shared/computeCitations";
import { ComputeCitationHoverCard } from "~/scient/compute/ComputeCitationHoverCard";
import {
  computeCitationHash,
  computeCitationNavigation,
} from "~/scient/compute/computeCitationNavigation";
import {
  fileCitationHash,
  fileCitationNavigation,
} from "~/scient/markdownEditor/fileCitationNavigation";
import { FileCitationHoverCard } from "~/scient/markdownEditor/FileCitationHoverCard";
import { PdfCitationHoverCard } from "~/scient/pdf/anchors/PdfCitationHoverCard";
import { pdfCitationHash, pdfCitationNavigation } from "~/scient/pdf/anchors/pdfCitationNavigation";
import { pdfCitationDocumentLabel } from "@t3tools/shared/pdfCitations";
import { officeCitationPlaceLabel } from "@t3tools/shared/officeCitations";
import {
  OfficeCitationHoverCard,
  officeCitationHash,
  officeCitationNavigation,
} from "~/scient/office/officeQuote";
import { revealThreadPopout, showThreadPopoutCitation } from "~/threadPopoutStore";
import { BrowserCitationHoverCard } from "~/scient/chat/browserQuote";
import { useDraggableCard } from "~/scient/chat/draggableCard";
// SCIENT-FORK:END
import { Link, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
// SCIENT-FORK:START — a composer chip can be removed.
import { PencilIcon, QuoteIcon, XIcon } from "lucide-react";
// SCIENT-FORK:END
import {
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  // SCIENT-FORK:START
  assistantCitationSourceRects,
  // SCIENT-FORK:END
  findAssistantCitationSourceAnchor,
  type AssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import {
  assistantCitationRoute,
  openAssistantCitation,
  useSideChatParentId,
} from "../../lib/assistantCitationNavigation";
import { isHTMLElementOfAnyWindow, useOwnerWindow } from "../../lib/ownerWindow";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { ContextChip, ContextChipAction, ContextChipLabel } from "../ContextChip";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import {
  AssistantCitationCommentEditor,
  type AssistantCitationCommentEditorHandle,
} from "./AssistantCitationCommentEditor";
import { resolveAssistantCitationCommentDismissal } from "./assistantCitationCommentDismissal";
import { observeAssistantCitationCommentSource } from "./AssistantCitationSource";
import { composerFloatingLayerProps } from "./composerEventScope";
import { textDirection } from "~/textDirection";

// SCIENT-FORK:START — a document quote (file, PDF, Compute, Office) names and opens its document.
/** A quote of a document rather than of an assistant response. */
export function isDocumentCitation(
  citation: ComposerCitation,
): citation is Exclude<ComposerCitation, AssistantCitation> {
  return (
    isBrowserCitation(citation) ||
    isFileCitation(citation) ||
    isPdfCitation(citation) ||
    isComputeCitation(citation) ||
    isOfficeCitation(citation)
  );
}
// SCIENT-FORK:END

// SCIENT-FORK:START — file quotes label, copy and link to their file.
function useCitationSourceLinkProps(citation: ComposerCitation) {
  // SCIENT-FORK:END
  const navigate = useNavigate();
  const parentThreadId = useSideChatParentId(
    scopeThreadRef(citation.environmentId, citation.threadId),
  );
  return {
    // SCIENT-FORK:START — file quotes label, copy and link to their file; an assistant quote
    // takes upstream's route, which opens a side chat quote on its parent thread.
    ...(isDocumentCitation(citation)
      ? {
          to: "/$environmentId/$threadId" as const,
          params: { environmentId: citation.environmentId, threadId: citation.threadId },
          hash: isPdfCitation(citation)
            ? pdfCitationHash(citation)
            : isComputeCitation(citation)
              ? computeCitationHash(citation)
              : isOfficeCitation(citation)
                ? officeCitationHash(citation)
                : fileCitationHash(citation),
          resetScroll: false,
        }
      : assistantCitationRoute(citation, parentThreadId)),
    "data-markdown-copy": serializeComposerCitation(citation),
    // SCIENT-FORK:END
    onClick: (event: ReactMouseEvent<HTMLAnchorElement>) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      event.preventDefault();
      // SCIENT-FORK:START — a file quote opens its file at the quoted lines; a PDF quote its page;
      // a Compute quote its run or cell.
      if (!isDocumentCitation(citation)) {
        openAssistantCitation(navigate, citation, parentThreadId);
        return;
      }
      const destination = isPdfCitation(citation)
        ? pdfCitationNavigation(citation)
        : isComputeCitation(citation)
          ? computeCitationNavigation(citation)
          : isOfficeCitation(citation)
            ? officeCitationNavigation(citation)
            : fileCitationNavigation(citation);
      const ref = scopeThreadRef(citation.environmentId, citation.threadId);
      if (revealThreadPopout(ref)) {
        showThreadPopoutCitation(ref, {
          citation: null,
          documentHref: "#" + destination.hash,
          activation: destination.state.fileCitationActivation,
        });
        return;
      }
      void navigate(destination);
      // SCIENT-FORK:END
    },
  };
}

// Send is optional and both labels are translated. Measure Save before placing it under the click.
function saveOffset(popup: HTMLElement | null) {
  const save = popup?.querySelector("[data-citation-save]");
  if (!popup || !save) return null;
  const button = save.getBoundingClientRect();
  const bounds = popup.getBoundingClientRect();
  return {
    x: bounds.right - button.left - button.width / 2,
    y: bounds.bottom - button.top - button.height / 2,
  };
}

/** Where the comment popup attaches; its in-view check must use the same rect. */
// SCIENT-FORK:START — the whole anchor, so retained selections resolve live source rectangles.
function resolveCommentAnchorRect(anchor: AssistantCitationSourceAnchor) {
  const { source, range, clickedAt } = anchor;
  // SCIENT-FORK:END
  const bounds = source.getBoundingClientRect();
  if (clickedAt) {
    return new DOMRect(bounds.left + clickedAt.x, bounds.top + clickedAt.y, 0, 0);
  }
  // SCIENT-FORK:START
  const rect = assistantCitationSourceRects(anchor).at(-1) ?? range.getBoundingClientRect();
  // SCIENT-FORK:END
  // Code blocks and tables scroll sideways inside the message, so the cited
  // text can end in their hidden overflow. Base UI only shifts the popup while
  // it still touches the anchor, so clamp the anchor to the message's width.
  const left = Math.min(Math.max(rect.left, bounds.left), bounds.right);
  const right = Math.max(Math.min(rect.right, bounds.right), left);
  return new DOMRect(left, rect.top, right - left, rect.height);
}

const flat = (text: string) => text.replace(/\s+/g, " ");

export const citationCardClassName =
  "block min-w-0 rounded-lg bg-black/10 px-2.5 py-1.5 text-start text-sm text-muted-foreground! no-underline! wrap-break-word hover:bg-black/14 focus-visible:outline-2 focus-visible:outline-ring dark:bg-black/35 dark:hover:bg-black/50";

export function CitationCardTitle({ children }: { children: ReactNode }) {
  return (
    <span className="block truncate text-xs font-medium text-foreground/80" dir="auto">
      {children}
    </span>
  );
}

/**
 * The card a response shows as inside a message. Clicking it goes to the source; a comment follows
 * as text. `leading` and `trailing` say it starts or ends its block, which already has spacing.
 */
function ResponseCard({
  citation,
  copyMarkdown,
  cardCopyMarkdown = copyMarkdown,
  label,
  title,
  preview,
  comment,
  leading,
  trailing,
}: {
  citation: AssistantCitation;
  copyMarkdown: string;
  cardCopyMarkdown?: string;
  label: string;
  title?: string | undefined;
  preview: ReactNode;
  comment?: string | undefined;
  leading: boolean;
  trailing: boolean;
}) {
  const linkProps = useCitationSourceLinkProps(citation);
  return (
    // One copy boundary for the card and its comment, so a copied card carries the comment once.
    <span
      data-markdown-copy={copyMarkdown}
      className={cn("block", !leading && "mt-[0.65rem]", !trailing && "mb-[0.65rem]")}
    >
      <Link
        {...linkProps}
        // A selection inside the card's boundary copies the card here and the comment as text.
        data-markdown-copy={cardCopyMarkdown}
        // The response is findable in its own message; here it is clamped and mostly hidden.
        data-thread-find-ignore
        aria-label={label}
        // The message's markdown styles colour and underline links; a card is neither.
        className={citationCardClassName}
      >
        {title ? <CitationCardTitle>{title}</CitationCardTitle> : null}
        <span className="line-clamp-2" dir={textDirection(citation.text)}>
          {preview}
        </span>
      </Link>
      {comment ? (
        <span className="mt-1.5 block whitespace-pre-wrap" dir={textDirection(comment)}>
          {comment}
        </span>
      ) : null}
    </span>
  );
}

/** A passage quoted from a response, with its surrounding context and the user's comment. */
export function AssistantCitationEmbed({
  citation,
  leading,
  trailing,
}: {
  citation: AssistantCitation;
  leading: boolean;
  trailing: boolean;
}) {
  const gt = useGT();
  const wholeResponse = citation.prefix === "" && citation.suffix === "";
  const { comment, ...quoted } = citation;
  return (
    <ResponseCard
      citation={citation}
      copyMarkdown={serializeAssistantCitation(citation)}
      cardCopyMarkdown={serializeAssistantCitation(quoted)}
      label={gt`Go to quoted response: ${{ label: assistantCitationLabel(quoted) }}`}
      comment={comment}
      leading={leading}
      trailing={trailing}
      preview={
        wholeResponse ? (
          flat(citation.text)
        ) : (
          <>
            {citation.prefix ? `…${flat(citation.prefix)}` : null}
            <mark className="rounded-sm bg-foreground/12 px-0.5 text-foreground">
              {flat(citation.text)}
            </mark>
            {citation.suffix ? `${flat(citation.suffix)}…` : null}
          </>
        )
      }
    />
  );
}

/** The response a message replies to: its subagents, when it had any, and how it starts. */
export function ResponseReplyCard({
  record,
  copyMarkdown,
  leading,
  trailing,
}: {
  record: ResponseContextRecord;
  copyMarkdown: string;
  leading: boolean;
  trailing: boolean;
}) {
  const gt = useGT();
  return (
    <ResponseCard
      citation={record.citation}
      copyMarkdown={copyMarkdown}
      label={gt`Go to the response this replies to: ${{ label: record.label }}`}
      title={record.subagents?.map((subagent) => subagent.title).join(", ")}
      preview={flat(record.citation.text)}
      leading={leading}
      trailing={trailing}
    />
  );
}

/** The citation chip in the composer, with its comment editor. */
export function AssistantCitationChip({
  citation,
  // SCIENT-FORK:START — file quotes; a removable composer chip; a sent message's document quote.
  onRemove,
  sentMessage = false,
  // SCIENT-FORK:END
  commentEditor,
}: {
  // SCIENT-FORK:START — file quotes; a removable composer chip; a sent message's document quote.
  citation: ComposerCitation;
  onRemove?: () => void;
  sentMessage?: boolean;
  // SCIENT-FORK:END
  commentEditor?: {
    open: boolean;
    // SCIENT-FORK:START — the Markdown editor creates a citation from the same popover.
    mode?: "create" | "edit";
    // SCIENT-FORK:END
    sourceAnchor?: AssistantCitationSourceAnchor | undefined;
    onOpenChange: (open: boolean) => void;
    onCancel?: () => void;
    onSave: (comment: string) => boolean;
    onSaveAndSend?: (comment: string) => boolean;
    onDraftChange?: (comment: string) => void;
    onRestoreFocus?: () => void;
  };
}) {
  const gt = useGT();
  const view = useOwnerWindow();
  const sourceLinkProps = useCitationSourceLinkProps(citation);
  const commentInputRef = useRef<HTMLTextAreaElement>(null);
  const commentPopupRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const focusMovedToControlRef = useRef(false);
  const anchorName = `--citation-${useId()}`;
  const [scrolledSource, setScrolledSource] = useState<AssistantCitationSourceAnchor>();
  const [pencil, setPencil] = useState<{
    source: AssistantCitationSourceAnchor | null;
    contextElement: HTMLButtonElement;
    getBoundingClientRect: () => DOMRect;
  }>();
  const draftCommentRef = useRef<string | null>(null);
  const editorRef = useRef<AssistantCitationCommentEditorHandle>(null);
  const commentOpen = commentEditor?.open ?? false;
  const sourceAnchor = commentEditor?.sourceAnchor;
  const source = pencil ? pencil.source : sourceAnchor;
  const activeSourceAnchor = pencil ? undefined : (scrolledSource ?? sourceAnchor);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops the uncommitted comment draft held in a ref once the parent closes the comment editor
  useEffect(() => {
    if (!commentOpen) return;
    return () => {
      draftCommentRef.current = null;
      setScrolledSource(undefined);
      setPencil(undefined);
    };
  }, [commentOpen]);
  // SCIENT-FORK:START — the card can be moved off the text it covers.
  const draggableCard = useDraggableCard(commentPopupRef, commentOpen);
  // SCIENT-FORK:END
  // SCIENT-FORK:START — Scient's voice comment control owns dictation (scient/voice); T3's
  // dictation hand-off to its own speech hook does not apply.
  const settleDraftOnClose = (reason: string): boolean => {
    if (reason === "escape-key" && editorRef.current?.confirmDiscard()) return false;
    const dismissal = resolveAssistantCitationCommentDismissal({
      reason,
      draft: draftCommentRef.current,
      savedComment: citation.comment,
    });
    if (dismissal.kind === "commit") return commentEditor?.onSave(dismissal.comment) ?? true;
    return dismissal.kind !== "keep-open";
  };
  // SCIENT-FORK:END
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the cited DOM source while the comment editor is open and reacts when it disappears
  useEffect(() => {
    const trigger = triggerRef.current;
    if (!commentOpen || !trigger) return;
    const composer = trigger.closest("[data-composer-rich-text]");
    const fallback = {
      contextElement: trigger,
      getBoundingClientRect: () => {
        const rect = trigger.getBoundingClientRect();
        const box = composer?.getBoundingClientRect();
        if (box) rect.y = Math.min(Math.max(rect.y, box.top), box.bottom - rect.height);
        return rect;
      },
    };
    // SCIENT-FORK:START — only an assistant quote can reconnect to a timeline message.
    const assistantQuote = isDocumentCitation(citation) ? undefined : citation;
    if (!source) {
      if (!assistantQuote) return;
      // SCIENT-FORK:END
      const reconnect = () => {
        const anchor = findAssistantCitationSourceAnchor(view.document, assistantQuote);
        if (anchor || source === undefined) setPencil({ ...fallback, source: anchor });
      };
      reconnect();
      const timeline =
        view.document.querySelector(
          `[data-thread-find-key="${CSS.escape(scopedThreadKey(citation))}"]`,
        ) ??
        trigger.closest("[data-chat-canvas]")?.querySelector("[data-timeline-loading]")
          ?.parentElement;
      if (!timeline) return;
      const observer = new MutationObserver(reconnect);
      observer.observe(timeline, { childList: true, subtree: true });
      return () => observer.disconnect();
    }
    const { viewport, range, source: message } = source;
    const stopObserving = observeAssistantCitationCommentSource({
      anchor: source,
      anchorName,
      citation: assistantQuote,
      onUnavailable: () => setPencil({ ...fallback, source: null }),
    });
    // Base UI tracks the pencil's scroll parents. The quote moves independently in the timeline.
    let previous = range.getBoundingClientRect();
    const updatePosition = () => {
      const quote = range.getBoundingClientRect();
      if (source === sourceAnchor) {
        const rect = resolveCommentAnchorRect(source);
        const bounds = viewport.getBoundingClientRect();
        if (
          rect.bottom > bounds.top &&
          rect.top < bounds.bottom &&
          rect.right > bounds.left &&
          rect.left < bounds.right
        ) {
          // The click stays still when a code block scrolls underneath it.
          const moved = quote.left !== previous.left || quote.right !== previous.right;
          if (source.clickedAt && moved) {
            setScrolledSource({ ...source });
          }
          previous = quote;
          setPencil(undefined);
          return;
        }
      }
      const popup = commentPopupRef.current?.getBoundingClientRect();
      const bottom = fallback.getBoundingClientRect().top - 4;
      const overlaps = (rect: DOMRect) =>
        popup && rect.top < bottom && rect.bottom > bottom - popup.height;
      const reposition = overlaps(previous) || overlaps(quote);
      previous = quote;
      setPencil((current) => (current && !reposition ? current : { ...fallback, source }));
    };
    const content = message.closest(".legend-list-content-container");
    const stopResize = observeResize(content ? [message, content] : message, updatePosition);
    updatePosition();
    viewport.addEventListener("scroll", updatePosition, { capture: true, passive: true });
    return () => {
      viewport.removeEventListener("scroll", updatePosition, { capture: true });
      stopResize();
      stopObserving();
    };
  }, [anchorName, citation, commentOpen, source, sourceAnchor, view]);
  const popupAnchor = activeSourceAnchor
    ? {
        // Cite can sit in the margin outside the clipped text column.
        contextElement: activeSourceAnchor.clickedAt
          ? (activeSourceAnchor.source.closest("[data-timeline-root]") ?? activeSourceAnchor.source)
          : activeSourceAnchor.source,
        getBoundingClientRect: () => resolveCommentAnchorRect(activeSourceAnchor),
      }
    : pencil;
  // SCIENT-FORK:START — file and PDF quotes label, copy and link to their document.
  const label = composerCitationLabel(citation);
  const documentQuote = isDocumentCitation(citation);
  const sourceName = isBrowserCitation(citation)
    ? citation.source
    : isFileCitation(citation)
      ? citation.path
      : isPdfCitation(citation)
        ? pdfCitationDocumentLabel(citation)
        : isComputeCitation(citation)
          ? computeCitationPlaceLabel(citation)
          : isOfficeCitation(citation)
            ? officeCitationPlaceLabel(citation)
            : null;
  const viewCitedLabel =
    sourceName === null
      ? gt`View cited assistant text: ${{ label }}`
      : gt`View cited ${{ source: sourceName }}: ${{ label }}`;
  // SCIENT-FORK:END
  const composerSourceLink = (
    <Link
      {...sourceLinkProps}
      className="inline-flex min-w-0 items-center gap-[0.2em] self-baseline text-inherit no-underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-current rounded-sm"
      // SCIENT-FORK:START — a file or PDF quote names its document.
      aria-label={viewCitedLabel}
      // SCIENT-FORK:END
    >
      <QuoteIcon aria-hidden="true" />
      <ContextChipLabel className="max-w-[16em]" dir={textDirection(label)}>
        {label}
      </ContextChipLabel>
    </Link>
  );
  // SCIENT-FORK:START — in a sent message, a document quote is a link chip with a hover card.
  const chatSourceLink = (
    <Link
      {...sourceLinkProps}
      className="inline-flex h-full min-w-0 items-center gap-[0.33em] rounded-sm text-inherit no-underline hover:bg-(--context-chip-accent)/17 focus-visible:outline-2 focus-visible:outline-foreground"
      aria-label={viewCitedLabel}
    >
      <QuoteIcon aria-hidden="true" />
      <ContextChipLabel className="max-w-[16em]">{label}</ContextChipLabel>
    </Link>
  );
  const documentSourceLink = sentMessage ? chatSourceLink : composerSourceLink;
  // SCIENT-FORK:END
  return (
    <ContextChip
      kind="citation"
      contentEditable={false}
      // SCIENT-FORK:START — a file quote is marked as one and shows its hover card.
      data-assistant-citation-chip={documentQuote ? undefined : "true"}
      data-browser-citation-chip={isBrowserCitation(citation) ? "true" : undefined}
      data-file-citation-chip={isFileCitation(citation) ? "true" : undefined}
      data-pdf-citation-chip={isPdfCitation(citation) ? "true" : undefined}
      data-compute-citation-chip={isComputeCitation(citation) ? "true" : undefined}
      data-markdown-copy={serializeComposerCitation(citation)}
    >
      {isBrowserCitation(citation) ? (
        <BrowserCitationHoverCard citation={citation} trigger={documentSourceLink} />
      ) : isFileCitation(citation) ? (
        <FileCitationHoverCard citation={citation} trigger={documentSourceLink} />
      ) : isPdfCitation(citation) ? (
        <PdfCitationHoverCard citation={citation} trigger={documentSourceLink} />
      ) : isComputeCitation(citation) ? (
        <ComputeCitationHoverCard citation={citation} trigger={documentSourceLink} />
      ) : isOfficeCitation(citation) ? (
        <OfficeCitationHoverCard citation={citation} trigger={documentSourceLink} />
      ) : (
        composerSourceLink
      )}
      {/* SCIENT-FORK:END */}
      {commentEditor ? (
        <Popover
          open={commentEditor.open}
          onOpenChange={(open, eventDetails) => {
            if (
              !open &&
              eventDetails.reason === "escape-key" &&
              (eventDetails.event.repeat ||
                eventDetails.event.metaKey ||
                eventDetails.event.ctrlKey ||
                eventDetails.event.altKey ||
                eventDetails.event.shiftKey)
            ) {
              eventDetails.cancel();
              return;
            }
            if (!open && !settleDraftOnClose(eventDetails.reason)) {
              eventDetails.cancel();
              return;
            }
            // The popup closes during focusout, while the document's active element is still the body.
            const focusTarget =
              eventDetails.reason === "focus-out" && "relatedTarget" in eventDetails.event
                ? eventDetails.event.relatedTarget
                : null;
            focusMovedToControlRef.current =
              isHTMLElementOfAnyWindow(focusTarget) && focusTarget.tabIndex >= 0;
            commentEditor.onOpenChange(open);
          }}
        >
          <PopoverTrigger
            ref={triggerRef}
            aria-label={citation.comment ? gt`Edit citation comment` : gt`Add comment to citation`}
            data-citation-comment-trigger="true"
            render={<ContextChipAction />}
          >
            <PencilIcon aria-hidden="true" />
          </PopoverTrigger>
          {commentEditor.open ? (
            <PopoverPopup
              // The editor stays mounted while its voice setup dialog replaces the popover.
              keepMounted
              {...composerFloatingLayerProps}
              // SCIENT-FORK:START — the editor's writing menu stays with its selection.
              data-writing-menu-owner={activeSourceAnchor?.selectionOwnerId}
              // SCIENT-FORK:END
              side={activeSourceAnchor && !activeSourceAnchor.clickedAt ? "bottom" : "top"}
              align="end"
              alignOffset={
                activeSourceAnchor?.clickedAt
                  ? () => -(saveOffset(commentPopupRef.current)?.x ?? 0)
                  : undefined
              }
              sideOffset={({ side, align, positioner }) => {
                if (!source || !popupAnchor || (side !== "top" && side !== "bottom")) return 4;
                const quote = source.range.getBoundingClientRect();
                // Leave the 4px gap and Base UI's 6px collision padding on the preferred side.
                const needed = positioner.height + 10;
                // A quote can fill the window. Keep the editor usable if neither side fits.
                if (Math.max(quote.top, view.innerHeight - quote.bottom) < needed) return 4;
                const anchor = popupAnchor.getBoundingClientRect();
                if (!activeSourceAnchor) {
                  if (side !== "top") return 4;
                  const viewport = source.viewport.getBoundingClientRect();
                  const right =
                    align === "start"
                      ? Math.min(anchor.left + positioner.width, view.innerWidth - 5)
                      : Math.max(anchor.right, positioner.width + 5);
                  if (
                    quote.bottom <= Math.max(viewport.top, anchor.top - positioner.height - 4) ||
                    quote.top >= Math.min(viewport.bottom, anchor.top - 4) ||
                    quote.left >= right ||
                    quote.right <= right - positioner.width
                  )
                    return 4;
                  return quote.top >= needed
                    ? anchor.top - quote.top + 4
                    : anchor.top - quote.bottom - positioner.height - 4;
                }
                if (side === "bottom") return Math.max(4, quote.bottom - anchor.bottom + 4);
                const clearance = anchor.top - quote.top + 4;
                const offset = source.clickedAt && saveOffset(commentPopupRef.current);
                if (!offset) return Math.max(4, clearance);
                // If the popup would shift sideways, keep the entire row clear of the pointer.
                const right = anchor.right + offset.x;
                const left = right - positioner.width;
                const shifts = right > view.innerWidth - 8 || left < 8;
                const top = anchor.top + offset.y - positioner.height;
                if (
                  !shifts &&
                  (quote.right + 4 <= left || quote.left >= right + 4 || quote.bottom + 4 <= top)
                )
                  return -offset.y;
                return Math.max(shifts ? 4 : -offset.y, clearance);
              }}
              anchor={popupAnchor}
              scrollAnchor={
                activeSourceAnchor && { element: activeSourceAnchor.source, name: anchorName }
              }
              initialFocus={() => {
                const input = commentInputRef.current;
                if (input) {
                  input.focus({ preventScroll: true });
                  input.setSelectionRange(input.value.length, input.value.length);
                  // Moving the caret doesn't scroll a long comment to it.
                  input.scrollTop = input.scrollHeight;
                }
                return false;
              }}
              finalFocus={
                commentEditor.onRestoreFocus
                  ? () => {
                      const focusMovedToControl = focusMovedToControlRef.current;
                      focusMovedToControlRef.current = false;
                      if (focusMovedToControl) return false;
                      const { activeElement, body } = view.document;
                      if (
                        activeElement === body ||
                        (activeElement !== null && commentPopupRef.current?.contains(activeElement))
                      ) {
                        commentEditor.onRestoreFocus?.();
                      }
                      return false;
                    }
                  : undefined
              }
              ref={commentPopupRef}
              // SCIENT-FORK:START — the Markdown editor creates a citation from the same popover.
              aria-label={
                commentEditor.mode === "create"
                  ? gt`Add citation to chat`
                  : gt`Edit citation comment`
              }
              // SCIENT-FORK:END
              width="md"
              padding="compact"
              onPointerDown={(event) => event.stopPropagation()}
              // SCIENT-FORK:START — moved by its grip.
              style={draggableCard.style}
              // SCIENT-FORK:END
            >
              {/* SCIENT-FORK:START — the grip that moves the card. */}
              {draggableCard.handle}
              {/* SCIENT-FORK:END */}
              <AssistantCitationCommentEditor
                // SCIENT-FORK:START — file quotes; the editor's create mode.
                key={serializeComposerCitation(citation)}
                citation={citation}
                {...(commentEditor.mode ? { mode: commentEditor.mode } : {})}
                // SCIENT-FORK:END
                inputRef={commentInputRef}
                editorRef={editorRef}
                onDraftChange={(comment) => {
                  draftCommentRef.current = comment;
                  commentEditor.onDraftChange?.(comment);
                }}
                onSubmit={(comment) => {
                  if (!commentEditor.onSave(comment)) return false;
                  commentEditor.onOpenChange(false);
                  return true;
                }}
                {...(commentEditor.onSaveAndSend
                  ? {
                      onSubmitAndSend: (comment: string) => {
                        if (!commentEditor.onSaveAndSend?.(comment)) return false;
                        commentEditor.onOpenChange(false);
                        return true;
                      },
                    }
                  : {})}
                onCancel={() => {
                  if (commentEditor.onCancel) {
                    commentEditor.onCancel();
                  } else {
                    commentEditor.onOpenChange(false);
                  }
                }}
              />
            </PopoverPopup>
          ) : null}
        </Popover>
      ) : null}
      {/* SCIENT-FORK:START — a composer chip can be removed. */}
      {onRemove ? (
        <ContextChipAction
          onClick={onRemove}
          aria-label={
            isBrowserCitation(citation)
              ? gt`Remove browser citation`
              : isPdfCitation(citation)
                ? gt`Remove PDF citation`
                : isComputeCitation(citation)
                  ? gt`Remove Compute citation`
                  : isOfficeCitation(citation)
                    ? gt`Remove Office citation`
                    : isFileCitation(citation)
                      ? gt`Remove file citation`
                      : gt`Remove assistant citation`
          }
        >
          <XIcon aria-hidden="true" className="size-[0.85em]" />
        </ContextChipAction>
      ) : null}
      {/* SCIENT-FORK:END */}
    </ContextChip>
  );
}
