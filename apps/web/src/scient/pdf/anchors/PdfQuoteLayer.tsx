import { msg, useMessages } from "gt-react";
import type { PdfSourceDescriptor, PdfTarget } from "@scientfactory/document-artifacts";
import type { PdfCitation } from "@t3tools/contracts/fileCitations";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { pdfCitationFits } from "@t3tools/shared/pdfCitations";
import {
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import { toastManager } from "~/components/ui/toast";
import { useStableCallback } from "~/hooks/useStableCallback";
import type { MessageResolver } from "~/i18n/messages";
import { useComposerHandleContext } from "~/composerHandleContext";
import { PdfAnnotationActionsContext } from "~/scient/annotations/PdfAnnotationLayer";
import { CitationActionBar } from "~/scient/chat/CitationActionBar";
import { SideChatCitationContext } from "~/scient/chat/sideChatCitation";
import {
  observeSelectionActions,
  resolveSelectionToolbarMaxWidth,
  resolveSelectionToolbarPosition,
  type SelectionPoint,
} from "~/lib/selectionActions";

import type { ScientPdfRuntime } from "../pdfRuntime";
import {
  locatePdfQuote,
  paintPdfQuote,
  showPdfPage,
  type PdfRevealOutcome,
} from "./pdfQuoteReveal";
import { takePdfReveal, useOwnedPdfReveal } from "./pdfRevealRequests";
import { PDF_SELECTION_REFUSAL_COPY, readPdfTextSelection } from "./pdfTextLayer";
import { pdfDocumentIdentity, pdfDocumentMaterial, pdfTextTarget } from "./pdfTextTarget";
import { pdfPageForLabel, type PdfPageLabelMatch } from "./pdfPageLabel";

type Captured =
  | {
      readonly target: PdfTarget;
      /** Null when the selection cannot be asked about here; it can still be annotated. */
      readonly citation: PdfCitation | null;
      readonly range: Range;
    }
  | { readonly refusal: string; readonly range: Range };

/**
 * Quotes inside a PDF reader: "Ask in chat" for a text selection, and the
 * highlight a quote chip asks for. Mounted once per reader, beside the pages.
 */
export function PdfQuoteLayer(props: {
  /** The reader's stable presentation mount; pages live inside it. */
  readonly container: HTMLElement | null;
  readonly runtimeRef: RefObject<ScientPdfRuntime | null>;
  /** The document actually painted, not the one being requested. */
  readonly presentedSource: PdfSourceDescriptor | null;
  /** The document a pending quote must name to be shown here. */
  readonly revealKey: string;
  /** The reader's claim on pending reveals (`usePdfRevealClaim`, held by its outer shell). */
  readonly revealOwner: object;
  /** The painted presentation is the requested one and is ready. */
  readonly ready: boolean;
  /** The conversation a quote belongs to; without it there is no Ask in chat. */
  readonly citeThread?: ScopedThreadRef | undefined;
}) {
  const annotate = use(PdfAnnotationActionsContext);
  return (
    <>
      <PdfQuoteReveal {...props} />
      {(props.citeThread || annotate) && props.presentedSource ? (
        <PdfAskInChat {...props} citeThread={props.citeThread} source={props.presentedSource} />
      ) : null}
    </>
  );
}

function outcomeNotice(
  outcome: PdfRevealOutcome,
  m: MessageResolver,
): { title: string; description: string } | null {
  switch (outcome._tag) {
    case "Exact":
      return null;
    case "Relocated":
      return {
        title: m(msg("Quote found by its text")),
        description: m(
          msg("Its saved place did not match this PDF, so Scient searched for the words."),
        ),
      };
    case "Ambiguous":
      return {
        title: m(msg("The quoted text appears more than once")),
        description: m(msg`Showing page ${{ page: outcome.page }}, where it was quoted.`),
      };
    case "NotFound":
      return {
        title: m(msg("Couldn't find the quoted text")),
        description: m(
          msg`This PDF may have changed. Showing page ${{ page: outcome.page }}, where it was quoted.`,
        ),
      };
    case "Incomplete":
      return {
        title: m(msg("Couldn't search the whole PDF in time")),
        description: m(msg`Showing page ${{ page: outcome.page }}, where it was quoted.`),
      };
  }
}

function pageNotice(
  label: string,
  match: PdfPageLabelMatch,
  m: MessageResolver,
): { title: string; description?: string } | null {
  switch (match._tag) {
    case "Found":
      return null;
    case "Repeated":
      return {
        title: m(msg`More than one page is numbered ${{ label }}`),
        description: m(msg`Showing the first, page ${{ page: match.page }} of the PDF.`),
      };
    case "Missing":
      return { title: m(msg`This PDF has no page ${{ label }}`) };
  }
}

function PdfQuoteReveal(props: {
  readonly container: HTMLElement | null;
  readonly runtimeRef: RefObject<ScientPdfRuntime | null>;
  readonly revealKey: string;
  readonly revealOwner: object;
  readonly ready: boolean;
}) {
  const { container, ready, revealKey, runtimeRef } = props;
  const { revealOwner: owner } = props;
  // Only a request this reader's shell has claimed is shown here.
  const request = useOwnedPdfReveal(revealKey, owner);
  const clearHighlight = useRef<(() => void) | null>(null);
  const m = useMessages();
  // A language switch does not locate the quote again; the notice reads the current language.
  const readMessages = useStableCallback(() => m);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- locates and paints the requested quote highlight in the container, aborting on cleanup
  useEffect(() => {
    if (!request || !ready || !container) return;
    const runtime = runtimeRef.current;
    if (!runtime) return;
    const controller = new AbortController();
    if ("pageLabel" in request) {
      const { pageLabel } = request;
      void runtime.document.getPageLabels().then(
        (labels) => {
          if (controller.signal.aborted || !takePdfReveal(revealKey, request.id)) return;
          const match = pdfPageForLabel(pageLabel, labels, runtime.document.numPages);
          if (match._tag !== "Missing") showPdfPage(runtime, match.page);
          const notice = pageNotice(pageLabel, match, readMessages());
          if (notice) toastManager.add({ type: "info", ...notice });
        },
        () => {
          if (controller.signal.aborted || !takePdfReveal(revealKey, request.id)) return;
          toastManager.add({
            type: "error",
            title: readMessages()(msg`Couldn't go to page ${{ pageLabel }}`),
          });
        },
      );
      return () => controller.abort();
    }
    void locatePdfQuote(runtime, request.target, controller.signal).then(
      ({ outcome, highlight }) => {
        if (controller.signal.aborted || !takePdfReveal(revealKey, request.id)) return;
        clearHighlight.current?.();
        clearHighlight.current = highlight ? paintPdfQuote(runtime, highlight, container) : null;
        if (!highlight && outcome._tag !== "Exact" && outcome._tag !== "Relocated") {
          showPdfPage(runtime, outcome.page);
        }
        const notice = outcomeNotice(outcome, readMessages());
        if (notice) toastManager.add({ type: "info", ...notice });
      },
      () => {
        if (controller.signal.aborted || !takePdfReveal(revealKey, request.id)) return;
        toastManager.add({
          type: "error",
          title: readMessages()(msg("Couldn't show the quote in this PDF")),
        });
      },
    );
    return () => controller.abort();
  }, [container, ready, request, revealKey, runtimeRef, readMessages]);

  // The highlight belongs to one document and lasts until the reader is used.
  const highlightedKey = useRef(revealKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the painted quote highlight when the reveal request changes
  useEffect(() => {
    if (highlightedKey.current === revealKey) return;
    highlightedKey.current = revealKey;
    clearHighlight.current?.();
    clearHighlight.current = null;
  }, [revealKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the painted quote highlight on pointerdown via a container listener
  useEffect(() => {
    if (!container) return;
    const clear = () => {
      clearHighlight.current?.();
      clearHighlight.current = null;
    };
    container.addEventListener("pointerdown", clear);
    return () => {
      container.removeEventListener("pointerdown", clear);
      clear();
    };
  }, [container]);
  return null;
}

function PdfAskInChat(props: {
  readonly container: HTMLElement | null;
  readonly runtimeRef: RefObject<ScientPdfRuntime | null>;
  readonly source: PdfSourceDescriptor;
  readonly ready: boolean;
  readonly citeThread: ScopedThreadRef | undefined;
}) {
  const composerRef = useComposerHandleContext();
  const citeInSideChat = use(SideChatCitationContext);
  const annotate = use(PdfAnnotationActionsContext);
  const [shown, setShown] = useState<
    | (Captured & {
        placement: Pick<
          Parameters<typeof resolveSelectionToolbarPosition>[0],
          "bounds" | "selection" | "anchorLeft"
        >;
      })
    | null
  >(null);
  const buttonRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<ReturnType<typeof observeSelectionActions> | null>(null);
  const { container, ready, runtimeRef, source, citeThread } = props;
  const identity = pdfDocumentIdentity(source);
  const askable = composerRef !== null && identity !== null && citeThread !== undefined;
  const citable = askable || (annotate !== null && identity !== null);

  const capture = (): Captured | null => {
    const runtime = runtimeRef.current;
    const selection = document.getSelection();
    if (!runtime || !ready || !identity) return null;
    const read = readPdfTextSelection(runtime, selection);
    if (read._tag === "Empty") return null;
    const range = selection!.getRangeAt(0);
    if (read._tag === "Refused") return { refusal: PDF_SELECTION_REFUSAL_COPY[read.reason], range };
    const built = pdfTextTarget({
      document: identity,
      material: pdfDocumentMaterial(source),
      pages: read.pages,
    });
    if (built._tag === "Refused") {
      return { refusal: PDF_SELECTION_REFUSAL_COPY[built.reason], range };
    }
    const citation: PdfCitation | null =
      askable && citeThread
        ? {
            kind: "pdf",
            version: 1,
            environmentId: citeThread.environmentId,
            threadId: citeThread.threadId,
            target: built.target,
          }
        : null;
    if (citation === null || pdfCitationFits(citation)) {
      return { target: built.target, citation, range };
    }
    return annotate
      ? { target: built.target, citation: null, range }
      : { refusal: PDF_SELECTION_REFUSAL_COPY["selection-too-large"], range };
  };
  const captureRef = useRef(capture);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps captureRef holding the latest selection capture
  useLayoutEffect(() => {
    captureRef.current = capture;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes text selection in the container and document keydown/selectionchange listeners to place the quote action
  useEffect(() => {
    if (!container || !citable) return;
    const clear = () => setShown(null);
    const update = (release: SelectionPoint | null) => {
      const captured = captureRef.current();
      if (!captured) {
        clear();
        return;
      }
      const rects = [...captured.range.getClientRects()].filter((rect) => rect.width > 0);
      const last = rects.at(-1) ?? captured.range.getBoundingClientRect();
      const bounds = container.getBoundingClientRect();
      if (last.bottom < bounds.top || last.top > bounds.bottom) {
        clear();
        return;
      }
      const lines = rects.length > 0 ? rects : [last];
      const startElement =
        captured.range.startContainer instanceof Element
          ? captured.range.startContainer
          : captured.range.startContainer.parentElement;
      setShown({
        ...captured,
        placement: {
          bounds,
          selection: {
            top: Math.min(...lines.map((line) => line.top)),
            bottom: Math.max(...lines.map((line) => line.bottom)),
          },
          // Where the mouse let go; a keyboard selection uses the page's own edge.
          anchorLeft:
            release?.x ??
            (startElement?.closest(".page") ?? container).getBoundingClientRect().left,
        },
      });
    };
    const actions = observeSelectionActions({
      element: container,
      getActionElement: () => buttonRef.current,
      onSelection: update,
      onDismiss: clear,
    });
    actionsRef.current = actions;
    // Tab from the selection reaches the action, as in every other surface.
    const focusAction = (event: KeyboardEvent) => {
      const button = buttonRef.current;
      if (
        event.key !== "Tab" ||
        event.shiftKey ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.isComposing ||
        event.defaultPrevented ||
        !button ||
        button.contains(event.target as Node)
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      button.querySelector("button")?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", focusAction, true);
    document.addEventListener("selectionchange", actions.selectionChanged);
    return () => {
      document.removeEventListener("keydown", focusAction, true);
      document.removeEventListener("selectionchange", actions.selectionChanged);
      actions.dispose();
      actionsRef.current = null;
      setShown(null);
    };
  }, [citable, container]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the quote-action DOM node and places it beside the selection before paint; its size follows the actions shown
  useLayoutEffect(() => {
    const button = buttonRef.current;
    if (!button || !shown) return;
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    // Set before measuring: an earlier position near the right edge would narrow the bar.
    button.style.left = "0px";
    button.style.maxWidth = `${resolveSelectionToolbarMaxWidth({ bounds: shown.placement.bounds, viewport })}px`;
    const position = resolveSelectionToolbarPosition({
      ...shown.placement,
      size: { width: button.offsetWidth, height: button.offsetHeight },
      viewport,
    });
    button.style.left = `${position.x}px`;
    button.style.top = `${position.y}px`;
  });

  if (!shown || !citable) return null;
  const dismiss = () => {
    actionsRef.current?.cancel();
    setShown(null);
  };
  const refusal = "refusal" in shown ? shown.refusal : null;
  const dismissOnEscape = (event: ReactKeyboardEvent<HTMLElement>) => {
    event.stopPropagation();
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      dismiss();
    }
  };
  const askInSideChat = () => {
    if (!("citation" in shown) || !shown.citation) return;
    citeInSideChat?.(shown.citation);
    window.getSelection()?.removeAllRanges();
    dismiss();
  };
  const ask = () => {
    if (!("citation" in shown) || !shown.citation || !container) return;
    const inserted =
      composerRef?.current?.citeText(shown.citation, {
        source: container,
        range: shown.range,
        viewport: container,
        // Other pages rendering are not this quote changing: the range stands
        // while its own text is still on the page.
        resolveRange: () =>
          shown.range.startContainer.isConnected &&
          shown.range.endContainer.isConnected &&
          !shown.range.collapsed
            ? shown.range
            : null,
      }) ?? false;
    if (!inserted) return;
    window.getSelection()?.removeAllRanges();
    dismiss();
  };
  const target = "target" in shown ? shown.target : null;
  const canAsk = refusal !== null || ("citation" in shown && shown.citation !== null);
  const annotateWith = (action: "highlight" | "note") => () => {
    if (!annotate || !target) return;
    if (action === "highlight") annotate.highlight(target);
    else annotate.note(target, DOMRect.fromRect(shown.range.getBoundingClientRect()));
    window.getSelection()?.removeAllRanges();
    dismiss();
  };
  return createPortal(
    <CitationActionBar
      ref={buttonRef}
      pdf
      // Placed before paint by the layout effect above.
      style={{}}
      {...(refusal === null ? {} : { label: refusal, refused: true })}
      onAskInChat={canAsk ? ask : undefined}
      onAskInSideChat={
        citeInSideChat && refusal === null && "citation" in shown && shown.citation
          ? askInSideChat
          : undefined
      }
      onHighlight={annotate && target ? annotateWith("highlight") : undefined}
      onNote={annotate && target ? annotateWith("note") : undefined}
      onKeyDown={dismissOnEscape}
    />,
    document.body,
  );
}
