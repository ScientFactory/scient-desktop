import type { MathRenderer } from "./nodes";
import type { InkDocument } from "@scientfactory/scientex/display";
import type { createLayout } from "./layout";
import { nativeLayout, semanticRow } from "./semantic";
import { slideHeight } from "./slides";

// Use the same entry boundaries for measuring and painting page gaps.
export const continuationEntries =
  ":scope > [data-ink-bibliography-key] + [data-ink-bibliography-key], :scope > :is(ol,ul) > li + li";

interface MeasurementOptions {
  paper: InkDocument;
  embedded?: boolean;
  browserProse?: boolean | undefined;
  renderMath?: MathRenderer | undefined;
  layer: HTMLElement;
  width: number;
  size: number;
  layout: ReturnType<typeof createLayout>;
  protectedContent: string;
  tops: readonly number[];
  viewportTop: () => number;
  onResize: (deltaAbove: number, first: number, last: number) => void;
}

export function measureDocument(
  {
    paper,
    embedded,
    browserProse,
    renderMath,
    layer,
    width,
    size,
    layout,
    protectedContent,
    tops,
    viewportTop,
    onResize,
  }: MeasurementOptions,
  previous?: readonly number[],
  previousWidth?: number,
) {
  // A run-in heading and its paragraph share the first line but remain
  // distinct source blocks. Both measurement and paint use the same indent.
  const runIns: boolean[] = Array(paper.length).fill(false);
  function runInWidth(index: number) {
    if (index < 0 || index + 1 >= paper.length) return 0;
    const heading = paper.block(index);
    if (
      !heading.heading ||
      heading.heading.level < 4 ||
      heading.heading.number ||
      heading.fields.length > 1 ||
      heading.fields[0]?.math
    )
      return 0;
    const next = paper.block(index + 1);
    if (next.display || !next.tree || next.protectedBlock || next.list || next.alignment) return 0;
    // A generated heading can contain one plain run with no writable field.
    const run =
      heading.tree?.kind === "row" && heading.tree.items.length === 1
        ? heading.tree.items[0]
        : undefined;
    // A caller-owned argument can have fixed words on either side.
    // Reserve the full rendered title, including noneditable punctuation.
    const title =
      run?.kind === "row" && run.items.every((item) => item.kind === "run" && !item.math)
        ? run.items.map((item) => (item.kind === "run" ? item.text : "")).join("")
        : (heading.fields[0]?.text ?? (run?.kind === "run" && !run.math ? run.text : ""));
    if (!title || /[\n\r\u0590-\u08ff]/u.test(title)) return 0;
    const indent = Math.ceil(layout.headingWidth(title, size) + size);
    return indent < width - 6 * size ? indent : 0;
  }
  function paragraphLayout(index: number) {
    return embedded ? paper.paragraphLayout?.(index) : undefined;
  }
  function styleRow(index: number, el: HTMLElement) {
    const paragraph = paragraphLayout(index);
    if (paragraph) {
      el.style.textIndent = paragraph.indent * size + "px";
      if (paragraph.gap) el.style.paddingBlockEnd = paragraph.gap * size + "px";
    }
    const indent = runInWidth(index);
    if (indent) {
      el.dataset.inkRunIn = "";
      // Only the before-skip consumes space. The title occupies the
      // reserved start of the following line, including at a page break.
      el.style.width = "max-content";
      el.style.zIndex = "1";
      el.style.fontSize = size + "px";
      el.style.lineHeight = "var(--scient-latex-line-height,1.28)";
      el.style.paddingBlock = "1.4em 0";
      el.style.height = "1.4em";
    } else {
      const start = runInWidth(index - 1);
      if (start) {
        el.style.textIndent = start + "px";
        el.style.paddingBlockStart = "0";
      }
    }
    return el;
  }
  // Measure note bodies separately. They stay inside their owning editable
  // row but consume space at the foot of its sheet.
  const noteHeights: number[] = Array(paper.length).fill(0);
  const displaySkips: number[] = Array(paper.length).fill(0);
  const proofSkips: ({ shrink: number[]; displays: Set<number> } | undefined)[] = Array(
    paper.length,
  );
  // A block that continues on another sheet keeps one display tree.
  // Cut positions are measured before any continuation gaps are applied.
  const headingInsets: (number | undefined)[] = Array(paper.length);
  const pageCuts: (number[] | undefined)[] = Array(paper.length);
  function measureBlockParts(index: number, el: HTMLElement) {
    runIns[index] = el.hasAttribute("data-ink-run-in");
    const notes = el.querySelector<HTMLElement>(":scope > [data-ink-notes]");
    const height = notes?.offsetHeight ?? 0;
    // Only the outer padding of a standalone equation is discardable.
    // The flex row includes the full formula, tag, and scrollable inset.
    const skip =
      embedded &&
      !height &&
      (el.firstElementChild?.hasAttribute("data-ink-equation") || el.hasAttribute("data-ink-proof"))
        ? Math.round(parseFloat(getComputedStyle(el).paddingBlockEnd))
        : 0;
    const changed = height !== (noteHeights[index] ?? 0) || skip !== (displaySkips[index] ?? 0);
    displaySkips[index] = skip;
    noteHeights[index] = height;
    const previous = pageCuts[index];
    headingInsets[index] =
      el.getAttribute("role") === "heading"
        ? // Use the same pixel rounding as offsetHeight and proof cuts.
          Math.round(parseFloat(getComputedStyle(el).paddingBlockStart))
        : undefined;
    let cuts: number[] | undefined;
    proofSkips[index] = undefined;
    if (!height && el.hasAttribute("data-ink-proof")) {
      cuts = [];
      const shrink: number[] = [];
      const displays = new Set<number>();
      proofSkips[index] = { shrink, displays };
      for (const display of el.querySelectorAll<HTMLElement>(
        "[data-ink-display],[data-ink-paragraph-gap]",
      )) {
        cuts.push(display.offsetTop, display.offsetTop + display.offsetHeight);
        // Keep paragraph boundaries visibly distinct when fitting the
        // last lines. Display skips allow more shrink than paragraph skips.
        if (display.hasAttribute("data-ink-paragraph-gap")) {
          shrink.push(0, Math.floor(display.offsetHeight / 3));
          continue;
        }
        if (display.offsetHeight) displays.add(shrink.length + 1);
        const child = display.firstElementChild;
        let room = 0;
        if (child?.localName === "math") room = parseFloat(getComputedStyle(child).marginBlockEnd);
        else if (child?.hasAttribute("data-ink-equation")) {
          const body = child.querySelector("[data-ink-scrollable]");
          if (body) room = parseFloat(getComputedStyle(body).paddingBlockEnd);
        }
        shrink.push(0, Math.max(0, Math.floor(room / 2)));
      }
    } else if (
      !height &&
      (el.hasAttribute("data-ink-bibliography") || el.hasAttribute("data-ink-list"))
    ) {
      // Keep the heading with the first reference and each label with
      // its complete entry. The last entry owns the list's trailing skip.
      cuts = [];
      for (const entry of el.querySelectorAll<HTMLElement>(continuationEntries)) {
        cuts.push(entry.offsetTop);
      }
    }
    pageCuts[index] = cuts?.length ? cuts : undefined;
    return (
      changed ||
      (cuts?.length ?? 0) !== (previous?.length ?? 0) ||
      !!cuts?.some((cut, j) => cut !== previous?.[j])
    );
  }
  // Interleave neither DOM reads nor canvas metrics with live row insertion.
  // Limit temporary nodes even on manuscripts consisting entirely of native rows.
  function measureRows(start: number, count: number) {
    const result = new Array<number>(count);
    const pending: { slot: number; el: HTMLElement }[] = [];
    function flush() {
      if (!pending.length) return;
      for (const { el } of pending) layer.append(el);
      for (const { slot, el } of pending) {
        result[slot] = el.offsetHeight;
        measureBlockParts(start + slot, el);
      }
      for (const { el } of pending) el.remove();
      pending.length = 0;
    }
    for (let slot = 0; slot < count; slot++) {
      const block = paper.block(start + slot);
      noteHeights[start + slot] = 0;
      if (nativeLayout(block, browserProse) || runInWidth(start + slot - 1)) {
        const el = styleRow(
          start + slot,
          semanticRow(block, width, protectedContent, size, undefined, renderMath),
        );
        el.style.position = "absolute";
        el.style.visibility = "hidden";
        pending.push({ slot, el });
        if (pending.length === 64) flush();
      } else {
        result[slot] = block.tree
          ? layout.measureHeight(
              block.tree,
              width,
              size,
              block.display,
              paragraphLayout(start + slot),
            )
          : block.pageBreak
            ? 0
            : 36;
      }
    }
    flush();
    return result;
  }

  const SYNC_NATIVE_BUDGET = 64;
  let heights: number[] = [];
  let measured: number[] = [];
  let hydrateTimer = 0;
  let lastHydration = 0;
  let resumeTimer: number | undefined;

  let cancelled = false;
  function cancelHydration() {
    window.clearTimeout(resumeTimer);
    resumeTimer = undefined;
    if (hydrateTimer) {
      cancelAnimationFrame(hydrateTimer);
      hydrateTimer = 0;
    }
  }

  function estimateBlockHeight(i: number, prevHeight?: number, prevWidth?: number): number {
    const block = paper.block(i);
    if (block.pageBreak) return 0;
    // Reuse Ink's text advances as an estimate for newly browser-shaped
    // paragraphs. The DOM still supplies the final height during hydration.
    if (!nativeLayout(block) && !runInWidth(i - 1)) {
      return block.tree
        ? layout.measureHeight(block.tree, width, size, block.display, paragraphLayout(i))
        : 36;
    }
    if (prevHeight && prevHeight > 0 && prevWidth && prevWidth > 0 && width > 0) {
      return Math.max(Math.round(size * 1.4), Math.round((prevHeight * prevWidth) / width));
    }
    if (block.table) {
      return Math.max(48, (block.table.cells.length + 1) * Math.round(size * 1.9));
    }
    if (block.figure || block.figureLayout) return 260;
    if (block.slide) return slideHeight(block.slide, width) + 20;
    let chars = 0;
    for (const f of block.fields) chars += f.text.length;
    if (block.title) for (const line of block.title) chars += line.length;
    const charsPerLine = Math.max(20, width / (size * 0.55));
    const lines = Math.max(1, Math.ceil(chars / charsPerLine));
    return Math.round(lines * size * 1.55 + 12);
  }

  let cursor = 0;
  let batchSize = 16;
  let suspended = false;
  function hydrateNextChunk() {
    hydrateTimer = 0;
    if (cancelled) return;
    // Visual stays mounted behind Source. A display:none ancestor makes every
    // native row measure zero. Leave the cursor on the first unmeasured row.
    if (!layer.getClientRects().length) {
      suspended = true;
      return;
    }
    const started = performance.now();
    lastHydration = started;
    const pending: { index: number; el: HTMLElement }[] = [];
    for (; cursor < paper.length; cursor++) {
      const i = cursor;
      if (measured[i]) continue;
      if (pending.length >= batchSize || (pending.length && performance.now() - started >= 3))
        break;
      const block = paper.block(i);
      if (nativeLayout(block, browserProse) || runInWidth(i - 1)) {
        const el = styleRow(
          i,
          semanticRow(block, width, protectedContent, size, undefined, renderMath),
        );
        el.style.position = "absolute";
        el.style.visibility = "hidden";
        pending.push({ index: i, el });
      } else {
        heights[i] = block.tree
          ? layout.measureHeight(block.tree, width, size, block.display, paragraphLayout(i))
          : block.pageBreak
            ? 0
            : 36;
        measured[i] = 1;
      }
    }
    let first = paper.length,
      last = -1;
    let deltaAbove = 0;
    if (pending.length) {
      for (const { el } of pending) layer.append(el);
      for (const { index, el } of pending) {
        const actual = el.offsetHeight;
        measured[index] = 1;
        if (measureBlockParts(index, el) || actual !== heights[index]) {
          if (tops[index] !== undefined && tops[index]! + heights[index]! <= viewportTop()) {
            deltaAbove += actual - heights[index]!;
          }
          heights[index] = actual;
          first = Math.min(first, index);
          last = index;
        }
      }
      for (const { el } of pending) el.remove();
    }

    if (last >= 0) onResize(deltaAbove, first, last);
    // Include forced layout, pagination and the viewport update in the cost.
    // Reduce the next batch when native rows are expensive, recover gradually.
    if (pending.length) {
      const elapsed = performance.now() - started;
      if (elapsed > 5) batchSize = Math.max(1, Math.floor((pending.length * 5) / elapsed));
      else if (elapsed < 3) batchSize = Math.min(16, batchSize + 1);
    }
    if (!cancelled && cursor < paper.length) {
      hydrateTimer = requestAnimationFrame(hydrateNextChunk);
    }
  }

  function initHeights(prevHeights?: readonly number[], prevWidth?: number) {
    cancelHydration();
    const len = paper.length;
    let nativeCount = 0;
    for (let i = 0; i < len; i++) {
      if (nativeLayout(paper.block(i), browserProse) || runInWidth(i - 1)) {
        nativeCount++;
        if (nativeCount > SYNC_NATIVE_BUDGET) break;
      }
    }
    const visible = layer.getClientRects().length > 0;
    if (visible && nativeCount <= SYNC_NATIVE_BUDGET) {
      heights = measureRows(0, len);
      measured = new Array<number>(len).fill(1);
      return;
    }
    heights = new Array<number>(len);
    measured = new Array<number>(len);
    const sameCount = prevHeights?.length === len;
    for (let i = 0; i < len; i++) {
      const block = paper.block(i);
      if (nativeLayout(block, browserProse) || runInWidth(i - 1)) {
        heights[i] = estimateBlockHeight(i, sameCount ? prevHeights[i] : undefined, prevWidth);
        measured[i] = 0;
      } else {
        heights[i] = block.tree
          ? layout.measureHeight(block.tree, width, size, block.display, paragraphLayout(i))
          : block.pageBreak
            ? 0
            : 36;
        measured[i] = 1;
      }
    }
    // Measure an initial window synchronously so visible content is exact on frame 1.
    let visStart = 0;
    if (tops.length === len && viewportTop() > 0) {
      let lo = 0,
        hi = len;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (tops[mid]! + heights[mid]! < viewportTop()) lo = mid + 1;
        else hi = mid;
      }
      visStart = Math.max(0, lo - 4);
    }
    const visCount = Math.min(len - visStart, 32);
    if (visible && visCount > 0) {
      const exact = measureRows(visStart, visCount);
      for (let k = 0; k < visCount; k++) {
        heights[visStart + k] = exact[k]!;
        measured[visStart + k] = 1;
      }
    }
    hydrateTimer = requestAnimationFrame(hydrateNextChunk);
  }

  initHeights(previous, previousWidth);
  return {
    heights,
    measured,
    measureRows,
    paragraphLayout,
    styleRow,
    runInWidth,
    runIns,
    noteHeights,
    displaySkips,
    proofSkips,
    pageCuts,
    headingInsets,
    measureBlockParts,
    // Visible rows are measured during the edit. Avoid forcing layout for
    // distant rows in the same frame as typing. Keep making bounded progress
    // even during continuous typing, without a timer per keystroke.
    yieldToInput() {
      if (!hydrateTimer || resumeTimer !== undefined || performance.now() - lastHydration >= 240)
        return;
      cancelAnimationFrame(hydrateTimer);
      hydrateTimer = 0;
      resumeTimer = window.setTimeout(() => {
        resumeTimer = undefined;
        if (!cancelled) hydrateTimer = requestAnimationFrame(hydrateNextChunk);
      }, 120);
    },
    resume() {
      if (!cancelled && suspended && !hydrateTimer) {
        suspended = false;
        hydrateTimer = requestAnimationFrame(hydrateNextChunk);
      }
    },
    splice(start: number, remove: number, count: number) {
      cursor = Math.min(cursor, start);
      const empty = new Array<undefined>(count).fill(undefined);
      const zeros = new Array<number>(count).fill(0);
      noteHeights.splice(start, remove, ...zeros);
      displaySkips.splice(start, remove, ...zeros);
      runIns.splice(start, remove, ...new Array<boolean>(count).fill(false));
      headingInsets.splice(start, remove, ...empty);
      proofSkips.splice(start, remove, ...empty);
      pageCuts.splice(start, remove, ...empty);
      heights.splice(start, remove, ...measureRows(start, count));
      measured.splice(start, remove, ...new Array<number>(count).fill(1));
    },
    cancel() {
      cancelled = true;
      cancelHydration();
    },
  };
}
