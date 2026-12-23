import { useLayoutEffect, useRef, type RefObject } from "react";
import type { Editor } from "@tiptap/core";

type Tool = "source" | "suggestions" | "review";
type ReadingPosition = {
  top: number;
  left: number;
  revealedTop: number;
  revealedLeft: number;
  moved: boolean;
};

// Keep both endpoints in view when they fit. Prefer the head on long selections.
function shift(start: number, end: number, head: number, size: number) {
  if (end - start > size) return Math.min(head, 0) + Math.max(0, head - size);
  return Math.min(start, 0) + Math.max(0, end - size);
}

export function useLatexWorkspaceDock(
  editor: Editor | null,
  viewport: RefObject<HTMLElement | null>,
  tool: Tool | undefined,
  anchor?: HTMLElement | null,
) {
  const opening = useRef<ReadingPosition | null>(null);
  // Read geometry once on a tool transition, never on streamed results or
  // draft changes. Returning from source to review keeps the same viewport.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restore scroll position when the dock changes the viewport.
  useLayoutEffect(() => {
    const sc = viewport.current;
    const saved = opening.current;
    if (!sc || !editor || editor.isDestroyed) return;
    if (!tool) {
      opening.current = null;
      if (
        saved &&
        !saved.moved &&
        sc.scrollTop === saved.revealedTop &&
        sc.scrollLeft === saved.revealedLeft
      ) {
        sc.scrollTo({ top: saved.top, left: saved.left, behavior: "instant" });
      }
      return;
    }
    const reading = saved ?? {
      top: sc.scrollTop,
      left: sc.scrollLeft,
      moved: false,
      revealedTop: sc.scrollTop,
      revealedLeft: sc.scrollLeft,
    };
    opening.current = reading;
    if (!saved || tool === "source") {
      const box = sc.getBoundingClientRect();
      const { anchor: tail, head } = editor.state.selection;
      const object = anchor && sc.contains(anchor) ? anchor.getBoundingClientRect() : null;
      const a = object ?? editor.view.coordsAtPos(tail);
      const b = object ?? editor.view.coordsAtPos(head);
      const left = box.left + sc.clientLeft + 6;
      const top = box.top + sc.clientTop + 6;
      const dx = shift(
        Math.min(a.left, b.left) - left,
        Math.max(a.right, b.right) - left,
        b.left - left,
        sc.clientWidth - 12,
      );
      const dy = shift(
        Math.min(a.top, b.top) - top,
        Math.max(a.bottom, b.bottom) - top,
        b.top - top,
        sc.clientHeight - 12,
      );
      if (dx || dy)
        sc.scrollBy({
          top: Math.sign(dy) * Math.ceil(Math.abs(dy)),
          left: Math.sign(dx) * Math.ceil(Math.abs(dx)),
          behavior: "instant",
        });
      reading.revealedTop = sc.scrollTop;
      reading.revealedLeft = sc.scrollLeft;
    }
    const moved = () => {
      reading.moved = true;
    };
    const check = () => {
      if (sc.scrollTop !== reading.revealedTop || sc.scrollLeft !== reading.revealedLeft) moved();
    };
    sc.addEventListener("scroll", check);
    editor.on("selectionUpdate", moved);
    editor.on("update", moved);
    return () => {
      sc.removeEventListener("scroll", check);
      editor.off("selectionUpdate", moved);
      editor.off("update", moved);
    };
  }, [editor, viewport, tool, anchor]);
}
