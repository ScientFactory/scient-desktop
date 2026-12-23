// Only passive ink may sleep. The PM owner, accessible label, source, selection
// and the browser's remembered intrinsic block size stay in the document.
const ink = new WeakMap<Element, (skipped: boolean) => void>();
const sleeping = new WeakSet<Element>();

export function watchViewportInk(element: HTMLElement, toggle: (skipped: boolean) => void) {
  ink.set(element, toggle);
  return () => ink.delete(element);
}

// Progressive loading creates atom views while detached. Resolve parentage
// after insertion, before the browser's reveal notifications or measurement.
export function deferViewportInk(atom: HTMLElement, editor: HTMLElement) {
  const block = atom.parentElement?.tagName === "P" ? atom.parentElement : atom;
  if (block.parentElement !== editor) return false;
  sleeping.add(block);
  return true;
}

export function viewportInk(block: HTMLElement, skipped: boolean) {
  if (!skipped && !sleeping.delete(block)) return;
  if (
    !block.firstElementChild ||
    block.parentElement?.classList.contains("scient-latex-visual-document") !== true
  )
    return;
  if (block.tagName === "P") {
    if (skipped) sleeping.add(block);
    for (const atom of block.querySelectorAll("[data-math-reading-view]")) ink.get(atom)?.(skipped);
  } else if (ink.has(block)) {
    if (skipped) sleeping.add(block);
    ink.get(block)?.(skipped);
  }
}
