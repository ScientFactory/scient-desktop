import { Selection, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

import { isMacPlatform } from "~/lib/utils";

import { anchorLatexReadingLine } from "./latexReadingAnchor";

/**
 * The platform's go-to-document-start/end chord: Control+Home/End off a Mac, Command+Up/Down on
 * one, with Shift to extend. Other keys, including Home/End alone, keep their native meaning.
 */
export function latexDocumentBoundaryKey(
  event: Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey">,
  platform = navigator.platform,
): "start" | "end" | null {
  if (event.altKey) return null;
  if (isMacPlatform(platform)) {
    if (!event.metaKey || event.ctrlKey) return null;
    return event.key === "ArrowUp" ? "start" : event.key === "ArrowDown" ? "end" : null;
  }
  if (!event.ctrlKey || event.metaKey) return null;
  return event.key === "Home" ? "start" : event.key === "End" ? "end" : null;
}

/** The margin ProseMirror keeps when it scrolls the caret into view. */
const CARET_MARGIN = 5;

/**
 * The viewport top where a boundary move holds the caret's line: where it is when fully shown,
 * else the nearest that shows it whole. During layout the scroll range can end above the line,
 * and holding it where that scroll stopped would keep it cut off through the layout to come.
 */
export function latexBoundaryCaretTop(
  caret: { readonly top: number; readonly bottom: number },
  area: { readonly top: number; readonly bottom: number },
): number {
  if (caret.top >= area.top && caret.bottom <= area.bottom) return caret.top;
  const height = caret.bottom - caret.top;
  const spare = area.bottom - area.top - height;
  if (spare < 0) return area.top;
  const margin = Math.min(CARET_MARGIN, spare / 2);
  return caret.top < area.top ? area.top + margin : area.bottom - margin - height;
}

/**
 * Chromium's own move fails when the document starts or ends with a block that has no caret
 * position (a title, an equation), and it measures offscreen pages by estimate. The editor moves
 * to the first or last text position itself, shows the top or bottom of the paper when that
 * position is near it, and holds the caret's line, shown whole, through the layout to come.
 */
export function moveToLatexDocumentBoundary(
  view: EditorView,
  side: "start" | "end",
  extend: boolean,
): boolean {
  const { doc, selection } = view.state;
  const $edge = doc.resolve(side === "start" ? 0 : doc.content.size);
  const direction = side === "start" ? 1 : -1;
  const found = Selection.findFrom($edge, direction, true) ?? Selection.findFrom($edge, direction);
  if (!found) return false;
  const next = extend ? TextSelection.between(selection.$anchor, doc.resolve(found.head)) : found;
  view.dispatch(view.state.tr.setSelection(next).scrollIntoView());
  const scroll = view.dom.closest<HTMLElement>(".scient-latex-visual-scroll");
  if (!scroll) return true;
  let caret: { top: number; bottom: number };
  try {
    caret = view.coordsAtPos(next.head);
  } catch {
    return true;
  }
  const paper = view.dom.getBoundingClientRect();
  if (side === "start" && caret.bottom - paper.top <= scroll.clientHeight) scroll.scrollTop = 0;
  if (side === "end" && paper.bottom - caret.top <= scroll.clientHeight)
    scroll.scrollTop = scroll.scrollHeight - scroll.clientHeight;
  const box = scroll.getBoundingClientRect();
  const top = box.top + scroll.clientTop;
  anchorLatexReadingLine(
    view,
    next.head,
    latexBoundaryCaretTop(view.coordsAtPos(next.head), {
      top,
      bottom: top + scroll.clientHeight,
    }),
  );
  return true;
}
