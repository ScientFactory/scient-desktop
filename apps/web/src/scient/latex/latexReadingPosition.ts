import type { EditorView } from "@tiptap/pm/view";
import {
  latexPagedKey,
  pagedLayoutSettled,
  readLatexVisibleReadingTarget,
} from "./latexPagedGeometry";

/** Where each recently read document was, for this session: its first visible
 * top-level block and that block's offset from the top of the reading area. */
const positions = new Map<string, { readonly block: number; readonly offset: number }>();
const LIMIT = 32;
const READER_NAVIGATION = "scient-latex-reader-navigation";

/** Header controls live outside the editor DOM but own the reader's next position. */
export function cancelLatexReadingPosition(view: EditorView): void {
  view.dom.dispatchEvent(new Event(READER_NAVIGATION));
}

function scroller(view: EditorView) {
  return view.dom.closest<HTMLElement>(".scient-latex-visual-scroll");
}

/** The block a reopened document should load first, so it opens where it was read. */
export function rememberedLatexReadingBlock(key: string): number {
  return positions.get(key)?.block ?? 0;
}

/** Records the block at the top of the reading area, found by hit-testing, not by walking the document. */
export function rememberLatexReadingPosition(key: string, view: EditorView): void {
  const scroll = scroller(view);
  if (!scroll || scroll.clientHeight <= 0) return;
  const box = scroll.getBoundingClientRect();
  // On a single sheet the viewport may contain only the blank tail of
  // the page. The first block gives an exact origin even then, without a
  // grid of hit tests or a partial opening just to restore a short paper.
  if (latexPagedKey.getState(view.state)?.plan?.pages === 1 && pagedLayoutSettled(view)) {
    const first = view.nodeDOM(0);
    if (first instanceof HTMLElement) {
      savePosition(key, 0, first.getBoundingClientRect().top - box.top);
      return;
    }
  }
  const paper = view.dom.getBoundingClientRect();
  const target = readLatexVisibleReadingTarget(view, scroll, box, paper);
  if (!target) return;
  let index: number;
  let start: number;
  try {
    const { doc } = view.state;
    const $position = doc.resolve(Math.min(view.posAtDOM(target.block, 0), doc.content.size));
    index = $position.index(0);
    // Inside a block, or at a widget just before one.
    start = $position.depth > 0 ? $position.before(1) : $position.pos;
  } catch {
    return;
  }
  const element = view.nodeDOM(start);
  if (!(element instanceof HTMLElement)) return;
  savePosition(key, index, element.getBoundingClientRect().top - box.top);
}

function savePosition(key: string, block: number, offset: number) {
  positions.delete(key);
  positions.set(key, { block, offset });
  if (positions.size > LIMIT) positions.delete(positions.keys().next().value!);
}

/**
 * Scrolls an editor opened at `block` (its first block) to the remembered
 * offset. Blocks are rendered, at their real height, only on the next frames,
 * so the position is set again once they are, unless the reader has scrolled.
 */
export function restoreLatexReadingPosition(key: string, view: EditorView, block: number): void {
  const saved = positions.get(key);
  const scroll = scroller(view);
  const element = view.nodeDOM(0);
  if (!saved || saved.block !== block || !scroll || !(element instanceof HTMLElement)) return;
  const apply = () => {
    scroll.scrollTop +=
      element.getBoundingClientRect().top - scroll.getBoundingClientRect().top - saved.offset;
    return scroll.scrollTop;
  };
  let set = apply();
  let frame = 0;
  // Stage resize can precede the final page plan while opening blocks are added.
  const finished = () => {
    cancelAnimationFrame(frame);
    view.dom.removeEventListener("scient-latex-layout", laidOut);
    for (const name of ["wheel", "pointerdown", "keydown"])
      scroll.removeEventListener(name, finished, true);
    view.dom.removeEventListener(READER_NAVIGATION, finished);
  };
  const laidOut = () => {
    // Find, scrollIntoView and dragging the scrollbar can move the reader
    // without a wheel event. Never reset a newer position on a late resize.
    if (!element.isConnected || Math.abs(scroll.scrollTop - set) >= 1) {
      finished();
      return;
    }
    set = apply();
    if (view.dom.dataset.latexLoading !== "true" && pagedLayoutSettled(view)) finished();
  };
  view.dom.addEventListener("scient-latex-layout", laidOut);
  for (const name of ["wheel", "pointerdown", "keydown"])
    scroll.addEventListener(name, finished, { once: true, capture: true });
  view.dom.addEventListener(READER_NAVIGATION, finished, { once: true });
  frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      if (element.isConnected && Math.abs(scroll.scrollTop - set) < 1) set = apply();
    });
  });
}
