import { observeResize } from "~/lib/observeResize";

/** Where the row's controls must end: its right edge less its padding. The surface is always left to right. */
function contentEnd(row: HTMLElement) {
  return row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight);
}

/**
 * The row fits when every group in it ends before the row's padding and holds its content: a
 * group squeezed until it clips a control, such as a status strip, or one whose controls spill
 * past it, such as hosted reader controls, does not fit. The row's own scroll width misses a
 * spill into its padding, so the groups are measured against the content edge.
 */
function fits(row: HTMLElement) {
  const end = contentEnd(row);
  for (const child of row.children) {
    if (!(child instanceof HTMLElement)) continue;
    if (child.getBoundingClientRect().right > end + 1) return false;
    if (child.scrollWidth > child.clientWidth + 1) return false;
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
  const room = Math.max(0, contentEnd(row) - search.getBoundingClientRect().left);
  row.style.setProperty("--scient-latex-search-room", `${room}px`);
}

/**
 * Fit responsive controls before the frame that shows a change is painted, once
 * per frame, coalescing size and content notifications. Scrolling does not
 * change the row (the page field changes its value, not its content); a search
 * query does, through its count.
 */
export function observeLatexHeaderFit(row: HTMLElement, steps: readonly string[]) {
  let disposed = false;
  let pending = 0;
  const fit = () => {
    pending = 0;
    if (disposed || !row.isConnected || row.clientWidth <= 0) return;
    const hidden: string[] = [];
    row.dataset.fit = "";
    for (const step of steps) {
      if (fits(row)) break;
      hidden.push(step);
      row.dataset.fit = hidden.join(" ");
    }
    // Steps are taken in order and none is given back, even when a later step frees more room
    // than needed: the hidden steps then grow with the row's narrowing alone, so a control does
    // not reappear while the row gets narrower. With every step taken the row may still be too
    // wide: it then wraps onto more lines.
    if (!fits(row)) row.dataset.fit = [...hidden, "wrap"].join(" ");
    measureSearchRoom(row);
  };
  const schedule = () => {
    if (!disposed && !pending) pending = requestAnimationFrame(fit);
  };
  const stopResize = observeResize(row, schedule);
  // Attribute changes include our own fitting output. Only document-owned
  // content changes (page/zoom/status and hosted controls) require refitting.
  const content = new MutationObserver(schedule);
  content.observe(row, { childList: true, subtree: true, characterData: true });
  schedule();
  return () => {
    disposed = true;
    cancelAnimationFrame(pending);
    stopResize();
    content.disconnect();
  };
}
