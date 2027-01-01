import { useLayoutEffect, useRef, type RefObject } from "react";

// The workspace can focus a heading or the first visible line just by opening
// a file or closing a menu. Only an editor gesture gives review a return point.
export function useReviewEditor(surfaceRef: RefObject<HTMLElement | null>, enabled = true) {
  const last = useRef<WeakRef<Element> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe native beforeinput before Pierre consumes it without firing input
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!surface || !enabled) return;
    const remember = (event: Event) => {
      if (
        event.type === "keydown" &&
        !/^(Arrow(Left|Right|Up|Down)|Home|End|PageUp|PageDown)$/.test(
          (event as globalThis.KeyboardEvent).key,
        )
      )
        return;
      const editor = (event.target as Element | null)?.closest?.(
        "diffs-container, .ProseMirror, [data-scient-ink]",
      );
      if (editor && last.current?.deref() !== editor) last.current = new WeakRef(editor);
    };
    const controller = new AbortController();
    for (const type of ["pointerdown", "keydown", "beforeinput", "input", "paste"]) {
      surface.addEventListener(type, remember, { capture: true, signal: controller.signal });
    }
    return () => {
      controller.abort();
      last.current = null;
    };
  }, [surfaceRef, enabled]);
  return last;
}
