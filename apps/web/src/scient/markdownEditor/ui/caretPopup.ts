import { type RefObject, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { observeResize } from "~/lib/observeResize";
import type { ScientMarkdownEditorView } from "../prosemirror/view";

/** Popover's side offset and collision padding, with a little to spare. */
const CARET_POPUP_GAP = 12;

/** A taller popup, such as the maths palette, scrolls within any height down to this. */
const CARET_POPUP_MIN_HEIGHT = 160;

/** The box a caret popup is placed against; see `useCaretPopupAnchor`. */
function caretPopupRect(
  controller: ScientMarkdownEditorView,
  area: HTMLElement | null,
  popup: HTMLElement | null,
  followed: () => DOMRect | null,
): DOMRect {
  const { innerHeight, innerWidth } = controller.view?.dom.ownerDocument.defaultView ?? window;
  const box = area?.getBoundingClientRect();
  const top = Math.max(box?.top ?? 0, 0);
  const bottom = Math.min(box?.bottom ?? innerHeight, innerHeight);
  const left = Math.max(box?.left ?? 0, 0);
  const right = Math.min(box?.right ?? innerWidth, innerWidth);
  const target = followed() ?? controller.caretRect() ?? new DOMRect(left, top, 0, 0);
  const room =
    Math.min(popup?.getBoundingClientRect().height ?? 0, CARET_POPUP_MIN_HEIGHT) + CARET_POPUP_GAP;
  if (
    target.top >= top &&
    target.bottom <= bottom &&
    (bottom - target.bottom >= room || target.top - top >= room)
  )
    return target;
  // A line just inside the area: Popover would hide an anchor on or past its edge.
  const x = Math.min(Math.max(target.left + target.width / 2, left + 1), right - 1);
  return new DOMRect(x, target.top + target.bottom < top + bottom ? top + 1 : bottom - 1, 0, 0);
}

/**
 * While `open`, a caret popup follows the text it opened on through edits: one session from open
 * to close. Once an edit changes that text, the popup stays, unable to act. With `link`, a caret
 * in or beside a link follows that whole link.
 */
export function useFollowPopupTarget(
  controller: ScientMarkdownEditorView,
  open: boolean,
  link = false,
) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the editor's followed popup target from the popup's open to its close
  useLayoutEffect(() => {
    if (!open) return;
    controller.followPopupTarget(true, link);
    return () => controller.followPopupTarget(false);
  }, [controller, link, open]);
}

/**
 * A caret popup sits beside its followed text when it fits in the document area, else pinned
 * inside the area at the nearest edge: never hidden or outside the panel while it holds focus.
 */
export function useCaretPopupAnchor(
  controller: ScientMarkdownEditorView,
  area: HTMLElement | null,
  open: boolean,
  popupRef: RefObject<HTMLDivElement | null>,
) {
  const [anchor, setAnchor] = useState<{
    readonly contextElement: Element;
    readonly getBoundingClientRect: () => DOMRect;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the editor's document and the document area's size while a caret popup is open, placing it before paint
  useLayoutEffect(() => {
    const dom = controller.view?.dom;
    if (!open || !dom) return;
    const last: { rect: DOMRect | null } = { rect: null };
    const target = () => {
      last.rect = controller.popupTargetRect() ?? last.rect;
      return last.rect;
    };
    // A new anchor object makes the positioner measure again.
    const place = () =>
      setAnchor({
        contextElement: dom,
        getBoundingClientRect: () => caretPopupRect(controller, area, popupRef.current, target),
      });
    place();
    const unsubscribe = controller.subscribe(place);
    const stopObserving = area ? observeResize(area, place) : () => {};
    return () => {
      unsubscribe();
      stopObserving();
    };
  }, [area, controller, open, popupRef]);
  return open ? (anchor ?? undefined) : undefined;
}

/** Whether an open caret popup's text was lost, so its actions are disabled. */
export function usePopupTargetLost(controller: ScientMarkdownEditorView, open: boolean): boolean {
  const lost = () => open && controller.popupTargetLost();
  return useSyncExternalStore(controller.subscribe, lost, lost);
}
