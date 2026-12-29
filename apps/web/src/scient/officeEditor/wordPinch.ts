import { ZOOM_MAX, ZOOM_MIN } from "@docx-editor.dev/core/editor";

import type { WordEditor } from "./WordReviewCards";

/** Chromium reports a trackpad pinch as Ctrl+wheel with deltaY = -100 ln(scale). */
export function attachWordPinch(editor: WordEditor, scroller: HTMLElement, pages: Element) {
  let frame: number | undefined;
  let delta = 0;
  let x = 0;
  let y = 0;
  const zoom = () => {
    frame = undefined;
    const current = editor.getZoom();
    const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, current * Math.exp(-delta / 100)));
    delta = 0;
    if (next === current) return;

    // The editor recenters the sheet when changing scale. Correct from its new
    // position so the same document point stays under the pointer on both axes.
    const before = pages.getBoundingClientRect();
    if (!editor.setZoom(next).ok) return;
    const after = pages.getBoundingClientRect();
    const factor = next / current;
    scroller.scrollLeft += after.left + (x - before.left) * factor - x;
    scroller.scrollTop += after.top + (y - before.top) * factor - y;
  };
  const wheel = (event: WheelEvent) => {
    if (!event.ctrlKey || event.defaultPrevented || !event.deltaY) return;
    event.preventDefault();
    delta += event.deltaY;
    x = event.clientX;
    y = event.clientY;
    frame ??= requestAnimationFrame(zoom);
  };
  scroller.addEventListener("wheel", wheel, { passive: false });
  return () => {
    scroller.removeEventListener("wheel", wheel);
    if (frame !== undefined) cancelAnimationFrame(frame);
  };
}
