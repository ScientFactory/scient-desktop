import { ASSISTANT_CITATION_MAX_TEXT_LENGTH } from "@t3tools/contracts/assistantCitations";
import type {
  OfficeCellsCitation,
  OfficeCitation,
  OfficeRowsCitation,
} from "@t3tools/contracts/fileCitations";
import { useGT } from "gt-react";
import {
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";

import { usePortalContainer } from "~/components/ui/portal-container";
import { useOwnerWindow } from "~/lib/ownerWindow";
import {
  resolveSelectionToolbarMaxWidth,
  resolveSelectionToolbarPosition,
} from "~/lib/selectionActions";
import { CitationActionBar } from "../chat/CitationActionBar";
import { SideChatCitationContext, type CitationDestination } from "../chat/sideChatCitation";
import { useOfficeCite } from "./officeQuote";

/** Where quoted cells are in their file: a sheet's range, or a data table's rows and columns. */
export type CellsPlace =
  | Pick<OfficeCellsCitation, "unit" | "sheet" | "range">
  | Pick<OfficeRowsCitation, "unit" | "sheet" | "rows" | "columns" | "view">;

/** Cells a grid offers to quote: which they are, where they show, and how to read them. */
export interface CellQuotable {
  readonly place: CellsPlace;
  /** How many cells, so a selection too large to quote is not read. */
  readonly count: number;
  readonly scroller: HTMLElement;
  /** Where the selection shows now, in the window; null before it is drawn or once scrolled away. */
  readonly rect: () => DOMRect | null;
  /** Calls `drawn` each time the grid draws the selection anew, as it scrolls; returns a stop. */
  readonly watch: (drawn: () => void) => () => void;
  /** Where the pointer let go; null for the keyboard, which lines up with the selection. */
  readonly anchorLeft: number | null;
  /** The cells as the quote gives them: a line per row, a tab between columns. */
  readonly text: (signal: AbortSignal) => Promise<string>;
}

/** "Ask in chat" for the cells selected in a grid, which are not text the page can select. */
export function CellQuoteActions(props: {
  readonly quotable: CellQuotable | null;
  readonly onDismiss: () => void;
}) {
  const { quotable } = props;
  const office = useOfficeCite();
  const sideChatOffered = use(SideChatCitationContext) !== null;
  const gt = useGT();
  const view = useOwnerWindow();
  const portalContainer = usePortalContainer();
  const barRef = useRef<HTMLDivElement>(null);
  const [read, setRead] = useState<{ quotable: CellQuotable; text: string } | null>(null);
  const [, setMoved] = useState(0);
  const text = read !== null && read.quotable === quotable ? read.text : null;
  const offered = office !== null;
  // Each cell takes at least a tab or a line break, so past this many cells no quote fits.
  const tooMany = quotable !== null && quotable.count > ASSISTANT_CITATION_MAX_TEXT_LENGTH;
  const dismiss = useEffectEvent(() => props.onDismiss());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the selected cells from their source and cancels the read when the selection changes
  useEffect(() => {
    if (!quotable || !offered || tooMany) return;
    const controller = new AbortController();
    void quotable.text(controller.signal).then(
      (cells) => {
        if (!controller.signal.aborted) setRead({ quotable, text: cells });
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [quotable, offered, tooMany]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the grid as it draws the selection, dismisses on a press elsewhere, and lets Tab reach the actions
  useEffect(() => {
    if (!quotable) return;
    const stopWatching = quotable.watch(() => setMoved((moves) => moves + 1));
    const pressed = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target && (barRef.current?.contains(target) || quotable.scroller.contains(target)))
        return;
      dismiss();
    };
    const tab = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey)
        return;
      const action = barRef.current?.querySelector<HTMLButtonElement>("button:enabled");
      if (!action) return;
      event.preventDefault();
      action.focus({ preventScroll: true });
    };
    quotable.scroller.addEventListener("keydown", tab);
    view.document.addEventListener("pointerdown", pressed, true);
    return () => {
      stopWatching();
      quotable.scroller.removeEventListener("keydown", tab);
      view.document.removeEventListener("pointerdown", pressed, true);
    };
  }, [quotable, view]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the bar's DOM node and places it beside the selection before paint
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar || !quotable) return;
    const rect = quotable.rect();
    bar.style.visibility = rect ? "" : "hidden";
    if (!rect) return;
    const bounds = quotable.scroller.getBoundingClientRect();
    const viewport = { width: view.innerWidth, height: view.innerHeight };
    bar.style.left = "0px";
    bar.style.maxWidth = `${resolveSelectionToolbarMaxWidth({ bounds, viewport })}px`;
    const position = resolveSelectionToolbarPosition({
      bounds,
      viewport,
      selection: { top: rect.top, bottom: rect.bottom },
      anchorLeft: quotable.anchorLeft ?? rect.left,
      size: { width: bar.offsetWidth, height: bar.offsetHeight },
    });
    bar.style.left = `${position.x}px`;
    bar.style.top = `${position.y}px`;
  });

  if (office === null || !quotable) return null;
  if (!tooMany && (text === null || !text.trim())) return null;
  const tooLong = tooMany || text === null || text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH;
  const ask = (destination: CitationDestination) => {
    if (tooLong) return;
    const { file } = office;
    const quote = {
      kind: "office",
      version: 1,
      environmentId: file.citeThread.environmentId,
      threadId: file.citeThread.threadId,
      text,
    } as const;
    const { place, scroller } = quotable;
    // A data table shows only workspace files; an attachment's cells are a sheet's.
    const citation: OfficeCitation | null =
      "attachment" in file
        ? place.unit === "cells"
          ? { ...quote, ...place, attachment: file.attachment }
          : null
        : { ...quote, ...place, cwd: file.cwd, path: file.path };
    if (citation === null) return;
    const range = scroller.ownerDocument.createRange();
    range.selectNodeContents(scroller);
    const anchor = {
      source: scroller,
      range,
      viewport: scroller,
      resolveRects: () => {
        const rect = quotable.rect();
        return rect ? [rect] : [];
      },
    };
    if (office.cite(citation, anchor, destination)) props.onDismiss();
  };
  const dismissOnEscape = (event: ReactKeyboardEvent<HTMLElement>) => {
    event.stopPropagation();
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      quotable.scroller.focus({ preventScroll: true });
      props.onDismiss();
    }
  };
  return createPortal(
    <CitationActionBar
      ref={barRef}
      // Placed before paint by the layout effect above.
      style={{}}
      {...(tooLong
        ? {
            label: gt`Select fewer cells`,
            accessibleLabel: gt`Too many cells to cite`,
            disabled: true,
          }
        : {})}
      onAskInChat={() => ask("chat")}
      onAskInSideChat={sideChatOffered && !tooLong ? () => ask("side-chat") : undefined}
      onKeyDown={dismissOnEscape}
    />,
    portalContainer ?? document.body,
  );
}
