import { observeResize } from "~/lib/observeResize";
import { afterEditorPaint } from "./afterEditorPaint";

/**
 * The row fits when nothing spills past its edge and no group that clips its own content, such as
 * a status strip squeezed to nothing, is hiding a control.
 */
function fits(row: HTMLElement) {
  if (row.scrollWidth > row.clientWidth + 1) return false;
  for (const child of row.children) {
    if (!(child instanceof HTMLElement) || child.scrollWidth <= child.clientWidth + 1) continue;
    if (getComputedStyle(child).overflowX !== "visible") return false;
  }
  return true;
}

/**
 * Search reduced to its icon opens its field over the controls after it, from the icon's left
 * edge. Tell it how much room is left to the row's end so it never runs past it.
 */
function measureSearchRoom(row: HTMLElement) {
  const search = row.querySelector(".scient-reader-search");
  if (!search) return;
  const end = row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight);
  const room = Math.max(0, end - search.getBoundingClientRect().left);
  row.style.setProperty("--scient-latex-search-room", `${room}px`);
}

/** Fit responsive controls after paint, coalescing size and content notifications. */
export function observeLatexHeaderFit(row: HTMLElement, steps: readonly string[]) {
  let disposed = false;
  let cancelPending: (() => void) | undefined;
  const fit = () => {
    cancelPending = undefined;
    if (disposed || !row.isConnected || row.clientWidth <= 0) return;
    const hidden: string[] = [];
    row.dataset.fit = "";
    for (const step of steps) {
      if (fits(row)) break;
      hidden.push(step);
      row.dataset.fit = hidden.join(" ");
    }
    measureSearchRoom(row);
  };
  const schedule = () => {
    if (!disposed && !cancelPending) cancelPending = afterEditorPaint(fit);
  };
  const stopResize = observeResize(row, schedule);
  // Attribute changes include our own fitting output. Only document-owned
  // content changes (page/zoom/status and hosted controls) require refitting.
  const content = new MutationObserver(schedule);
  content.observe(row, { childList: true, subtree: true, characterData: true });
  schedule();
  return () => {
    disposed = true;
    cancelPending?.();
    stopResize();
    content.disconnect();
  };
}
