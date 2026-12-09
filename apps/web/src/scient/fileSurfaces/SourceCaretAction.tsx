import { use, useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  assistantCitationSourceRects,
  type AssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import { isSelectionRectVisible, observeSelectionActions } from "~/lib/selectionActions";
import { CitationActionBar } from "../chat/CitationActionBar";
import { SideChatCitationContext, type CitationDestination } from "../chat/sideChatCitation";

interface CaretQuote<T> {
  readonly citation: T;
  readonly sourceAnchor: AssistantCitationSourceAnchor;
}

const EDGE_GAP = 4;

const allowEditorClick = () => true;

function visibleRows(anchor: AssistantCitationSourceAnchor, viewport: HTMLElement) {
  const bounds = viewport.getBoundingClientRect();
  return assistantCitationSourceRects(anchor).filter((row) =>
    isSelectionRectVisible(row, [bounds]),
  );
}

/**
 * Ask in chat for the block a clicked caret stands for, such as a `# %%` cell. Like a selection's
 * action it opens where the pointer is, but it leaves at the first key, which stays the editor's.
 */
export function SourceCaretAction<T>(props: {
  readonly viewport: HTMLElement | null;
  readonly capture: () => CaretQuote<T> | null;
  readonly onCite: (
    citation: T,
    anchor: AssistantCitationSourceAnchor,
    destination: CitationDestination,
  ) => boolean;
}) {
  const { viewport, capture } = props;
  const sideChatOffered = use(SideChatCitationContext) !== null;
  const [offer, setOffer] = useState<
    (CaretQuote<T> & { readonly left: number; readonly top: number }) | null
  >(null);
  const place = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows clicks and keys in the editor, which report nothing to React.
  useEffect(() => {
    if (viewport === null) return;
    const clear = () => setOffer(null);
    // The action opens where the click that placed the caret was released.
    const view = viewport.ownerDocument.defaultView!;
    let pointer: { readonly x: number; readonly y: number } | null = null;
    const trackPointer = (event: MouseEvent) => {
      pointer = { x: event.clientX, y: event.clientY };
    };
    view.addEventListener("mouseup", trackPointer, true);
    const actions = observeSelectionActions({
      element: viewport,
      getActionElement: () => place.current,
      allowPreventedSelectionStart: allowEditorClick,
      onSelection: () => {
        const at = pointer;
        const captured = at === null ? null : capture();
        if (at === null || captured === null) {
          clear();
          return;
        }
        const bounds = viewport.getBoundingClientRect();
        setOffer({
          citation: captured.citation,
          // The comment box opens at the last row, which in a tall block may be out of view.
          sourceAnchor: {
            ...captured.sourceAnchor,
            resolveRects: () => visibleRows(captured.sourceAnchor, viewport),
          },
          left: at.x - bounds.left,
          top: at.y - bounds.top,
        });
      },
      onDismiss: clear,
    });
    const leave = () => {
      actions.cancel();
      clear();
    };
    // The window sees a key first: the file surface stops Escape at the document.
    window.addEventListener("keydown", leave, true);
    return () => {
      window.removeEventListener("keydown", leave, true);
      view.removeEventListener("mouseup", trackPointer, true);
      actions.dispose();
    };
  }, [capture, viewport]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the action and keeps it inside the surface before paint.
  useLayoutEffect(() => {
    const element = place.current;
    if (element === null || viewport === null || offer === null) return;
    const room = (size: number, own: number) => size - own - EDGE_GAP;
    element.style.left = `${Math.min(offer.left, room(viewport.clientWidth, element.offsetWidth))}px`;
    element.style.top = `${Math.min(offer.top, room(viewport.clientHeight, element.offsetHeight))}px`;
  }, [offer, viewport]);
  if (offer === null) return null;
  const ask = (destination: CitationDestination) => {
    if (props.onCite(offer.citation, offer.sourceAnchor, destination)) setOffer(null);
  };
  return (
    // The delay keeps it out of a double-click, and its rounded corner sits at the pointer, so that
    // double-click's second press still reaches the editor.
    <CitationActionBar
      ref={place}
      className="absolute z-10 transition-opacity delay-200 duration-100 starting:opacity-0"
      style={{ left: offer.left, top: offer.top }}
      onAskInChat={() => ask("chat")}
      onAskInSideChat={sideChatOffered ? () => ask("side-chat") : undefined}
      onKeyDown={(event) => event.stopPropagation()}
    />
  );
}
