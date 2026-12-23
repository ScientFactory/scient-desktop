import { observeResize } from "~/lib/observeResize";
import type { MathfieldElement } from "mathlive";
import { afterEditorPaint } from "./afterEditorPaint";

/** Display math keeps its natural layout; panning belongs only to the live edit. */
export function installLatexMathViewport(math: MathfieldElement, viewport: HTMLElement) {
  // Inline fields and embedded math editors never own a display viewport.
  // Avoid document listeners and size observers for those frequent cases.
  if (!viewport.parentElement?.classList.contains("scient-latex-visual-display-math")) {
    return {
      setEditing: (_editing: boolean) => {},
      revealCaret: () => {},
      dispose: () => {},
    };
  }
  const pane = viewport
    .closest("[data-live-typesetting]")
    ?.closest<HTMLElement>(".scient-latex-visual-scroll");
  let editing = false;
  let rememberedOffset = 0;
  let restorePending = false;
  let caretPending = false;
  let pointerDown = false;
  let cancelUpdate: (() => void) | undefined;
  let maxScroll = 0;
  const isDisplay = () =>
    viewport.parentElement?.classList.contains("scient-latex-visual-display-math") === true;
  const update = () => {
    cancelUpdate = undefined;
    if (!isDisplay() || viewport.clientWidth === 0) {
      viewport.removeAttribute("data-math-viewport-active");
      viewport.removeAttribute("data-math-wide");
      maxScroll = 0;
      return;
    }
    const style = getComputedStyle(viewport);
    const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const wide = math.offsetWidth > viewport.clientWidth - padding + 1;
    viewport.toggleAttribute("data-math-wide", wide);
    viewport.toggleAttribute("data-math-viewport-active", editing && wide);
    const max = editing && wide ? Math.max(0, viewport.scrollWidth - viewport.clientWidth) : 0;
    maxScroll = max;
    if (restorePending) {
      if (max > 0) viewport.scrollLeft = Math.min(max, rememberedOffset);
      restorePending = false;
    }
    if (caretPending && !pointerDown) {
      caretPending = false;
      if ((max > 0 || pane) && math.hasFocus() && math.selectionIsCollapsed) {
        const caret = math.shadowRoot?.querySelector(".ML__caret,.ML__text-caret");
        const bounds = viewport.getBoundingClientRect();
        const ink = caret?.getBoundingClientRect();
        const scale = bounds.width / viewport.offsetWidth;
        if (ink && scale > 0 && max > 0) {
          if (ink.right > bounds.right - 8 * scale)
            viewport.scrollLeft = Math.min(
              max,
              viewport.scrollLeft + (ink.right - bounds.right) / scale + 8,
            );
          else if (ink.left < bounds.left + 8 * scale)
            viewport.scrollLeft = Math.max(
              0,
              viewport.scrollLeft + (ink.left - bounds.left) / scale - 8,
            );
        }
        // Leaving Fit width can expand the page beyond Split while the
        // formula itself now fits. Keep the focused caret in the pane too.
        if (pane && ink && pane.scrollWidth > pane.clientWidth && !max) {
          const edge = pane.getBoundingClientRect();
          const end = edge.left + pane.clientWidth;
          if (ink.left < edge.left + 8) pane.scrollLeft += ink.left - edge.left - 8;
          else if (ink.right > end - 8) pane.scrollLeft += ink.right - end + 8;
        }
      }
    }
    if (editing && max > 0) rememberedOffset = viewport.scrollLeft;
  };
  const schedule = () => {
    if (!cancelUpdate) cancelUpdate = afterEditorPaint(update);
  };
  const setEditing = (next: boolean) => {
    if (editing === next) return;
    if (!next) {
      rememberedOffset = viewport.scrollLeft;
      viewport.removeAttribute("data-math-viewport-active");
      viewport.scrollLeft = 0;
      maxScroll = 0;
    }
    editing = next;
    // Clicking a new symbol must retain the clicked position. Restore a saved
    // viewport only for keyboard/programmatic re-entry, then reveal its caret.
    restorePending = next && !pointerDown;
    caretPending = next;
    schedule();
  };
  const revealCaret = () => {
    if (!editing) return;
    caretPending = true;
    schedule();
  };
  const wheel = (event: WheelEvent) => {
    if (!editing || event.ctrlKey || event.metaKey) return;
    const delta = event.deltaX || (event.shiftKey ? event.deltaY : 0);
    if (!delta) return;
    // Measure before the first gesture, even if focus/resize paint is pending.
    cancelUpdate?.();
    update();
    if (!maxScroll) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientWidth : 1;
    const offset = Math.max(0, Math.min(maxScroll, viewport.scrollLeft + delta * unit));
    if (offset === viewport.scrollLeft) return;
    event.preventDefault();
    // The outer viewport owns panning; MathLive otherwise scrolls its own
    // content first and stops the event before it reaches this viewport.
    event.stopPropagation();
    viewport.scrollLeft = offset;
    schedule();
  };
  const pointerStarted = () => {
    pointerDown = true;
  };
  const pointerFinished = () => {
    if (!pointerDown) return;
    pointerDown = false;
    revealCaret();
  };
  const stopResize = observeResize(pane ? [viewport, math, pane] : [viewport, math], () => {
    if (pane && editing) caretPending = true;
    schedule();
  });
  const listeners = new AbortController();
  const { signal } = listeners;
  viewport.addEventListener("scroll", schedule, { signal });
  viewport.addEventListener("wheel", wheel, { passive: false, capture: true, signal });
  math.addEventListener("pointerdown", pointerStarted, { capture: true, signal });
  math.ownerDocument.addEventListener("pointerup", pointerFinished, { capture: true, signal });
  math.ownerDocument.addEventListener("pointercancel", pointerFinished, { capture: true, signal });
  schedule();
  return {
    setEditing,
    revealCaret,
    dispose: () => {
      cancelUpdate?.();
      stopResize();
      listeners.abort();
      viewport.removeAttribute("data-math-viewport-active");
      viewport.removeAttribute("data-math-wide");
      viewport.scrollLeft = 0;
    },
  };
}
