import { observeResize } from "~/lib/observeResize";

// A textarea exposes the selection index but no caret rectangle. Use the same
// slide-relative styles and wrapping to locate its active line, without changing
// the selection or scrolling the input to a caret the user has left behind.
function caretY(input: HTMLTextAreaElement) {
  const mirror = document.createElement("div");
  mirror.style.cssText = input.style.cssText;
  mirror.className = input.className;
  mirror.dir = input.dir;
  mirror.style.visibility = "hidden";
  mirror.style.whiteSpace = "pre-wrap";
  mirror.style.overflowWrap = "break-word";
  const text = mirror.appendChild(document.createTextNode(input.value + "\u200b"));
  input.after(mirror);
  try {
    const range = document.createRange();
    range.setStart(
      text,
      input.selectionDirection === "backward" ? input.selectionStart : input.selectionEnd,
    );
    const line = range.getBoundingClientRect();
    const y = line.top + line.height / 2 - input.scrollTop;
    const box = mirror.getBoundingClientRect();
    return y >= box.top && y < box.bottom ? y : undefined;
  } finally {
    mirror.remove();
  }
}

// Compare the resized objects with the previous viewport in slide coordinates.
function visibleSelection(slide: HTMLElement, rect: DOMRect, start: number, end: number) {
  const fraction = (y: number) => (y - rect.top) / rect.height;
  const active = document.activeElement;
  if (active instanceof HTMLTextAreaElement && slide.contains(active)) {
    const y = caretY(active);
    if (y === undefined) return;
    const caret = fraction(y);
    return caret >= start && caret < end ? caret : undefined;
  }
  const selected = slide.querySelector('[aria-pressed="true"]')?.getBoundingClientRect();
  if (!selected) return;
  const top = Math.max(start, fraction(selected.top));
  const bottom = Math.min(end, fraction(selected.bottom));
  return top < bottom ? (top + bottom) / 2 : undefined;
}

export function anchorSlide(slide: HTMLDivElement | null) {
  const viewport = slide?.parentElement;
  if (!slide || !viewport) return;
  let height = slide.getBoundingClientRect().height;
  let visible = viewport.clientHeight;
  let precise = viewport.scrollTop;
  let applied = precise;
  // Remember the pre-resize position. Shrinking the slide can clamp scrollTop
  // before ResizeObserver runs, so the new bottom is not a new reading position.
  const onScroll = () => {
    if (viewport.scrollTop !== applied && slide.getBoundingClientRect().height === height) {
      precise = viewport.scrollTop;
      applied = precise;
    }
  };
  viewport.addEventListener("scroll", onScroll);
  const stop = observeResize([slide, viewport], () => {
    const rect = slide.getBoundingClientRect();
    if (!rect.height || !viewport.clientHeight) return;
    const top = viewport.scrollTop;
    // Keep subpixel motion across a long drag. A new scroll takes precedence.
    if (top !== applied && top < viewport.scrollHeight - viewport.clientHeight) precise = top;
    if (height && rect.height !== height && top > 0) {
      const inset = rect.top - viewport.getBoundingClientRect().top + top;
      const start = (precise - inset) / height;
      const selection = visibleSelection(slide, rect, start, start + visible / height);
      // Anchor the viewport's top edge, or the slide bottom while in speaker notes.
      const anchor = selection ?? Math.min(1, Math.max(0, start));
      precise += anchor * (rect.height - height);
      viewport.scrollTop = precise;
      applied = viewport.scrollTop;
      if (Math.abs(precise - applied) > 1) precise = applied;
    }
    visible = viewport.clientHeight;
    height = rect.height;
  });
  return () => {
    stop();
    viewport.removeEventListener("scroll", onScroll);
  };
}
