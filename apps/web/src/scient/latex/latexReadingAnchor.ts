import { Extension } from "@tiptap/core";
import { Plugin, type EditorState, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { LATEX_VISUAL_LOADING } from "./latexProgressiveLoading";
import { isSourceHistoryAnnotation } from "./visualTyping";
import { observeResize } from "~/lib/observeResize";
import {
  latexPagedKey,
  pagedLayoutProgress,
  pagedLayoutSettled,
  pagedPositionAtPoint,
  readLatexVisibleReadingTarget,
  type PageGeometry,
} from "./latexPagedGeometry";
import { paperZoom } from "./latexNaturalMeasurement";
import { pagedSheetTop } from "./latexPagedSheets";
import { afterLatexInputQuiet, latexInputQuietDelay } from "./latexInputPriority";

/** Whether a transaction may add, remove or replace top-level blocks. */
function changesTopLevel(transaction: Transaction): boolean {
  if (transaction.before.childCount !== transaction.doc.childCount) return true;
  return transaction.steps.some((step, index) => {
    if (isSourceHistoryAnnotation(step)) return false;
    const { from, to } = step as { from?: number; to?: number };
    const doc = transaction.docs[index]!;
    return (
      (from !== undefined && doc.resolve(from).depth === 0) ||
      (to !== undefined && doc.resolve(to).depth === 0)
    );
  });
}

/**
 * Input that ends loading names the position it acts on: that line, rather
 * than the top one, stays where it is through the layout that follows.
 */
export function anchorLatexReadingLine(
  view: EditorView,
  position: number,
  top: number | null,
): void {
  view.dom.dispatchEvent(new CustomEvent(READING_LINE, { detail: { position, top } }));
}
const READING_LINE = "scient-latex-reading-line";

/**
 * The first line of the caret's block on the caret's page and column, from the page plan:
 * lines of one block on one page are set rigidly, so holding this line holds the caret's line.
 */
function writingLine(state: EditorState) {
  const { $from, $to } = state.selection;
  if (!$from.parent.isTextblock || !$from.sameParent($to)) return null;
  const geometry = latexPagedKey.getState(state)?.geometry;
  if (!geometry?.length) return null;
  const head = $from.pos;
  const at = lineAt(geometry, head);
  const block = $from.before(1);
  if (at < 0 || geometry[at]!.from < block || geometry[at]!.from > $from.after(1)) return null;
  const { page, column } = geometry[at]!;
  let first = at;
  while (first > 0) {
    const previous = geometry[first - 1]!;
    if (previous.page !== page || previous.column !== column || previous.from <= block) break;
    first--;
  }
  return { position: geometry[first]!.from, page, column, block, at };
}

/** Whether the page holding line `at` sets other columns, which do not share its glue. */
function besideColumns(geometry: readonly PageGeometry[], at: number) {
  const { page, column } = geometry[at]!;
  for (const step of [-1, 1])
    for (let index = at + step; geometry[index]?.page === page; index += step)
      if (geometry[index]!.column !== column) return true;
  return false;
}

/**
 * The planned line holding `position`, or the next one when it lies before a line's start: until
 * the next plan, a line's mapped start follows text typed at it. Lines follow document order.
 */
function lineAt(geometry: readonly PageGeometry[], position: number) {
  let low = 0,
    high = geometry.length - 1;
  if (high < 0) return -1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (geometry[middle]!.from <= position) low = middle;
    else high = middle - 1;
  }
  if (geometry[low]!.to >= position || geometry[low]!.from > position) return low;
  return low + 1 < geometry.length ? low + 1 : -1;
}

/** Blocks rendered per frame to learn their real heights. */
const MEASURE_CHUNK = 48;

/**
 * Keep the reading line stable through content/font/layout changes and move only for reader input
 * or caret visibility. Disable browser anchoring because its caret bias makes Enter scroll the
 * page. Typing holds the written line instead, unless an earlier page is in view: an edit can change
 * its page's glue above it, and then the text above moves rather than the writing.
 */
export const LatexReadingAnchor = Extension.create<{ readonly syncLayout: () => void }>({
  name: "latexReadingAnchor",
  addOptions() {
    return { syncLayout: () => {} };
  },
  addProseMirrorPlugins() {
    const { syncLayout } = this.options;
    // Set before a document change is applied: the scroll offset then, or
    // "append" for loading below the reading area, which cannot move it.
    let pending: number | "append" | null = null;
    // A transaction added, removed or replaced top-level blocks.
    let structural = false;
    let affectsAnchor = false;
    // An edit removed the writing line's start (a selection replaced across it).
    let editLost = false;
    let scroller: () => HTMLElement | null = () => null;
    let anchorAbove = () => {};
    // The text at the top of the reading area: its document position (mapped
    // through edits) and, when it has none, its block. `offset` is its
    // distance from the top of the reading area, scrolled to `scrollTop`.
    let anchor: {
      position: number | null;
      element: Element;
      offset: number;
      scrollTop: number;
      scale: number;
      /** Set for the line being written: its page, column and top-level block. */
      edit?: { page: number; column: number; block: number };
    } | null = null;
    // The writing line last found unusable (out of view, or below an earlier page in view),
    // so continued typing does not measure it again before the reader or caret scrolls.
    let declined: { page: number; column: number; block: number } | null = null;
    return [
      new Plugin({
        appendTransaction(transactions) {
          for (const transaction of transactions) {
            if (!transaction.docChanged) continue;
            structural ||= changesTopLevel(transaction);
            if (declined) declined.block = transaction.mapping.map(declined.block);
            if (!anchor || anchor.position === null) continue;
            // The writing line starts at the inserted text: text typed at its start stays on it.
            const side = anchor.edit ? -1 : 1;
            let position = anchor.position;
            for (const map of transaction.mapping.maps) {
              map.forEach((from) => {
                if (from < position || (from === position && !anchor!.edit)) affectsAnchor = true;
              });
              position = map.map(position, side);
            }
            const mapped = transaction.mapping.mapResult(anchor.position, side);
            anchor.position = mapped.deleted ? null : mapped.pos;
            if (anchor.edit) {
              editLost ||= mapped.deleted;
              anchor.edit.block = transaction.mapping.map(anchor.edit.block);
            }
          }
          return null;
        },
        filterTransaction(transaction) {
          if (!transaction.docChanged) return true;
          const loading = transaction.getMeta(LATEX_VISUAL_LOADING) !== undefined;
          const appending =
            loading && !transaction.steps.some((step) => (step as { from?: number }).from === 0);
          // Blocks loading above move the reading line even at the paper's top,
          // and a scroll whose capture still waits for its frame has left the anchor.
          const moved = !anchor || Math.abs((scroller()?.scrollTop ?? 0) - anchor.scrollTop) > 0.5;
          if (loading && !appending && moved) anchorAbove();
          pending = appending ? "append" : (scroller()?.scrollTop ?? null);
          return true;
        },
        view(view) {
          scroller = () => view.dom.closest<HTMLElement>(".scient-latex-visual-scroll");
          let own: number | null = null;
          // While loading finishes, the browser and ProseMirror can scroll independently
          // of our correction. Only a new reader action can replace the input's line.
          let inputLine = false;
          const releaseLine = () => {
            inputLine = false;
          };
          let frame = 0;
          const scale = () => paperZoom(view);
          const capture = (above = false) => {
            frame = 0;
            inputLine = false;
            declined = null;
            const scroll = scroller();
            anchor = null;
            if (!scroll || !view.dom.isConnected) return;
            const box = scroll.getBoundingClientRect();
            const paper = view.dom.getBoundingClientRect();
            // Nothing above can move the reading position, unless blocks are loading there.
            if (paper.top >= box.top + scroll.clientTop && !above) return;
            const target = readLatexVisibleReadingTarget(view, scroll, box, paper);
            if (!target) return;
            const { element, left, top: y } = target;
            // The line itself: within a long paragraph, content above it can
            // grow while the paragraph's top stays put.
            let position: number | null = null;
            if (
              !element.matches(
                ".node-latexDisplayMath,.node-latexRichPreview,.node-latexRawBlock,.scient-latex-footnotes",
              )
            )
              try {
                position = pagedPositionAtPoint(view, left, y);
                if (position !== null) {
                  const line = view.coordsAtPos(position);
                  const tolerance = Math.max(4, (line.bottom - line.top) / 2);
                  // A page margin/gap can hit-test to distant text; that text is not the reading line.
                  if (y < line.top - tolerance || y > line.bottom + tolerance) position = null;
                }
              } catch {
                position = null;
              }
            anchor = {
              position,
              element,
              offset: 0,
              scrollTop: scroll.scrollTop,
              scale: paperZoom(view, paper),
            };
            const top = anchorTop();
            if (top === null) anchor = null;
            else anchor.offset = top - box.top;
          };
          anchorAbove = () => capture(true);
          /** Where the anchored line is now, in viewport coordinates. */
          const anchorTop = () => {
            if (!anchor) return null;
            if (anchor.position !== null && anchor.position <= view.state.doc.content.size)
              try {
                return view.coordsAtPos(anchor.position).top;
              } catch {
                // Fall back to the block.
              }
            return anchor.element.isConnected ? anchor.element.getBoundingClientRect().top : null;
          };
          const correct = () => {
            const scroll = scroller();
            if (!scroll || !anchor) return;
            if (anchor.edit && anchor.position !== null) {
              // A break moved the writing line to another page or column: what held it still
              // no longer does. Read the line at the top again rather than scroll by a page.
              const { page, column } = anchor.edit;
              const geometry = latexPagedKey.getState(view.state)?.geometry ?? [];
              const part = geometry[lineAt(geometry, anchor.position)];
              if (part && (part.page !== page || part.column !== column)) {
                capture();
                return;
              }
            }
            if (!inputLine && Math.abs(scale() - anchor.scale) > 0.001) {
              capture();
              return;
            }
            syncLayout();
            const top = anchorTop();
            if (top === null) {
              capture();
              return;
            }
            const box = scroll.getBoundingClientRect();
            // A scroll can precede its event, so retake the reading anchor immediately. Compensate
            // old-line content movement only when reading moved down; shrink-clamped ranges are not
            // reader movement.
            const scrolled = scroll.scrollTop - anchor.scrollTop;
            // Content above shrank so far that the browser clamped the offset to the new end.
            const clamped =
              scrolled < 0 && scroll.scrollTop >= scroll.scrollHeight - scroll.clientHeight - 1;
            if (!inputLine && Math.abs(scrolled) > 0.5 && !clamped) {
              const drift = top - box.top - (anchor.offset - scrolled);
              if (scrolled > 0 && Math.abs(drift) > 0.5) {
                scroll.scrollTop += drift;
                own = scroll.scrollTop;
              }
              capture();
              return;
            }
            const delta = top - box.top - anchor.offset;
            if (Math.abs(delta) <= 0.5) return;
            scroll.scrollTop += delta;
            anchor.scrollTop = scroll.scrollTop;
            own = scroll.scrollTop;
          };
          let correctionQueued = false;
          // One correction after the current task's changes, before any later
          // task or rendering update can see the reading line moved.
          const queueCorrection = () => {
            if (!anchor || correctionQueued) return;
            correctionQueued = true;
            queueMicrotask(() => {
              correctionQueued = false;
              if (!disposed) correct();
            });
          };
          const resized = (entries: readonly ResizeObserverEntry[]) => {
            if (!anchor) return;
            if (
              anchor.element.isConnected &&
              entries.every(
                ({ target }) =>
                  !target.contains(anchor!.element) &&
                  !!(
                    target.compareDocumentPosition(anchor!.element) &
                    Node.DOCUMENT_POSITION_PRECEDING
                  ),
              )
            )
              return; // Growing content below the reading line cannot move it.
            // All resized blocks share one correction after the observer's
            // delivery, before paint, rather than forcing layout per block.
            queueCorrection();
          };
          const scrolled = () => {
            const scroll = scroller();
            if (own !== null && scroll && Math.abs(scroll.scrollTop - own) < 1) {
              own = null;
              return;
            }
            own = null;
            if (inputLine) {
              queueCorrection();
              return;
            }
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => {
              if (!inputLine) capture();
            });
          };
          // Any block changing size after layout, before it is painted.
          const observed = new Map<Element, () => void>();
          // Offscreen content-visibility blocks use estimates. Render each once in idle frame
          // chunks to establish real heights, preventing later scrollbar jumps or size changes
          // under the reader.
          const unmeasured = new Set<Element>();
          let marked: Element[] = [];
          let animation = 0;
          let cancelMeasure: (() => void) | undefined;
          let disposed = false;
          let cancelQuiet: (() => void) | undefined;
          /** Follows the top-level blocks; only structural changes alter them. */
          const sync = () => {
            for (const [element, stop] of observed)
              if (element.parentElement !== view.dom) {
                stop();
                observed.delete(element);
                unmeasured.delete(element);
              }
            for (const element of view.dom.children)
              if (!observed.has(element)) {
                observed.set(element, observeResize(element, resized));
                unmeasured.add(element);
              }
          };
          let observedScroll: HTMLElement | null = null;
          let actions = new AbortController();
          const attach = () => {
            const scroll = scroller();
            if (scroll === observedScroll) return;
            observedScroll?.removeEventListener("scroll", scrolled);
            actions.abort();
            actions = new AbortController();
            for (const type of [
              "wheel",
              "pointerdown",
              "touchstart",
              "scient-latex-reader-navigation",
            ])
              scroll?.addEventListener(type, releaseLine, {
                capture: true,
                passive: true,
                signal: actions.signal,
              });
            scroll?.addEventListener(
              "keydown",
              (event) => {
                if (
                  pagedLayoutSettled(view) ||
                  event.key.length > 1 ||
                  event.ctrlKey ||
                  event.metaKey
                )
                  releaseLine();
              },
              { capture: true, signal: actions.signal },
            );
            observedScroll = scroll;
            scroll?.addEventListener("scroll", scrolled, { passive: true });
          };
          // ProseMirror redraws a block whose attributes change under it; this
          // marker is ours, so its observer is paused while it is written.
          const observer = (
            view as EditorView & { domObserver: { stop(): void; start(): void; flush(): void } }
          ).domObserver;
          const unobserved = (change: () => void) => {
            observer.stop();
            try {
              change();
            } finally {
              observer.start();
            }
          };
          // Chromium settles where a press put the caret only when it is first read, and in a block
          // hidden again that is the block's start. So the editor reads it while the block is drawn.
          const hideTarget = (target: Element) => {
            observer.flush();
            unobserved(() => target.removeAttribute("data-latex-measure"));
          };
          // Right after scrolling an opening slice into view, Chromium can hit the
          // paragraph but report offset zero for every word until its next paint.
          // Render the pointed block until the next frame: the browser places a press's caret, and
          // ProseMirror reads a drop, only after this listener and its microtasks have run.
          const revealTarget = (event: Event) => {
            if (!view.dom.hasAttribute("data-latex-loading")) return;
            let block = event.target instanceof Element ? event.target : null;
            while (block && block !== view.dom && block.parentElement !== view.dom)
              block = block.parentElement;
            if (!block || block === view.dom || block.hasAttribute("data-latex-measure")) return;
            const target = block;
            unobserved(() => target.setAttribute("data-latex-measure", ""));
            requestAnimationFrame(() => {
              if (!disposed && target.parentElement === view.dom) hideTarget(target);
            });
          };
          view.dom.addEventListener("drop", revealTarget, true);
          view.dom.addEventListener("mousedown", revealTarget, true);
          const unmark = () => {
            const done = marked;
            marked = [];
            if (done.length)
              unobserved(() => {
                for (const element of done) element.removeAttribute("data-latex-measure");
              });
          };
          const measure = () => {
            cancelMeasure = undefined;
            if (disposed) return;
            unmark();
            // The page planner measures natural copies and supplies intrinsic heights.
            // Revealing every live block as well repeats that work and invalidates layout.
            if (pagedLayoutProgress.has(view)) return;
            if (latexInputQuietDelay(view.dom) > 0) {
              cancelQuiet = afterLatexInputQuiet(() => {
                cancelQuiet = undefined;
                scheduleMeasure();
              }, view.dom);
              return;
            }
            if (view.dom.hasAttribute("data-latex-loading")) {
              scheduleMeasure();
              return;
            }
            for (const element of unmeasured) {
              unmeasured.delete(element);
              if (element.parentElement !== view.dom) continue;
              marked.push(element);
              if (marked.length >= MEASURE_CHUNK) break;
            }
            if (marked.length === 0) return;
            unobserved(() => {
              for (const element of marked) element.setAttribute("data-latex-measure", "");
            });
            // Lay the chunk out now, inside the idle period; it stays rendered
            // through the next frame, which records its size.
            void (marked.at(-1) as HTMLElement).offsetHeight;
            scheduleMeasure();
          };
          const scheduleMeasure = () => {
            if (
              disposed ||
              animation ||
              cancelMeasure ||
              cancelQuiet ||
              pagedLayoutProgress.has(view)
            )
              return;
            animation = requestAnimationFrame(() => {
              animation = 0;
              if (disposed) return;
              // A later native/fake API replacement must not change this request's owner.
              if (typeof window.requestIdleCallback === "function") {
                const cancel = window.cancelIdleCallback.bind(window);
                const request = window.requestIdleCallback(measure, { timeout: 1000 });
                cancelMeasure = () => cancel(request);
              } else {
                const cancel = window.clearTimeout.bind(window);
                const request = window.setTimeout(measure, 50);
                cancelMeasure = () => cancel(request);
              }
            });
          };
          // A formula or image finishing while its block is not rendered
          // changes the block's real height: measure that block again.
          const contentChanged = (event: Event) => {
            let block = event.target as Node | null;
            while (block && block.parentNode !== view.dom) block = block.parentNode;
            if (block instanceof Element && observed.has(block)) {
              unmeasured.add(block);
              scheduleMeasure();
            }
            // A formula's rendering lands in its shadow root inside a preview task;
            // resize delivery follows only at the next rendering update. Correct now,
            // so no later task or paint sees the reading line moved.
            const pending =
              event.type === "scient-latex-math-preview" &&
              (event as CustomEvent<{ pending?: boolean }>).detail?.pending;
            if (!pending) queueCorrection();
          };
          const readingLine = (event: Event) => {
            const { position, top } = (
              event as CustomEvent<{ position: number; top: number | null }>
            ).detail;
            const scroll = scroller();
            if (!scroll) return;
            let block: globalThis.Node | null = null;
            try {
              block = view.domAtPos(position).node;
            } catch {
              return;
            }
            while (block && block.parentNode !== view.dom) block = block.parentNode;
            if (!(block instanceof Element)) return;
            cancelAnimationFrame(frame);
            frame = 0;
            inputLine = true;
            anchor = {
              position,
              element: block,
              offset: 0,
              scrollTop: scroll.scrollTop,
              scale: scale(),
            };
            const line = top ?? anchorTop();
            if (line === null) {
              anchor = null;
              inputLine = false;
            } else anchor.offset = line - scroll.getBoundingClientRect().top;
            // The input's own scroll is not the reader moving.
            own = scroll.scrollTop;
          };
          // Continued typing on the same line's page reuses the anchor and reads no layout.
          const anchorWriting = (event: Event) => {
            const type = (event as InputEvent).inputType;
            if (
              inputLine ||
              !view.editable ||
              !view.hasFocus() ||
              !/^(insert|delete)/u.test(type) ||
              type === "insertFromDrop"
            )
              return;
            // The first page plan can set this line on another page or column.
            if (!latexPagedKey.getState(view.state)?.plan) {
              const { head } = view.state.selection;
              const box = scroller()?.getBoundingClientRect();
              const top = view.coordsAtPos(head).top;
              if (box && top >= box.top && top < box.bottom)
                anchorLatexReadingLine(view, head, top);
              return;
            }
            const line = writingLine(view.state);
            if (!line) return;
            const same = (other: typeof declined) =>
              !!other &&
              other.page === line.page &&
              other.column === line.column &&
              other.block === line.block;
            if ((anchor?.edit && same(anchor.edit)) || same(declined)) return;
            const scroll = scroller();
            const plan = latexPagedKey.getState(view.state)?.plan;
            if (!scroll || !plan) return;
            const box = scroll.getBoundingClientRect();
            const paper = view.dom.getBoundingClientRect();
            const zoom = paperZoom(view, paper);
            let top: number | null = null;
            try {
              top = view.coordsAtPos(line.position).top;
            } catch {
              // Not a text line: the line at the top stays the reading line.
            }
            const usable =
              top !== null &&
              top >= box.top &&
              top < box.bottom &&
              paper.top < box.top &&
              // An earlier page in view stays still; only the edited page's own glue may move.
              (box.top - paper.top) / zoom >=
                pagedSheetTop(plan, line.page) - plan.dimensions.gap &&
              !besideColumns(latexPagedKey.getState(view.state)!.geometry, line.at);
            if (!usable) {
              if (anchor?.edit) capture();
              declined = { page: line.page, column: line.column, block: line.block };
              return;
            }
            const element = view.nodeDOM(line.block);
            if (!(element instanceof Element)) return;
            cancelAnimationFrame(frame);
            frame = 0;
            declined = null;
            anchor = {
              position: line.position,
              element,
              offset: top! - box.top,
              scrollTop: scroll.scrollTop,
              scale: zoom,
              edit: { page: line.page, column: line.column, block: line.block },
            };
          };
          view.dom.addEventListener("beforeinput", anchorWriting);
          view.dom.addEventListener("scient-latex-math-preview", contentChanged);
          view.dom.addEventListener("load", contentChanged, true);
          view.dom.addEventListener("scient-latex-layout", correct);
          view.dom.addEventListener(READING_LINE, readingLine);
          attach();
          sync();
          scheduleMeasure();
          return {
            update(_view, previous) {
              attach();
              // Typing inside a block keeps the same top-level elements.
              if (structural || view.dom.children.length !== observed.size) {
                structural = false;
                sync();
                if (unmeasured.size) scheduleMeasure();
              }
              if (view.state.doc === previous.doc) return;
              const before = pending;
              pending = null;
              const changedAbove = affectsAnchor;
              affectsAnchor = false;
              const lost = editLost;
              editLost = false;
              if (before === "append") return;
              const scroll = scroller();
              // ProseMirror scrolled the caret into view: that is the new position.
              if (scroll && before !== null && scroll.scrollTop !== before) {
                if (inputLine) correct();
                else capture();
              }
              // Its block's top is not where the writing line was: read the line at the top.
              else if (lost) capture();
              // A mapped reading line is unaffected by prose edited below it.
              // Wrapping, page glue and asynchronous sizes are corrected by
              // layout/resize delivery, without a forced layout in this input.
              else if (changedAbove || anchor?.position === null) correct();
            },
            destroy() {
              disposed = true;
              view.dom.removeEventListener("drop", revealTarget, true);
              view.dom.removeEventListener("mousedown", revealTarget, true);
              actions.abort();
              cancelQuiet?.();
              cancelAnimationFrame(animation);
              cancelMeasure?.();
              cancelMeasure = undefined;
              // The view is going away: its observer is not restarted.
              for (const element of marked) element.removeAttribute("data-latex-measure");
              marked = [];
              view.dom.removeEventListener("beforeinput", anchorWriting);
              view.dom.removeEventListener("scient-latex-math-preview", contentChanged);
              view.dom.removeEventListener("load", contentChanged, true);
              view.dom.removeEventListener("scient-latex-layout", correct);
              view.dom.removeEventListener(READING_LINE, readingLine);
              cancelAnimationFrame(frame);
              for (const stop of observed.values()) stop();
              observed.clear();
              observedScroll?.removeEventListener("scroll", scrolled);
            },
          };
        },
      }),
    ];
  },
});
