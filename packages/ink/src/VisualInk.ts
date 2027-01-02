import { richProse } from "./ink/richProse";
import { moveToLineBoundary } from "./ink/lineBoundary";
import { literalParagraph, nativeProse, survivingParagraph } from "./ink/nativeProse";
import { observePortals } from "./ink/portals";
import { caretBounds, editingBounds, guideMargin } from "./ink/mathGuides";
import { adjacentLine, caretEdge, lineBoundary, lineCaret } from "./ink/lineNavigation";
import { verticalMathField } from "./ink/mathNavigation";
import { citationAt, type MathRenderer } from "./ink/nodes";
import { createHighlights, printedRange } from "./ink/highlights";
import { fieldRange } from "./ink/fieldRange";
import { readViewState, type InkViewState } from "./ink/viewState";
import { bindClipboard } from "./ink/clipboard";
import { measureDocument } from "./ink/measure";
import { createPagination, paginateRows } from "./ink/pagination";
import { pointerHit, pointAtStop, pointBefore, verticalStop, wordBoundsAt } from "./ink/hitTest";
import { createSearch } from "./ink/search";
import { documentStats } from "./ink/documentStats";
import { closestStop, createLayout, drawParagraph, type Paragraph } from "./ink/layout";
import { nativeLayout, semanticRow } from "./ink/semantic";
import type {
  InkAction,
  InkChoice,
  InkCodeTheme,
  InkCitation,
  InkCommand,
  InkDocument,
  InkSelection,
  InkPoint,
} from "@scientfactory/scientex/display";

export type { InkViewState } from "./ink/viewState";
export type { InkOutlineEntry } from "./ink/documentStats";
export type { InkSearchState } from "./ink/search";

export interface InkPageMetrics {
  readonly paperWidth: number;
  readonly paperHeight: number;
  readonly marginTop: number;
  readonly marginBottom: number;
  readonly marginLeft: number;
  readonly marginRight: number;
  readonly gap: number;
  readonly fontSize: number;
}

export interface InkControls {
  readonly onUnavailable?: () => void;
  readonly renderMath?: MathRenderer;
  /** Optional shared worker port for session-only clipboard transfers across windows. */
  readonly clipboardPort?: MessagePort | undefined;
  readonly figures?: (targets: Map<number, HTMLElement>) => void;
  readonly highlightListing?: (element: HTMLElement, theme: InkCodeTheme) => void;
  readonly artworks?: (targets: Map<string, HTMLElement>) => void;
  readonly labels?: Readonly<
    Partial<Record<InkAction | "commands", string>> &
      Record<"failed" | "numerator" | "denominator" | "row" | "column", string>
  >;
  /** Render Ink's standalone button strip when true (default when labels and transform are present). */
  readonly toolbar?: boolean;
  /** External scroll host when embedded inside VisualPaper. */
  readonly scrollContainer?: HTMLElement | null;
  /** Page geometry matching the host paper presentation. */
  readonly pageMetrics?: InkPageMetrics;
  /** Disable mutations while preserving viewing, selection, copy and navigation. */
  readonly readOnly?: boolean;
  readonly onPageChange?: (page: number, pageCount: number) => void;
  readonly onLayoutChange?: (totalHeight: number) => void;
  readonly onBlockFocus?: (blockIndex: number) => void;
  readonly onPointFocus?: (point: InkPoint) => void;
  readonly onDoubleClickPoint?: (
    point: InkPoint,
    endCaret: number,
    modifiers: { readonly altKey: boolean; readonly ctrlKey: boolean; readonly metaKey: boolean },
  ) => void;
  readonly followCitation?: (
    citation: InkCitation,
    index: number | null,
    event: MouseEvent | KeyboardEvent,
    readOnly: boolean,
  ) => ((at: { x: number; y: number }) => void) | undefined;
  readonly onReferenceReturn?: (target: { back: () => void } | null) => void;
  readonly onInspectBlock?: (blockIndex: number, artwork?: HTMLElement) => void;
  readonly writing: string;
  readonly formula: string;
  readonly protectedContent: string;
  readonly refused: string;
  readonly unstored: string;
  readonly hold: (value: string | null) => boolean;
  readonly editing: (active: boolean) => void;
}

const graphemeSegmenter = new Intl.Segmenter();
let completionId = 0;

// One native input owns composition, clipboard and selection. Its position
// follows a display stop, independent of the lifetime of the painted sheet.
export function mountInk(host: HTMLElement, initialPaper: InkDocument, controls: InkControls) {
  let paper = initialPaper;
  const embedded = Boolean(controls.scrollContainer);
  const showToolbar =
    controls.toolbar !== undefined ? controls.toolbar : Boolean(controls.labels && paper.transform);

  const scroll = controls.scrollContainer ?? document.createElement("div");
  scroll.dataset.scientInk = "true";
  if (!embedded) {
    scroll.style.cssText =
      "height:100%;width:100%;overflow:auto;position:relative;overflow-anchor:none;background:#d9dee5;color:#142233";
  } else {
    host.dataset.paged = "";
  }

  const layer = document.createElement("div");
  layer.style.cssText = embedded
    ? "position:relative;width:100%;background:transparent"
    : "position:relative;margin:auto;background:white";

  const sheets = document.createElement("div");
  if (embedded) sheets.className = "scient-latex-page-sheets";

  const input = document.createElement("textarea");
  input.dataset.inkWriting = "";
  const pending = document.createElement("span");
  pending.dataset.inkPreview = "true";
  const commandPopup = document.createElement("div");
  commandPopup.className = "scient-latex-command-completion";
  commandPopup.style.cssText =
    "position:absolute;z-index:5;display:flex;flex-direction:column;box-sizing:border-box;width:max-content;min-width:10em;max-width:100%;overflow:hidden;direction:ltr;background:var(--popover,Canvas);color:var(--popover-foreground,CanvasText);font:12px/1.4 system-ui;text-align:left";
  pending.style.cssText =
    "flex:none;pointer-events:none;white-space:pre;overflow:hidden;text-overflow:ellipsis;padding:3px 6px;font-family:var(--font-mono,monospace);border-bottom:1px solid var(--border,#ddd)";
  commandPopup.append(pending);
  const choices = document.createElement("div");
  choices.setAttribute("role", "listbox");
  choices.dataset.inkChoices = "";
  choices.id = "ink-choices-" + ++completionId;
  choices.setAttribute("aria-label", controls.formula);
  choices.style.cssText = "position:relative;overflow:auto;overscroll-behavior:contain";
  let choiceIndex = 0;
  function selectChoice(index: number) {
    const count = choices.childElementCount;
    if (!count) return;
    choiceIndex = (index + count) % count;
    input.setAttribute("aria-activedescendant", choices.id + "-" + choiceIndex);
    Array.from(choices.children).forEach((child, j) => {
      child.setAttribute("aria-selected", String(j === choiceIndex));
      if (j === choiceIndex) {
        const row = child as HTMLElement;
        if (row.offsetTop < choices.scrollTop) choices.scrollTop = row.offsetTop;
        else if (row.offsetTop + row.offsetHeight > choices.scrollTop + choices.clientHeight)
          choices.scrollTop = row.offsetTop + row.offsetHeight - choices.clientHeight;
      }
    });
  }
  let completions: readonly InkChoice[] = [];
  function acceptChoice(index: number) {
    const option = completions[index];
    if (option) input.setRangeText(option.insert, option.from, option.to, "end");
    else input.setRangeText(" ", input.selectionStart, input.selectionEnd, "end");
    commit();
  }
  function showChoices(options: readonly InkChoice[]) {
    completions = options;
    choices.replaceChildren();
    if (!options.length) {
      hideChoices();
      placePopup(commandPopup);
      return;
    }
    input.setAttribute("aria-controls", choices.id);
    for (const [index, option] of options.entries()) {
      const row = document.createElement("button");
      row.type = "button";
      row.id = choices.id + "-" + index;
      row.tabIndex = -1;
      row.setAttribute("role", "option");
      row.textContent = option.label;
      row.style.cssText = "display:block;width:100%;text-align:left;cursor:pointer";
      row.onpointerdown = (e) => {
        e.preventDefault();
        e.stopPropagation();
      };
      row.onclick = () => acceptChoice(index);
      choices.append(row);
    }
    commandPopup.append(choices);
    placePopup(commandPopup);
    choices.scrollTop = 0;
    selectChoice(0);
  }
  function placePopup(popup: HTMLElement) {
    const x = input.offsetLeft,
      above = input.offsetTop - 4,
      below = above + input.offsetHeight + 8;
    const left = Math.max(0, viewport.left + 4);
    const right = Math.min(layer.clientWidth, viewport.right - 4);
    popup.style.maxWidth = Math.max(0, right - left) + "px";
    popup.style.maxHeight =
      Math.max(48, Math.min(300, Math.max(above - viewport.top, viewport.bottom - below))) + "px";
    popup.style.left = Math.max(left, Math.min(x, right - popup.offsetWidth)) + "px";
    popup.style.top =
      (below + popup.offsetHeight <= viewport.bottom ||
      below - viewport.top < viewport.bottom - above
        ? below
        : Math.max(0, above - popup.offsetHeight)) + "px";
  }
  function hideChoices() {
    input.removeAttribute("aria-controls");
    input.removeAttribute("aria-activedescendant");
    completions = [];
    choices.remove();
  }
  function clearPending() {
    hideChoices();
    commandPopup.remove();
    refused = false;
  }
  const notice = document.createElement("div");
  notice.setAttribute("role", "alert");
  notice.style.cssText =
    "position:absolute;z-index:3;width:max-content;max-width:100%;box-sizing:border-box;overflow:auto;border:1px solid var(--border,#ccc);border-radius:6px;box-shadow:0 3px 12px #0002;background:var(--popover,Canvas);color:var(--popover-foreground,CanvasText);padding:6px 8px;font:12px/1.4 system-ui;white-space:normal";
  let recovered = false;
  notice.hidden = true;
  input.rows = 1;
  // Wrapping belongs to the canvas. A two-pixel input would make End stop after one letter.
  input.wrap = "off";
  input.spellcheck = false;
  input.autocapitalize = "off";
  let isReadOnly = Boolean(controls.readOnly);
  scroll.dataset.inkEditable = String(!isReadOnly);
  input.readOnly = isReadOnly;
  input.setAttribute("aria-label", controls.writing);
  // The keyboard input follows the caret. A second press there must still
  // reach the painted text, including when it starts a double-click drag.
  const caretStyle =
    "position:absolute;opacity:0;pointer-events:none;width:2px;resize:none;padding:0;border:0;z-index:1;overflow:hidden";
  input.style.cssText = caretStyle;
  const prose = nativeProse(input, caretStyle);
  const rich = richProse(input, {
    start: startComposition,
    end: endComposition,
    change: selectionChanged,
    select(a, b) {
      if (
        !active ||
        composing ||
        refused ||
        a.block !== active.block ||
        b.block !== active.block ||
        version !== paper.revision
      )
        return false;
      if (a.field === b.field) {
        if (selection || active.field !== b.field) stateCache = null;
        active = b;
        selection = undefined;
        return true;
      }
      const backward = pointBefore(b, a);
      const from = backward ? b : a,
        to = backward ? a : b;
      if (
        selection &&
        input.value &&
        input.selectionStart === 0 &&
        input.selectionEnd === input.value.length &&
        selection.anchor.field === a.field &&
        selection.anchor.caret === a.caret &&
        selection.head.field === b.field &&
        selection.head.caret === b.caret
      )
        return true;
      const text = paper.selection?.(version, from, to);
      if (text == null) return false;
      active = b;
      selection = { anchor: a, head: b, from, to };
      input.value = text;
      input.setSelectionRange(0, text.length, backward ? "backward" : "forward");
      stateCache = null;
      return true;
    },
    blur() {
      if (composing) endComposition();
      leaveEditor();
    },
    commit,
  });
  function focused() {
    return document.activeElement === input || rich.active;
  }
  function focusInput(options: FocusOptions = { preventScroll: true }) {
    if (!focused()) input.focus(options);
  }
  input.dir = "auto";
  if (showToolbar && controls.labels && paper.transform)
    input.setAttribute("aria-keyshortcuts", "Alt+F10");
  const marks = document.createElement("div");
  marks.style.cssText = "pointer-events:none;position:absolute;inset:0;z-index:1";
  const searchMarks = document.createElement("div");
  searchMarks.style.cssText = "pointer-events:none;position:absolute;inset:0;z-index:1";
  layer.append(sheets, searchMarks, input, marks, notice);
  if (embedded) host.append(layer);
  else scroll.append(layer);

  const toolbar = document.createElement("div");
  toolbar.style.cssText =
    "height:38px;display:flex;align-items:center;gap:8px;white-space:nowrap;overflow:auto";
  toolbar.setAttribute("role", "group");
  if (controls.labels?.commands) toolbar.setAttribute("aria-label", controls.labels.commands);
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  if (showToolbar) {
    if (!embedded) scroll.style.height = "calc(100% - 38px)";
    host.append(toolbar);
  }
  if (!embedded) host.append(scroll);

  let metrics = controls.pageMetrics;
  let marginLeft = metrics?.marginLeft ?? 48;
  let marginRight = metrics?.marginRight ?? 48;
  let marginTop = metrics?.marginTop ?? 48;
  let marginBottom = metrics?.marginBottom ?? 48;
  let pageGap = metrics?.gap ?? 24;
  let pageHeight = metrics
    ? Math.max(100, metrics.paperHeight - metrics.marginTop - metrics.marginBottom)
    : (paper.page?.height ?? 960);
  let size = metrics?.fontSize ?? paper.page?.size ?? 21;

  function measureWidth() {
    if (metrics) return Math.max(160, Math.round(metrics.paperWidth - marginLeft - marginRight));
    return Math.min(paper.page?.width ?? 644, Math.max(160, scroll.clientWidth - 2 * marginLeft));
  }
  let width = measureWidth();
  if (!embedded) layer.style.width = width + marginLeft + marginRight + "px";

  function currentScale(rect = layer.getBoundingClientRect()) {
    // The host may be narrower than the nominal sheet (split view, padding
    // or a scrollbar). Only a transform should scale vertical coordinates.
    const w = Number.parseFloat(getComputedStyle(layer).width) || layer.offsetWidth;
    return rect.width > 0 && w > 0 ? rect.width / w : 1;
  }

  let shown = "";
  const listeners = new Set<() => void>();
  let stateCache: InkViewState | null = null;
  function emitState() {
    stateCache = null;
    for (const listener of listeners) listener();
  }

  function unavailable(): false {
    status.textContent = controls.labels?.failed ?? controls.refused;
    controls.onUnavailable?.();
    return false;
  }

  function apply(action: InkAction): boolean {
    if (isReadOnly || !active || detached || refused || composing) return false;
    rich.read();
    if (selection) return unavailable();
    const point = { ...active, caret: input.selectionStart };
    focusInput();
    const ok = Boolean(paper.transform?.(version, point, input.selectionEnd, action));
    if (!ok) unavailable();
    emitState();
    return ok;
  }

  function runCommand(cmd: InkCommand): boolean {
    if (isReadOnly || detached || refused || composing) return false;
    if (!active) move(1);
    if (!active) return false;
    rich.read();
    if (selection) return unavailable();
    const point = { ...active, caret: input.selectionStart };
    focusInput();
    const ok = Boolean(paper.command?.(version, point, input.selectionEnd, cmd));
    if (!ok) unavailable();
    emitState();
    return ok;
  }

  function tools() {
    emitState();
    if (!showToolbar) return;
    const labels = controls.labels;
    if (!labels || !active || !paper.actions) return;
    const list =
      refused || composing || selection
        ? []
        : paper.actions({ ...active, caret: input.selectionStart });
    const key = list.join(",");
    if (key === shown) return;
    shown = key;
    toolbar.replaceChildren();
    for (const action of list) {
      const label = labels[action];
      if (!label) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.dataset.inkAction = action;
      button.style.cssText = "padding:3px 6px;border:1px solid;border-radius:4px";
      button.onmousedown = (e) => e.preventDefault();
      button.onclick = () => apply(action);
      toolbar.append(button);
    }
    toolbar.append(status);
  }
  toolbar.onkeydown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      focusInput();
    }
  };

  const measureContext = document.createElement("canvas").getContext("2d")!;
  function paperLayout() {
    const style = getComputedStyle(host);
    const latin = style
      .getPropertyValue("--scient-latex-font-family")
      .includes("Latin Modern Roman");
    layer.style.setProperty(
      "--ink-heading-font",
      latin ? '"Latin Modern Heading", "Latin Modern Roman", serif' : "inherit",
    );
    // Match the fractional advances used by the PDF even on platforms
    // that round glyph metrics to the device pixel by default.
    layer.style.textRendering = latin ? "geometricPrecision" : "";
    measureContext.textRendering = latin ? "geometricPrecision" : "auto";
    layer.toggleAttribute("data-ink-latin-modern", latin);
    layer.style.setProperty("--ink-inline-math", latin ? '"Latin Modern Math", math' : "math");
    layer.style.setProperty(
      "--ink-title-font",
      latin ? '"Latin Modern Title", "Latin Modern Roman", serif' : "inherit",
    );
    return createLayout(
      measureContext,
      style.getPropertyValue("--scient-latex-font-family").trim(),
      parseFloat(style.getPropertyValue("--scient-latex-line-height")) || undefined,
    );
  }
  let layout = paperLayout();
  let lastRenderScrollTop = -1;
  let scrollRaf = 0;
  let pointerMoveRaf = 0;
  let pendingPointerMove: { clientX: number; clientY: number; buttons: number } | null = null;
  let viewport = { left: 0, top: 0, right: 0, bottom: 0 };

  const pagination = createPagination();
  const {
    tops,
    pages,
    pageStarts,
    pageHeights,
    firstOnPage,
    noteTops,
    pageFirstNote,
    paintedHeights,
    applyPageGaps,
  } = pagination;
  let totalPages = 1;
  let visiblePage = 1;

  function measure(prevHeights?: readonly number[], prevWidth?: number) {
    return measureDocument(
      {
        paper,
        embedded,
        layer,
        width,
        size,
        layout,
        protectedContent: controls.protectedContent,
        renderMath: controls.renderMath,
        tops,
        viewportTop: () => viewport.top,
        onResize(first, last) {
          const caret = visibleCaretAnchor();
          const anchor = caret ?? readingAnchor();
          paginate(first, last);
          if (anchor) scrollToAnchor(anchor);
          render();
          if (caret) position(false);
        },
      },
      prevHeights,
      prevWidth,
    );
  }
  let measurement = measure();
  let { heights, measured } = measurement;
  function initHeights(prevHeights?: readonly number[], prevWidth?: number) {
    measurement.cancel();
    measurement = measure(prevHeights, prevWidth);
    ({ heights, measured } = measurement);
  }

  let stats = documentStats(paper);

  const gaps = document.createElement("div");
  if (!embedded) layer.prepend(gaps);

  function paginate(first?: number, last = first) {
    const result = paginateRows(
      pagination,
      { paper, measurement, embedded, marginTop, marginBottom, pageHeight, pageGap, size },
      first,
      last,
    );
    if (!result) return;
    const { page, separators, totalHeight } = result;
    totalPages = page;
    if (separators) gaps.replaceChildren(separators);
    layer.style.height = totalHeight + "px";
    if (embedded) {
      host.style.setProperty("--scient-paged-height", totalHeight + "px");
      controls.onLayoutChange?.(totalHeight);
    }
    controls.onPageChange?.(Math.min(visiblePage, totalPages), totalPages);
  }
  paginate();

  const painted = new Map<number, { element: HTMLElement; plan: Paragraph | null }>();
  const paintedSheets = new Map<number, HTMLDivElement>();
  // Keep a small cache for reversing scroll direction. No hidden controls
  // stay mounted. Never reuse a bitmap containing the caret or a selection.
  const recent = new Map<number, { element: HTMLCanvasElement; plan: Paragraph }>();
  // Only recycle canvases after eviction from the reverse-scroll cache.
  // They own no active row. Rebuild both the accessibility tree and pixels.
  const spareCanvases: HTMLCanvasElement[] = [];
  function takeCanvas(plan: Paragraph) {
    // Resizing a bitmap discards the drawing surface. Most prose and inline
    // math rows use a small set of heights, even at fractional device scales.
    const ratio = window.devicePixelRatio || 1;
    const width = Math.ceil(plan.width * ratio);
    const height = Math.ceil(plan.height * ratio);
    const index = spareCanvases.findIndex((c) => c.width === width && c.height === height);
    if (index >= 0) return spareCanvases.splice(index, 1)[0]!;
    return spareCanvases.pop() ?? document.createElement("canvas");
  }
  let active: InkPoint | undefined;
  let selection:
    | (import("@scientfactory/scientex/display").InkSelection & {
        anchor: InkPoint;
        head: InkPoint;
      })
    | undefined;
  let drag: { anchor: InkPoint; word?: InkSelection } | undefined;
  // The horizontal position kept by consecutive vertical moves, in layer pixels.
  let verticalColumn: number | undefined;
  // End leaves the caret after the last character of a wrapped line, an offset
  // that is otherwise painted at the start of the next one.
  let atLineEnd = false;
  let wordExtended = false;
  let scopeHistory: { anchor: InkPoint; head: InkPoint; range: InkSelection | undefined }[] = [];
  let enteredContent = false;

  const search = createSearch();
  const { currentSearchState, matchesInBlock } = search;
  function bounds(i: number) {
    if (!selection || i < selection.from.block || i > selection.to.block) return null;
    return printedRange(paper.block(i).fields, i, selection);
  }
  let conversion: number | undefined;
  let detached = false;
  let version = paper.revision;
  let composing = false,
    refused = false;
  function planFor(i: number) {
    const b = paper.block(i);
    return b.tree && !nativeLayout(b) && !measurement.runInWidth(i - 1)
      ? layout.layout(b.tree, width, size, b.display, measurement.paragraphLayout(i))
      : null;
  }
  function describeCanvas(canvas: HTMLElement, i: number, plan: Paragraph) {
    const block = paper.block(i);
    if (block.fields.some((f) => f.math)) {
      // Supply a structured equivalent of the drawing to assistive technology.
      canvas.removeAttribute("aria-label");
      canvas.replaceChildren(semanticRow(block, width, controls.protectedContent, size));
    } else {
      if (canvas.firstChild) canvas.replaceChildren();
      let label = "";
      for (const g of plan.glyphs) label += g.text;
      if (canvas.getAttribute("aria-label") !== label) canvas.setAttribute("aria-label", label);
    }
  }
  function paint(i: number, plan: Paragraph, canvas: HTMLCanvasElement) {
    const ratio = window.devicePixelRatio || 1;
    if (canvas.width !== Math.ceil(plan.width * ratio))
      canvas.width = Math.ceil(plan.width * ratio);
    if (canvas.height !== Math.ceil(plan.height * ratio))
      canvas.height = Math.ceil(plan.height * ratio);
    canvas.style.width = plan.width + "px";
    canvas.style.height = plan.height + "px";
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, canvas.width / ratio, canvas.height / ratio);
    const hits = matchesInBlock(i);
    if (hits.length) {
      const fields = paper.block(i).fields;
      for (const hit of hits) {
        const f = fields[hit.field];
        if (!f) continue;
        const a = f.from + hit.from,
          b = f.from + hit.to;
        ctx.fillStyle = hit.active ? "#f59e0b88" : "#fde04788";
        for (const g of plan.glyphs)
          if (g.offset >= a && g.offset < b)
            ctx.fillRect(g.x, g.y - size * 0.82, g.width, size * 1.15);
      }
    }
    const range = bounds(i);
    if (active && (range || active.block === i) && document.activeElement === input) {
      const field = paper.block(i).fields[range ? 0 : active.field]!;
      const a = range ? range.from : field.from + input.selectionStart,
        b = range ? range.to : field.from + input.selectionEnd;
      ctx.fillStyle = "#bfdcff";
      if (a !== b) {
        for (const g of plan.glyphs)
          if (g.offset >= a && g.offset < b)
            ctx.fillRect(g.x, g.y - size * 0.82, g.width, size * 1.15);
      } else {
        const stop = plan.stops.find((s) => s.offset === a);
        ctx.fillStyle = "#185fb0";
        if (stop) ctx.fillRect(stop.x, stop.y - stop.size * 0.8, 1.5, stop.size);
      }
    }
    drawParagraph(ctx, plan);
  }

  const { highlightSearchNative, highlightSelection } = createHighlights(
    layer,
    painted,
    currentScale,
    searchMarks,
    marks,
    search,
  );
  function highlightNativeRange() {
    highlightSelection(paper, document.activeElement === input ? selection : undefined);
  }
  function repaint(i: number) {
    const row = painted.get(i);
    if (row?.plan) paint(i, row.plan, row.element as HTMLCanvasElement);
  }
  // A width change can move the active row outside the virtual window before
  // position() can find it. Include page gaps when restoring its screen position.
  function visibleCaretAnchor() {
    if (!active || !focused() || selection || refused) return;
    const row = painted.get(active.block);
    if (!row) return;
    const bounds = row.element.getBoundingClientRect();
    const viewport = scroll.getBoundingClientRect();
    if (bounds.bottom <= viewport.top || bounds.top >= viewport.bottom) return;
    return { block: active.block, offset: (bounds.top - viewport.top) / currentScale() };
  }
  // Row heights are estimates until the browser lays the rows out, and a
  // correction also moves later page breaks. Hold the place the reader went
  // to until they scroll. Picking a new row after each correction would
  // drift by a page gap at a time.
  type Anchor = { block: number; offset: number } | { page: number };
  let reading: { anchor: Anchor; scrollTop: number } | undefined;
  function anchorY(anchor: Anchor) {
    return "page" in anchor
      ? Math.max(0, pageStarts[Math.min(anchor.page, totalPages) - 1]! - 12)
      : tops[anchor.block]! - anchor.offset;
  }
  function readingAnchor(): Anchor | undefined {
    if (scroll.scrollTop <= 0) return (reading = undefined);
    if (reading?.scrollTop === scroll.scrollTop) return reading.anchor;
    const top = embedded
      ? (scroll.getBoundingClientRect().top - layer.getBoundingClientRect().top) / currentScale()
      : scroll.scrollTop;
    let low = 0,
      high = paper.length - 1;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (tops[mid]! + paintedHeights[mid]! <= top) low = mid + 1;
      else high = mid;
    }
    return { block: low, offset: tops[low]! - top };
  }
  function scrollToAnchor(anchor: Anchor) {
    scrollToLayerY(anchorY(anchor));
    reading = { anchor, scrollTop: scroll.scrollTop };
  }
  function scrollToLayerY(yInLayer: number) {
    let delta = yInLayer - scroll.scrollTop;
    if (embedded) {
      const scale = currentScale();
      const sRect = scroll.getBoundingClientRect();
      const lRect = layer.getBoundingClientRect();
      delta = lRect.top - sRect.top + yInLayer * scale;
    }
    // Writing even the same scrollTop cancels a smooth scroll in progress.
    if (Math.abs(delta) >= 0.5) scroll.scrollTop += delta;
  }
  let lastStart = -1,
    lastEnd = -1,
    lastDirection = "";
  function mathBox(
    left: number,
    top: number,
    width: number,
    height: number,
    vacant = false,
    fraction = false,
    padding?: { x: number; y: number },
  ) {
    const box = document.createElement("div");
    box.dataset.inkMathBox = "";
    if (vacant) box.dataset.guide = "vacant";
    box.className = "scient-latex-scope-outline";
    box.style.cssText = "position:absolute;pointer-events:none";
    box.style.setProperty("--scient-scope-pixel", 1 / currentScale() + "px");
    const pad = padding?.x ?? guideMargin(height);
    // Compact fractions in a matrix leave less vertical clearance than
    // ordinary text. Keep the corners clear of the bar and adjacent rows.
    const vertical = padding?.y ?? (fraction ? Math.min(pad, height * 0.12) : pad);
    Object.assign(box.style, {
      left: left - pad + "px",
      top: top - vertical + "px",
      width: width + 2 * pad + "px",
      height: height + 2 * vertical + "px",
    });
    marks.append(box);
  }
  let currentEmpty: Element | null = null;
  function syncProse() {
    const row = active && painted.get(active.block);
    if (
      !active ||
      !row ||
      row.plan ||
      selection ||
      refused ||
      document.activeElement !== input ||
      !literalParagraph(paper.block(active.block))
    ) {
      prose.reset();
      return false;
    }
    prose.place(row.element);
    return true;
  }
  // A paragraph can be taller than the viewport. Show the line being edited,
  // never the whole row.
  function revealCaret(edge = active && caretRect(headPoint(active))) {
    if (!edge) return;
    const box = scroll.getBoundingClientRect();
    if (edge.top < box.top) scroll.scrollTop += edge.top - box.top;
    else if (edge.bottom > box.bottom) scroll.scrollTop += edge.bottom - box.bottom;
  }
  function headPoint(point: InkPoint): InkPoint {
    return (
      selection?.head ?? {
        ...point,
        caret: input.selectionDirection === "backward" ? input.selectionStart : input.selectionEnd,
      }
    );
  }
  function fieldElement(point: InkPoint) {
    return painted
      .get(point.block)
      ?.element.querySelector('[data-ink-field="' + point.field + '"]');
  }
  function caretRect(point: InkPoint, lineEnd = false) {
    const row = painted.get(point.block);
    const field = paper.block(point.block).fields[point.field];
    if (!row || !field) return;
    const scale = currentScale();
    if (!row.plan) {
      const el = fieldElement(point);
      return (el && caretEdge(el, point.caret, scale, lineEnd)) ?? undefined;
    }
    const stop = row.plan.stops.find((s) => s.offset === field.from + point.caret);
    if (!stop) return;
    const box = row.element.getBoundingClientRect();
    return new DOMRect(
      box.left + stop.x * scale,
      box.top + (stop.y - stop.size * 0.8) * scale,
      0,
      stop.size * scale,
    );
  }

  function position(reveal: boolean) {
    lastStart = input.selectionStart;
    lastEnd = input.selectionEnd;
    lastDirection = input.selectionDirection;
    if (!active || refused || selection || (composing && rich.active)) return;
    const { block: i, field: k } = active;

    if (marks.firstChild) marks.replaceChildren();
    currentEmpty?.removeAttribute("data-guide-current");
    currentEmpty = null;
    const row = painted.get(i);
    if (!isReadOnly && focused() && row && !row.plan && !literalParagraph(paper.block(i))) {
      prose.reset();
      if (rich.place(row.element, paper.block(i), k)) {
        if (reveal && (tops[i]! < viewport.top || tops[i]! + heights[i]! > viewport.bottom)) {
          revealCaret(rich.caret());
        }
        return;
      }
    }
    rich.release();
    if (syncProse()) {
      if (reveal && (tops[i]! < viewport.top || tops[i]! + heights[i]! > viewport.bottom))
        revealCaret();
      return;
    }
    const plan = row ? row.plan : planFor(i);
    if (!plan) {
      const field = row?.element.querySelector('[data-ink-field="' + k + '"]');
      if (!field) return;
      const range = fieldRange(field, input.selectionStart, input.selectionEnd);
      if (!range) return;
      const base = layer.getBoundingClientRect();
      const scale = currentScale(base);
      const viewport = field.closest<HTMLElement>("[data-ink-scrollable]");
      if (reveal && viewport && viewport.scrollWidth > viewport.clientWidth) {
        const edge = caretBounds(range, field, scale);
        const bounds = viewport.getBoundingClientRect();
        const delta =
          edge.left < bounds.left
            ? edge.left - bounds.left
            : Math.max(0, edge.right - bounds.right);
        if (delta) viewport.scrollLeft += delta / scale;
      }
      if (document.activeElement === input) {
        const bounds = range.collapsed && !isReadOnly ? editingBounds(field, scale) : null;
        if (bounds) {
          const { rect } = bounds;
          if (field.classList.contains("ink-empty-slot")) {
            currentEmpty = field;
            field.setAttribute("data-guide-current", "");
          }
          mathBox(
            (rect.left - base.left) / scale,
            (rect.top - base.top) / scale,
            rect.width / scale,
            rect.height / scale,
            false,
            !!field.closest("mfrac"),
            bounds.padding,
          );
        }
        const mathCaret = range.collapsed && field.closest("math");
        const caretHeight = mathCaret ? parseFloat(getComputedStyle(field).fontSize) * 0.76 : 0;
        for (const rect of range.collapsed
          ? [caretBounds(range, field, scale)]
          : range.getClientRects()) {
          const mark = document.createElement("div");
          if (!range.collapsed) mark.dataset.inkSelection = "";
          mark.style.cssText =
            "position:absolute;left:" +
            (rect.left - base.left) / scale +
            "px;top:" +
            ((rect.top - base.top) / scale +
              (mathCaret ? (rect.height / scale - caretHeight) / 2 : 0)) +
            "px;width:" +
            (range.collapsed ? (mathCaret ? 1 : 1.5) : rect.width / scale) +
            "px;height:" +
            (caretHeight || rect.height / scale) +
            "px;background:" +
            (range.collapsed
              ? mathCaret
                ? getComputedStyle(field).color
                : "#185fb0"
              : "#2878ee44");
          marks.append(mark);
        }
      }
      range.collapse(input.selectionDirection === "backward");
      const edge = caretBounds(range, field, scale);
      input.style.left = (edge.left - base.left) / scale + "px";
      input.style.top = (edge.top - base.top) / scale + "px";
      input.style.height = edge.height / scale + "px";
      if (reveal) input.scrollIntoView({ block: "nearest", inline: "nearest" });
      return;
    }
    const at =
      paper.block(i).fields[k]!.from +
      (input.selectionDirection === "backward" ? input.selectionStart : input.selectionEnd);
    const s = plan.stops.find((stop) => stop.offset === at);
    if (!s) return;
    if (
      document.activeElement === input &&
      s.math &&
      !isReadOnly &&
      input.selectionStart === input.selectionEnd
    ) {
      const field = paper.block(i).fields[k]!;
      let left = s.x,
        right = s.x;
      for (const stop of plan.stops) {
        if (stop.vacantWidth) {
          mathBox(
            marginLeft + stop.x - stop.vacantWidth / 2,
            tops[i]! + stop.y - stop.size * 0.8,
            stop.vacantWidth,
            stop.size,
            stop !== s,
            !!(stop.above || stop.below),
          );
        }
        if (
          stop.y !== s.y ||
          stop.offset < field.from ||
          stop.offset > field.from + field.text.length
        )
          continue;
        left = Math.min(left, stop.x);
        right = Math.max(right, stop.x);
      }
      if (!s.vacantWidth)
        mathBox(
          marginLeft + left,
          tops[i]! + s.y - s.size * 0.8,
          right - left,
          s.size,
          false,
          !!field.part,
        );
    }
    input.style.top = tops[i]! + s.y - s.size * 0.8 + "px";
    input.style.left = marginLeft + s.x + "px";
    input.style.height = s.size + "px";
    if (
      reveal &&
      (tops[i]! + s.y - s.size < viewport.top ||
        tops[i]! + s.y + s.size * 0.25 > viewport.bottom ||
        s.x + marginLeft < viewport.left ||
        s.x + marginLeft > viewport.right)
    )
      input.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  // The last typed insertion. Choosing another caret ends its undo step.
  let typing: { group: object; until: number; revision: number; point: InkPoint } | undefined;
  function choose(p: InkPoint, reveal = true) {
    const fields = paper.block(p.block).fields;
    const field = fields[p.field];
    if (!field || composing || refused) return;
    verticalColumn = undefined;
    atLineEnd = false;
    scopeHistory = [];
    typing = undefined;
    const previous = active;
    const hadSelection = !!selection;
    selection = undefined;
    active = p;
    version = paper.revision;
    if (input.value !== field.text) input.value = field.text;
    if (reveal && !painted.has(p.block)) {
      scrollToLayerY(tops[p.block]! - marginTop);
      render();
    }
    const labels = controls.labels;
    const description = [field.math ? controls.formula : controls.writing];
    if (labels && field.part) {
      const parts = fields.filter(
        (f) =>
          f.part === field.part &&
          f.cell?.row === field.cell?.row &&
          f.cell?.column === field.cell?.column,
      );
      description.push(
        labels[field.part] +
          (parts.length > 1 ? " " + (parts.indexOf(field) + 1) + " / " + parts.length : ""),
      );
    }
    if (labels && field.cell)
      description.push(
        labels.row + " " + (field.cell.row + 1),
        labels.column + " " + (field.cell.column + 1),
      );
    const label = description.join(", ");
    if (input.getAttribute("aria-label") !== label) input.setAttribute("aria-label", label);
    if (input.selectionStart !== p.caret || input.selectionEnd !== p.caret)
      input.setSelectionRange(p.caret, p.caret);
    focusInput();
    if (status.textContent) status.textContent = "";
    position(reveal);
    tools();
    if (hadSelection) painted.forEach((_, i) => repaint(i));
    if (previous && previous.block !== p.block) repaint(previous.block);
    if (previous?.block !== p.block) controls.onBlockFocus?.(p.block);
    controls.onPointFocus?.(p);
    repaint(p.block);
  }
  const { syncPortals, retainPortals, disconnectPortals } = observePortals(
    controls,
    painted,
    () => heights,
    (first, last) => {
      if (detached) return;
      const anchor = visibleCaretAnchor() ?? readingAnchor();
      paginate(first, last);
      if (anchor) scrollToAnchor(anchor);
      render();
      position(false);
    },
  );
  function updateVisiblePage() {
    const probe = viewport.top + 24;
    let lo = 0,
      hi = pageStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (pageStarts[mid]! <= probe) lo = mid;
      else hi = mid - 1;
    }
    const next = Math.max(1, Math.min(totalPages, lo + 1));
    if (next !== visiblePage) {
      visiblePage = next;
      controls.onPageChange?.(visiblePage, totalPages);
    }
  }
  function runningMatter(sheet: HTMLElement, page: number) {
    const content = paper.runningPage?.(page, firstOnPage[page - 1]);
    if (!content) return;
    for (const header of [true, false]) {
      const fields = header ? content.head : content.foot;
      const rule = header ? content.headRule : content.footRule;
      const room = header ? marginTop : marginBottom;
      if (room < 1.6 * size || (!rule && !fields.some((field) => field.text))) continue;
      const band = document.createElement("div");
      band.dataset.inkRunning = header ? "head" : "foot";
      band.setAttribute("aria-hidden", "true");
      band.style.cssText =
        "position:absolute;display:grid;align-items:baseline;line-height:1.2;white-space:nowrap;overflow:hidden;pointer-events:none;font-family:var(--scient-latex-font-family,serif)";
      band.style.gridTemplateColumns = fields[1]?.text
        ? "1fr minmax(0,max-content) 1fr"
        : "1fr 0 1fr";
      band.style.left = marginLeft + "px";
      band.style.right = marginRight + "px";
      const gap = Math.max(
        3,
        Math.min(room - size * 1.5, header ? content.headGap : content.footGap),
      );
      if (header) band.style.bottom = "calc(100% - " + (room - gap) + "px)";
      else band.style.top = "calc(100% - " + (room - gap + size) + "px)";
      if (rule)
        band.style.setProperty(
          header ? "border-bottom" : "border-top",
          rule + "px solid currentColor",
        );
      for (const [j, field] of fields.entries()) {
        const label = document.createElement("span");
        label.style.cssText =
          "overflow:hidden;text-overflow:ellipsis;min-width:0;text-align:" +
          ["left", "center", "right"][j];
        if (j === 1 && (fields[0]?.text || fields[2]?.text)) label.style.maxWidth = "12em";
        if (field.sans) label.style.fontFamily = "var(--scient-latex-sans-font,sans-serif)";
        if (field.color) label.style.color = field.color;
        if (field.bold) label.style.fontWeight = "bold";
        label.style.fontSize = size * field.scale + "px";
        label.textContent = field.text;
        band.append(label);
      }
      band.style.minHeight = 1.25 * size + "px";
      sheet.append(band);
    }
  }
  function renderSheets(low: number, high: number) {
    if (!embedded) return;
    let first = 0,
      last = pageStarts.length - 1;
    while (first < last) {
      const mid = (first + last) >>> 1;
      if (pageStarts[mid]! + (pageHeights[mid] ?? 0) < low) first = mid + 1;
      else last = mid;
    }
    const keep = new Set<number>();
    for (let p = first; p < pageStarts.length && pageStarts[p]! <= high; p++) {
      keep.add(p);
      let el = paintedSheets.get(p);
      if (el && el.dataset.firstBlock !== String(firstOnPage[p])) {
        el.remove();
        el = undefined;
      }
      if (!el) {
        el = document.createElement("div");
        el.className = "scient-latex-page-sheet";
        el.dataset.orientation = "portrait";
        el.dataset.page = String(p + 1);
        el.dataset.firstBlock = String(firstOnPage[p]);
        runningMatter(el, p + 1);
        sheets.append(el);
        paintedSheets.set(p, el);
      }
      const top = pageStarts[p] + "px",
        height = pageHeights[p] + "px";
      if (el.style.top !== top) el.style.top = top;
      if (el.style.height !== height) el.style.height = height;
    }
    for (const [p, el] of paintedSheets) {
      if (!keep.has(p)) {
        el.remove();
        paintedSheets.delete(p);
      }
    }
  }
  function createBlockElement(i: number, plan: Paragraph | null): HTMLElement {
    let element: HTMLElement;
    if (plan) {
      const canvas = takeCanvas(plan);
      element = canvas;
      canvas.style.cursor = "text";
      describeCanvas(canvas, i, plan);
      paint(i, plan, canvas);
    } else if (paper.block(i).tree || paper.block(i).protectedBlock) {
      element = semanticRow(
        paper.block(i),
        width,
        controls.protectedContent,
        size,
        controls.highlightListing,
        controls.renderMath,
      );
      measurement.styleRow(i, element);
      element.onclick = (e) => {
        if (e.target instanceof HTMLButtonElement && !detached && !composing && !refused) {
          const idx = Number(element.dataset.block);
          if (e.target.dataset.inkInspect === "1" && controls.onInspectBlock) {
            controls.onInspectBlock(idx);
          } else {
            paper.reveal(idx);
          }
        }
      };
    } else {
      const button = document.createElement("button");
      element = button;
      button.type = "button";
      button.textContent = controls.protectedContent;
      button.onclick = () => {
        if (!detached && !composing && !refused) paper.reveal(Number(element.dataset.block));
      };
    }
    element.dataset.block = String(i);
    element.style.position = "absolute";
    element.style.left = marginLeft + "px";
    return element;
  }

  const overscan = 160;
  let paintedViewport: typeof viewport | undefined;
  // Outlives a pass that restarts after measuring, until the portals follow.
  let paintedChanged = false;
  function render(scrollOnly = false) {
    lastRenderScrollTop = scroll.scrollTop;
    if (embedded) {
      const sRect = scroll.getBoundingClientRect();
      if (!sRect.width || !sRect.height) return;
      const lRect = layer.getBoundingClientRect();
      const scale = currentScale(lRect);
      viewport = {
        top: (sRect.top - lRect.top) / scale,
        left: (sRect.left - lRect.left) / scale,
        right: (sRect.right - lRect.left) / scale,
        bottom: (sRect.bottom - lRect.top) / scale,
      };
    } else {
      const { scrollTop, scrollLeft, clientWidth, clientHeight } = scroll;
      viewport = {
        top: scrollTop,
        left: scrollLeft,
        right: scrollLeft + clientWidth,
        bottom: scrollTop + clientHeight,
      };
    }
    // A wheel or trackpad often moves only a few pixels per frame. Reuse
    // the rendered margin until half of it is consumed. Always refresh
    // page tracking and caret geometry, and never skip an edit or resize.
    if (
      scrollOnly &&
      paintedViewport &&
      viewport.top >= paintedViewport.top - overscan / 2 &&
      viewport.bottom <= paintedViewport.bottom + overscan / 2
    ) {
      updateVisiblePage();
      return;
    }
    paintedViewport = viewport;
    const low = viewport.top - overscan,
      high = viewport.bottom + overscan;
    renderSheets(low, high);
    let left = 0,
      right = paper.length;
    while (left < right) {
      const mid = (left + right) >>> 1;
      if (tops[mid]! + paintedHeights[mid]! < low) left = mid + 1;
      else right = mid;
    }
    // A visible footnote must keep its owner mounted even if its paragraph
    // has scrolled above the virtualization window.
    const previousPage = pages[left - 1];
    if (previousPage && pageStarts[previousPage - 1]! + pageHeights[previousPage - 1]! >= low) {
      const owner = pageFirstNote[previousPage - 1]!;
      if (owner >= 0) left = Math.min(left, owner);
    }
    // Rows follow the overlays in document order. Each new one goes after its
    // predecessor: moving a mounted row would end a composition inside it.
    let previous: HTMLElement = notice;
    for (const [i, row] of painted) {
      if (i < left || tops[i]! > high) {
        // A background measurement may temporarily move the focused row
        // outside the window. Keep its caret geometry until focus moves.
        if (active?.block === i && focused()) {
          if (i < left) previous = row.element;
          continue;
        }
        row.element.remove();
        painted.delete(i);
        paintedChanged = true;
        const { element, plan } = row;
        if (
          plan &&
          element instanceof HTMLCanvasElement &&
          element.width * element.height <= 160000 &&
          !bounds(i) &&
          !matchesInBlock(i).length &&
          (active?.block !== i || document.activeElement !== input)
        ) {
          if (recent.size === 48) {
            // Release a batch together so new rows can reuse matching sizes.
            for (let released = 0; released < 8; released++) {
              const oldest = recent.keys().next().value!;
              if (spareCanvases.length < 16) spareCanvases.push(recent.get(oldest)!.element);
              recent.delete(oldest);
            }
          }
          recent.set(i, { element, plan });
        }
      }
    }
    const unmeasuredPainted: number[] = [];
    for (let i = left; i < paper.length && tops[i]! <= high; i++) {
      let row = painted.get(i);
      if (!heights[i]) {
        // A mounted row that measured empty still holds its place.
        if (row) previous = row.element;
        continue;
      }
      if (!row && recent.has(i)) {
        row = recent.get(i)!;
        recent.delete(i);
        previous.after(row.element);
        painted.set(i, row);
        paintedChanged = true;
        if (
          ((bounds(i) || active?.block === i) && document.activeElement === input) ||
          matchesInBlock(i).length
        )
          repaint(i);
      }
      if (!row) {
        const plan = planFor(i);
        const element = createBlockElement(i, plan);
        previous.after(element);
        row = { plan, element };
        painted.set(i, row);
        paintedChanged = true;
        if (!plan && !measured[i]) unmeasuredPainted.push(i);
      }
      const page = String(pages[i]),
        top = tops[i] + "px";
      if (row.element.dataset.page !== page) row.element.dataset.page = page;
      if (row.element.style.top !== top) row.element.style.top = top;
      previous = row.element;
    }
    if (unmeasuredPainted.length) {
      let needsRepaginate = false;
      for (const i of unmeasuredPainted) {
        const row = painted.get(i);
        if (!row) continue;
        const actual = row.element.offsetHeight;
        measured[i] = 1;
        if (measurement.measureBlockParts(i, row.element) || actual !== heights[i]) {
          heights[i] = actual;
          needsRepaginate = true;
        }
      }
      if (needsRepaginate) {
        const anchor = visibleCaretAnchor() ?? readingAnchor();
        const before = anchor && anchorY(anchor);
        paginate(unmeasuredPainted[0], unmeasuredPainted.at(-1));
        if (anchor && anchorY(anchor) !== before) {
          // Every pass measures at least one more row, so this settles.
          for (const [i, row] of painted) row.element.style.top = tops[i] + "px";
          scrollToAnchor(anchor);
          render();
          return;
        }
        for (const [i, row] of painted) {
          row.element.dataset.page = String(pages[i]);
          row.element.style.top = tops[i] + "px";
        }
      }
    }
    for (const [index, row] of painted) {
      if (!measurement.noteHeights[index]) continue;
      const notes = row.element.querySelector<HTMLElement>(":scope > [data-ink-notes]");
      if (!notes) continue;
      notes.style.top = noteTops[index]! - tops[index]! + "px";
      notes.firstElementChild?.toggleAttribute(
        "hidden",
        pageFirstNote[pages[index]! - 1] !== index,
      );
    }
    for (const [index, row] of painted) {
      if (!row.plan) applyPageGaps(index, row.element);
    }
    if (selection) highlightNativeRange();
    if (search.total) highlightSearchNative();
    else if (searchMarks.firstChild) searchMarks.replaceChildren();
    for (const row of painted.values()) {
      if (row.plan) continue;
      for (const link of row.element.querySelectorAll<HTMLElement>("[data-ink-page-reference]")) {
        const value = String(pages[Number(link.dataset.inkDestination)] ?? "?");
        if (link.textContent !== value) link.textContent = value;
      }
    }
    if (paintedChanged) {
      paintedChanged = false;
      syncPortals();
    }
    if (prose.active) syncProse();
    updateVisiblePage();
  }

  function hitAt(clientX: number, clientY: number, direct?: HTMLElement | null) {
    const rect = layer.getBoundingClientRect();
    return pointerHit(
      {
        paper,
        painted,
        tops,
        heights: paintedHeights,
        marginLeft,
        rect,
        scale: currentScale(rect),
      },
      clientX,
      clientY,
      direct,
    );
  }
  // Every block moves by painted line, whichever element owns its text. The
  // browser cannot do this across editing hosts or in a one-line field.
  function paintedLineEdge(head: InkPoint, end: boolean, lineEnd: boolean) {
    const row = painted.get(head.block);
    if (!row || row.plan || paper.block(head.block).fields[head.field]?.math) return;
    const line = caretRect(head, lineEnd);
    const hit = line && lineBoundary(row.element, line, end, fieldElement(head));
    return hit && { block: head.block, ...hit };
  }

  function verticalStep(
    head: InkPoint,
    up: boolean,
    extend: boolean,
    column: number | undefined,
    lineEnd: boolean,
  ) {
    const row = painted.get(head.block);
    const caret = caretRect(head, lineEnd);
    if (!row || !caret) return;
    let origin: Pick<DOMRect, "top" | "bottom"> = caret;
    const base = layer.getBoundingClientRect();
    const scale = currentScale(base);
    const at = column ?? (caret.left - base.left) / scale;
    const x = base.left + at * scale;
    const { fields } = paper.block(head.block);
    const field = fieldElement(head) ?? undefined;
    const formula = field?.closest("math");
    if (row.plan) {
      const stop = verticalStop(
        row.plan,
        fields[head.field]!.from + head.caret,
        up,
        at - marginLeft,
      );
      const point = stop && pointAtStop(paper, head.block, stop);
      if (point) return { point, column: at };
      origin = row.element.getBoundingClientRect();
    } else if (formula) {
      const next = verticalMathField(field!, up, x);
      const target = next !== null && fieldElement({ ...head, field: next });
      if (target) {
        const caret = lineCaret(target, target.getBoundingClientRect(), x);
        return { point: { ...head, field: next, caret }, column: at };
      }
      origin = formula.getBoundingClientRect();
    } else if (extend) {
      // A table selection grows by whole cells, whatever their line count.
      const cell = fields[head.field]!.cell;
      const next = cell
        ? fields.findIndex(
            (f) => f.cell?.column === cell.column && f.cell.row === cell.row + (up ? -1 : 1),
          )
        : -1;
      if (next >= 0) {
        const caret = Math.min(head.caret, fields[next]!.text.length);
        return { point: { ...head, field: next, caret }, column: at };
      }
    }
    for (let i = head.block; i >= 0 && i < paper.length; i += up ? -1 : 1) {
      const block = paper.block(i);
      if (i !== head.block) {
        if (!block.fields.length) continue;
        if (!painted.has(i)) {
          const room = (viewport.bottom - viewport.top) / 2;
          scrollToLayerY(up ? tops[i]! + paintedHeights[i]! - room : tops[i]! - room);
          render();
          origin = up ? { top: Infinity, bottom: Infinity } : { top: -Infinity, bottom: -Infinity };
        }
      }
      const target = painted.get(i);
      if (!target) return;
      if (target.plan) {
        if (i === head.block) continue;
        const stop = closestStop(target.plan, at - marginLeft, up ? target.plan.height : 0);
        const point = stop && pointAtStop(paper, i, stop);
        if (point) return { point, column: at };
        continue;
      }
      const hit = adjacentLine(target.element, origin, up, x, i === head.block ? field : undefined);
      const text = hit && block.fields[hit.field]?.text;
      if (hit && text !== undefined) {
        const point = { block: i, field: hit.field, caret: Math.min(hit.caret, text.length) };
        return { point, column: at };
      }
      // A footnote is apart from the text. Its last line leads nowhere.
      if (field?.closest("[data-ink-notes]")) return;
    }
  }

  let returnPosition: { top: number; revision: number } | undefined;
  function resetReturn() {
    if (!returnPosition) return;
    returnPosition = undefined;
    controls.onReferenceReturn?.(null);
  }
  function backToReference() {
    if (returnPosition?.revision !== paper.revision) return;
    scroll.scrollTop = returnPosition.top;
    resetReturn();
    render();
    if (active) focusInput();
    else layer.focus({ preventScroll: true });
  }
  function referenceAt(target: EventTarget | null) {
    return target instanceof Element ? target.closest<HTMLElement>("[data-ink-destination]") : null;
  }
  function followReference(event: MouseEvent | KeyboardEvent) {
    const link = referenceAt(event.target);
    if (!link || composing || refused) return false;
    if (link.dataset.inkReferenceKey && (event.ctrlKey || event.metaKey)) return false;
    const index = Number(link.dataset.inkDestination);
    if (!Number.isInteger(index) || index < 0 || index >= paper.length) return false;
    event.preventDefault();
    event.stopPropagation();
    returnPosition = { top: scroll.scrollTop, revision: paper.revision };
    controls.onReferenceReturn?.({ back: backToReference });
    scrollToAnchor({ block: index, offset: marginTop });
    render();
    const block = painted.get(index)?.element;
    const { inkReferenceKey: key, inkEquationTarget: equation } = link.dataset;
    const anchor =
      block && (key || equation)
        ? Array.from(
            block.querySelectorAll<HTMLElement>("[data-ink-equation],[data-ink-bibliography-key]"),
          ).find((candidate) =>
            key
              ? candidate.dataset.inkBibliographyKey === key
              : candidate.dataset.inkEquation === equation,
          )
        : undefined;
    if (block && anchor) {
      // Proofs and bibliographies may span several pages. The block top locates the virtual
      // row, then the measured destination includes any continuation gaps.
      const offset =
        (anchor.getBoundingClientRect().top - block.getBoundingClientRect().top) / currentScale();
      scrollToAnchor({ block: index, offset: marginTop - offset });
      render();
    }
    (anchor ?? block)?.animate?.(
      [{ backgroundColor: "#ffda7080" }, { backgroundColor: "transparent" }],
      {
        duration: 1400,
      },
    );
    // Focusing the editing input here can move to the first editable block
    // or leave a hidden caret accepting text on a distant page.
    layer.tabIndex = -1;
    layer.focus({ preventScroll: true });
    return true;
  }
  let pressedCitation: Element | undefined;
  layer.onclick = (event) => {
    if (followReference(event)) return;
    if (event.detail === 3 && active && !composing && !refused) {
      const grid = paper.selectionSteps?.(active).find((step) => step.matrix === "grid");
      if (grid && select(grid.from, grid.to, false, grid)) {
        event.preventDefault();
        return;
      }
    }
    const pressed = pressedCitation;
    pressedCitation = undefined;
    const hit = citationAt(event.target);
    if (!hit || composing || refused || (event.detail !== 0 && pressed !== hit.element)) return;
    const follow = controls.followCitation?.(hit.citation, hit.index, event, isReadOnly);
    if (!follow) return;
    event.preventDefault();
    event.stopPropagation();
    const box = hit.element.getBoundingClientRect();
    follow(
      event.detail === 0 ? { x: box.left, y: box.bottom } : { x: event.clientX, y: event.clientY },
    );
  };
  layer.onkeydown = (event) => {
    if (
      event.altKey &&
      event.key === "ArrowLeft" &&
      returnPosition?.revision === paper.revision &&
      !composing &&
      !refused
    ) {
      event.preventDefault();
      event.stopPropagation();
      backToReference();
      return;
    }
    if (event.key !== "Enter" && event.key !== " ") return;
    if (followReference(event)) return;
    const hit = citationAt(event.target);
    if (!hit || composing || refused) return;
    const follow = controls.followCitation?.(hit.citation, hit.index, event, isReadOnly);
    if (!follow) return;
    event.preventDefault();
    event.stopPropagation();
    const box = hit.element.getBoundingClientRect();
    follow({ x: box.left, y: box.bottom });
  };
  // Resolve the pointer against the current scroll position even when the
  // browser has yet to deliver its coalesced scroll event.
  layer.onpointerdown = (e) => {
    conversion = undefined;
    if (e.button === 0 && pending.isConnected && !composing && e.target !== input) {
      // A click outside the command must not accept a suggestion or
      // silently lose typed text. Park it before moving to another field.
      if (!(e.target instanceof Element && e.target.closest("[data-block]"))) return;
      if (!controls.hold(input.value)) {
        clearPending();
        refused = true;
        showRecovery();
        e.preventDefault();
        return;
      }
      dismissRecovery();
    } else if (
      refused &&
      recovered &&
      !composing &&
      e.button === 0 &&
      e.target !== input &&
      e.target instanceof Element &&
      !notice.contains(e.target) &&
      e.target.closest("[data-block]")
    ) {
      dismissRecovery();
    }
    if (e.button !== 0 || composing || refused || e.target === input) return;
    verticalColumn = undefined;
    atLineEnd = false;
    drag = undefined;
    wordExtended = false;
    pressedCitation = undefined;
    const link = referenceAt(e.target);
    if (link && !(link.dataset.inkReferenceKey && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      return;
    }
    const citation = citationAt(e.target);
    if (citation && controls.followCitation?.(citation.citation, citation.index, e, isReadOnly)) {
      pressedCitation = citation.element;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const directEl =
      e.target instanceof Element ? e.target.closest<HTMLElement>("[data-block]") : null;
    const artwork =
      e.target instanceof Element
        ? (e.target.closest<HTMLElement>("[data-ink-artwork]") ??
          (e.altKey ||
          e.shiftKey ||
          e.ctrlKey ||
          e.metaKey ||
          e.target.closest("button,a,input,textarea,select,[role=button]")
            ? null
            : e.target.closest<HTMLElement>("[data-ink-figure]")))
        : null;
    if (artwork && controls.onInspectBlock && directEl) {
      e.preventDefault();
      controls.onInspectBlock(Number(directEl.dataset.block), artwork);
      return;
    }
    const directIndex = directEl ? Number(directEl.dataset.block) : -1;
    const printedLine = titleLine(e.target);
    // A generated display may have no editable literal. Open the same
    // local source editor as artwork, without selecting an unrelated row.
    if (
      directIndex >= 0 &&
      controls.onInspectBlock &&
      !e.shiftKey &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !(e.target instanceof HTMLButtonElement)
    ) {
      const direct = paper.block(directIndex);
      if (
        printedLine !== undefined &&
        direct.titleParts &&
        (printedLine || !direct.fields.length)
      ) {
        e.preventDefault();
        controls.onInspectBlock(direct.titleTargets?.[printedLine] ?? directIndex);
        return;
      }
      if (direct?.generatedInvocation && !direct.fields.length && !direct.protectedBlock) {
        e.preventDefault();
        controls.onInspectBlock(directIndex);
        return;
      }
    }
    if (
      scrollRaf !== 0 ||
      Math.abs(scroll.scrollTop - lastRenderScrollTop) >= 1 ||
      !directEl ||
      !painted.has(directIndex)
    ) {
      if (scrollRaf) {
        cancelAnimationFrame(scrollRaf);
        scrollRaf = 0;
      }
      render();
    }

    // Locked image grids have no character hit target. Use the same
    // Alt-click object selection without manufacturing an editable cell.
    if (
      directIndex >= 0 &&
      e.altKey &&
      !e.shiftKey &&
      e.target instanceof Element &&
      e.target.closest("[data-ink-table] td, [data-ink-table] th")
    ) {
      const rows = paper.block(directIndex).table?.cells;
      if (rows?.length && rows.every((row) => row.every((cell) => cell.locked))) {
        const point = { block: directIndex, field: 0, caret: 0 };
        const right = Math.max(
          ...rows.map((row) =>
            row.reduce((max, cell) => Math.max(max, cell.column + cell.colSpan - 1), 0),
          ),
        );
        if (
          select(point, point, false, {
            from: point,
            to: point,
            unit: "grid",
            cells: { top: 0, bottom: rows.length - 1, left: 0, right },
          })
        ) {
          e.preventDefault();
          return;
        }
      }
    }
    // Only the title itself is typed here. Authors and dates keep their own dialog.
    if (printedLine && paper.block(directIndex).fields.length) {
      e.preventDefault();
      paper.reveal(directIndex);
      return;
    }
    const result = hitAt(e.clientX, e.clientY, directEl);
    if (!result || (result.native && e.target instanceof HTMLButtonElement)) return;
    const { block, point } = result;
    // Let mouse presses deliver the OS click count on mousedown. Cancel
    // native text selection there, before the browser changes focus.
    if (e.pointerType !== "mouse" || !point || e.altKey) e.preventDefault();
    enteredContent = true;
    if (point && e.altKey && !e.shiftKey) {
      const steps = paper.selectionSteps?.(point);
      const object = steps?.findLast((s) => s.unit !== "field");
      if (object && select(object.from, object.to, false, object)) return;
    }
    if (!point) paper.reveal(block);
    else if (!e.shiftKey || !active || !select(anchor(), point)) choose(point);
    if (result.native || active?.block === block) {
      drag = { anchor: anchor() };
      if (e.isTrusted && e.buttons) layer.setPointerCapture(e.pointerId);
    }
  };
  function proseWord(point: InkPoint) {
    const field = paper.block(point.block).fields[point.field];
    if (!field || field.math) return;
    const word = wordBoundsAt(field.text, point.caret);
    return { from: { ...point, caret: word.start }, to: { ...point, caret: word.end } };
  }
  layer.onmousedown = (e) => {
    if (!drag || e.button !== 0) return;
    e.preventDefault();
    if (e.detail !== 2 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    const word = proseWord(drag.anchor);
    if (word && select(word.from, word.to)) drag.word = word;
  };
  function anchor(): InkPoint {
    return (
      selection?.anchor ?? {
        ...active!,
        caret: input.selectionDirection === "backward" ? input.selectionEnd : input.selectionStart,
      }
    );
  }
  let previewSelection: typeof selection;
  function finishDragSelection() {
    const range = previewSelection;
    previewSelection = undefined;
    if (range && selection === range && !detached) {
      if (!select(range.anchor, range.head, false, range)) choose(range.anchor, false);
    }
  }
  function select(
    start: InkPoint,
    end: InkPoint,
    characterStep = false,
    exact?: InkSelection,
    dragging = false,
  ) {
    scopeHistory = [];
    if (!paper.selection || !paper.replaceSelection || composing || refused) return false;
    if (!exact && start.block === end.block && start.field === end.field) {
      choose(start, false);
      input.setSelectionRange(
        Math.min(start.caret, end.caret),
        Math.max(start.caret, end.caret),
        start.caret > end.caret ? "backward" : "forward",
      );
      position(false);
      repaint(start.block);
      emitState();
      return true;
    }
    if (!exact && start.field !== end.field && rich.select(start, end) && rich.read()) {
      marks.replaceChildren();
      tools();
      return true;
    }
    rich.release();
    prose.reset();
    const backward = pointBefore(end, start);
    const a = backward ? end : start,
      b = backward ? start : end;
    // Shift+Arrow crosses a style change one character at a time. A formula
    // has fixed symbols and argument boundaries just as it does during a drag.
    const local = characterStep && a.block === b.block ? paper.block(a.block) : undefined;
    const bounds: InkSelection =
      exact ??
      (local && !local.table && !local.fields[a.field]?.math && !local.fields[b.field]?.math
        ? { from: a, to: b }
        : (paper.selectionBounds?.(a, b) ?? { from: a, to: b }));
    // A captured drag can span hundreds of pages. While the pointer moves,
    // only the bounds are needed to paint. Synchronize the native selection
    // before releasing capture or handing off to any input or clipboard action.
    if (dragging && a.block !== b.block && document.activeElement === input) {
      const previous = selection;
      selection = previewSelection = { ...bounds, anchor: start, head: end };
      active = end;
      marks.replaceChildren();
      for (const i of painted.keys()) {
        if (
          previous &&
          i > previous.from.block &&
          i < previous.to.block &&
          i > bounds.from.block &&
          i < bounds.to.block
        )
          continue;
        repaint(i);
      }
      highlightNativeRange();
      return true;
    }
    const text = paper.selection(version, bounds.from, bounds.to, bounds.unit);
    if (text === null) return false;
    selection = { ...bounds, anchor: start, head: end };
    marks.replaceChildren();
    active = end;
    input.value = text;
    focusInput();
    input.setSelectionRange(0, text.length, backward ? "backward" : "forward");
    tools();
    if (!painted.has(end.block)) {
      scrollToLayerY(tops[end.block]! - marginTop);
      render();
    }
    painted.forEach((_, i) => repaint(i));
    highlightNativeRange();
    return true;
  }
  function applyPointerMove(clientX: number, clientY: number, buttons: number) {
    if (!drag || !(buttons & 1) || composing || refused) return;

    const rect = scroll.getBoundingClientRect();
    const y = Math.min(rect.bottom - 1, Math.max(rect.top + 1, clientY));
    const target = document.elementFromPoint(clientX, y)?.closest<HTMLElement>("[data-block]");
    let point = hitAt(clientX, y, target)?.point;
    if (!point) {
      // Pointer capture can put the head in a page gap or beyond the paper.
      const bounds = layer.getBoundingClientRect();
      const local = (y - bounds.top) / currentScale(bounds);
      let distance = Infinity;
      let nearest: HTMLElement | undefined;
      for (const [index, row] of painted) {
        const d = Math.max(tops[index]! - local, local - tops[index]! - paintedHeights[index]!, 0);
        if (d < distance && paper.block(index).fields.length) {
          nearest = row.element;
          distance = d;
        }
      }
      if (nearest) point = hitAt(clientX, y, nearest)?.point;
    }
    if (!point) return;
    let start = drag.anchor;
    if (drag.word) {
      const target = proseWord(point);
      const backward = pointBefore(point, drag.word.from);
      start = backward ? drag.word.to : drag.word.from;
      if (target) point = backward ? target.from : target.to;
      wordExtended = backward || pointBefore(drag.word.to, point);
    }
    if (
      point.block !== selection?.head.block ||
      point.field !== selection.head.field ||
      point.caret !== selection.head.caret
    )
      select(start, point, false, undefined, true);
  }
  function extendDrag() {
    pointerMoveRaf = 0;
    const next = pendingPointerMove;
    pendingPointerMove = null;
    if (!next || !drag || detached || composing || refused) return;
    const rect = scroll.getBoundingClientRect();
    const edge = Math.min(32, rect.height / 4);
    const delta =
      Math.max(0, next.clientY - rect.bottom + edge) - Math.max(0, rect.top + edge - next.clientY);
    const before = scroll.scrollTop;
    if (delta) scroll.scrollTop += Math.sign(delta) * Math.min(36, Math.ceil(Math.abs(delta)));
    if (scroll.scrollTop !== before) {
      render();
      // Continue scrolling even when the pointer is held still at the edge.
      pendingPointerMove = next;
      pointerMoveRaf = requestAnimationFrame(extendDrag);
    }
    applyPointerMove(next.clientX, next.clientY, next.buttons);
  }
  layer.onpointermove = (e) => {
    if (!drag || !(e.buttons & 1) || composing || refused) return;
    pendingPointerMove = { clientX: e.clientX, clientY: e.clientY, buttons: e.buttons };
    if (pointerMoveRaf) return;
    if (e.isTrusted) pointerMoveRaf = requestAnimationFrame(extendDrag);
    else extendDrag();
  };
  layer.onpointerup =
    layer.onpointercancel =
    layer.onlostpointercapture =
      () => {
        if (pointerMoveRaf) {
          cancelAnimationFrame(pointerMoveRaf);
          pointerMoveRaf = 0;
        }
        const pending = pendingPointerMove;
        pendingPointerMove = null;
        if (pending && !detached)
          applyPointerMove(pending.clientX, pending.clientY, pending.buttons);
        drag = undefined;
        finishDragSelection();
      };
  function titleLine(target: EventTarget | null) {
    const line =
      target instanceof Element ? target.closest<HTMLElement>("[data-ink-title-line]") : null;
    return line ? Number(line.dataset.inkTitleLine) : undefined;
  }
  layer.ondblclick = (e) => {
    if (wordExtended) {
      e.preventDefault();
      return;
    }
    if (composing || refused || e.target instanceof HTMLButtonElement || titleLine(e.target))
      return;
    const directEl =
      e.target instanceof Element ? e.target.closest<HTMLElement>("[data-block]") : null;

    const p = hitAt(e.clientX, e.clientY, directEl)?.point;
    if (!p) return;
    const field = paper.block(p.block).fields[p.field];
    if (!field) return;
    e.preventDefault();
    const cell = paper.selectionSteps?.(p).find((step) => step.matrix === "cell");
    if (cell && select(cell.from, cell.to, false, cell)) {
      controls.onDoubleClickPoint?.(p, p.caret, {
        altKey: e.altKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
      });
      return;
    }
    const wb = wordBoundsAt(field.text, p.caret);
    choose({ block: p.block, field: p.field, caret: wb.start }, false);
    input.setSelectionRange(wb.start, wb.end, "forward");
    position(false);
    repaint(p.block);
    emitState();
    controls.onDoubleClickPoint?.({ block: p.block, field: p.field, caret: wb.start }, wb.end, {
      altKey: e.altKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
    });
  };
  function adjacent(point: InkPoint, direction: number) {
    let i = point.block;
    let k = point.field + direction;
    while (i >= 0 && i < paper.length) {
      const fields = paper.block(i).fields;
      if (fields[k])
        return { block: i, field: k, caret: direction > 0 ? 0 : fields[k]!.text.length };
      i += direction;
      k = direction > 0 ? 0 : i >= 0 ? paper.block(i).fields.length - 1 : 0;
    }
    return null;
  }
  // Inline math reads left to right inside right-to-left prose. Enter at
  // the visually adjacent end. Leave through the opposite prose boundary.
  function horizontalNeighbor(
    point: InkPoint,
    direction: number,
    next = adjacent(point, direction),
  ) {
    const block = paper.block(point.block);
    const inMath = block.fields[point.field]!.math;
    const nextIsMath = next?.block === point.block && block.fields[next.field]!.math;
    if (
      inMath === nextIsMath ||
      (!block.paragraph && !block.richParagraph) ||
      !painted.get(point.block)?.element.matches(":dir(rtl)")
    )
      return next;
    const step = inMath ? -direction : direction;
    let edge = point.field;
    while (block.fields[edge + step]?.math) edge += step;
    if (inMath) return adjacent({ ...point, field: edge }, step);
    return {
      block: point.block,
      field: edge,
      caret: step > 0 ? block.fields[edge]!.text.length : 0,
    };
  }
  function move(direction: number, horizontal = false) {
    let target =
      horizontal && active
        ? horizontalNeighbor(active, direction)
        : adjacent(active ?? { block: 0, field: -direction, caret: 0 }, direction);
    // Tab and initial focus visit arguments. Horizontal arrows also
    // visit the containing row immediately before and after each atom.
    while (target && !horizontal && paper.block(target.block).fields[target.field]?.cellBoundary)
      target = adjacent(target, direction);
    if (!target) return false;
    choose(target);
    return true;
  }
  function stepGrapheme(point: InkPoint, direction: number) {
    const text = paper.block(point.block).fields[point.field]!.text;
    const part = graphemeSegmenter
      .segment(text)
      .containing(direction > 0 ? point.caret : point.caret - 1);
    return part
      ? { ...point, caret: part.index + (direction > 0 ? part.segment.length : 0) }
      : null;
  }
  input.onfocus = () => {
    if (rich.transferring) return;
    controls.editing(true);
    if (selection) {
      highlightNativeRange();
      painted.forEach((_, i) => repaint(i));
    } else if (!active) move(1);
    else {
      position(false);
      repaint(active.block);
    }
    emitState();
  };
  input.onblur = () => {
    if (!rich.transferring) leaveEditor();
  };
  function leaveEditor() {
    typing = undefined;
    prose.reset();
    conversion = undefined;
    controls.editing(false);
    currentEmpty?.removeAttribute("data-guide-current");
    currentEmpty = null;
    marks.replaceChildren();
    if (selection) painted.forEach((_, i) => repaint(i));
    else if (active) repaint(active.block);
  }
  function documentEdge(end: boolean, caret = false) {
    for (
      let block = end ? paper.length - 1 : 0;
      block >= 0 && block < paper.length;
      block += end ? -1 : 1
    ) {
      const { fields, title } = paper.block(block);
      // The title's text is stored apart from the body, so one selection cannot hold both.
      if (!fields.length || (title && !caret)) continue;
      const field = end ? fields.length - 1 : 0;
      return { block, field, caret: end ? fields[field]!.text.length : 0 };
    }
    return null;
  }
  function selectAllDocument() {
    if (!paper.selection) return false;
    const first = documentEdge(false);
    const last = documentEdge(true);
    if (!first || !last) return false;
    const object =
      first.block === last.block && paper.selectionSteps?.(first).find((s) => s.unit === "block");
    return select(first, last, false, object || undefined);
  }
  function expandSelection(shrink = false) {
    if (!active || refused || composing) return false;
    const history = scopeHistory;
    if (shrink) {
      const prior = history.pop();
      if (!prior) return false;
      const restored = select(prior.anchor, prior.head, false, prior.range);
      if (restored) scopeHistory = history;
      return restored;
    }
    const origin = anchor();
    const head = selection?.head ?? {
      ...active,
      caret: input.selectionDirection === "backward" ? input.selectionStart : input.selectionEnd,
    };
    const prev = selection ?? {
      from: { ...active, caret: input.selectionStart },
      to: { ...active, caret: input.selectionEnd },
    };
    const steps =
      enteredContent && prev.from.block === prev.to.block
        ? (paper.selectionSteps?.(origin) ?? [])
        : [];
    const same = (a: InkPoint, b: InkPoint) =>
      a.block === b.block && a.field === b.field && a.caret === b.caret;
    const before = (a: InkPoint, b: InkPoint) =>
      a.field < b.field || (a.field === b.field && a.caret <= b.caret);
    const matches = (s: InkSelection) => same(prev.from, s.from) && same(prev.to, s.to);
    const index = steps.findIndex(
      (s) => matches(s) && s.unit === selection?.unit && !!s.cells === !!selection?.cells,
    );
    const next = steps
      .slice(index + 1)
      .find(
        (s) =>
          before(s.from, prev.from) && before(prev.to, s.to) && !(s.unit === "field" && matches(s)),
      );
    if (
      !next &&
      !selection?.cells &&
      typeof selection?.unit !== "number" &&
      selection?.unit !== "field"
    ) {
      const first = documentEdge(false);
      const last = documentEdge(true);
      if (first && last && same(prev.from, first) && same(prev.to, last)) return true;
    }
    const prior = { anchor: origin, head, range: selection };
    const changed = next ? select(next.from, next.to, false, next) : selectAllDocument();
    if (changed) scopeHistory = [...history, prior];
    return changed;
  }
  const finishEvents = ["keydown", "beforeinput", "copy", "cut", "paste", "compositionstart"];
  for (const name of finishEvents) input.addEventListener(name, finishDragSelection, true);
  input.onkeydown = (e) => {
    const converted = conversion;
    conversion = undefined;
    if (composing || e.isComposing) return;
    const column = verticalColumn,
      lineEnd = atLineEnd;
    if (e.key !== "Shift") {
      verticalColumn = undefined;
      atLineEnd = e.key === "End" && !e.ctrlKey && !e.metaKey && !e.altKey;
    }
    // Undo must remain reachable even after deleting the last editable
    // field, when the document consists entirely of protected blocks.
    if (!active) {
      const key = e.key.toLowerCase();
      if (!isReadOnly && !refused && (e.ctrlKey || e.metaKey) && (key === "z" || key === "y")) {
        e.preventDefault();
        paper.history(key === "y" || e.shiftKey);
      }
      return;
    }
    if (refused) {
      if (
        pending.isConnected &&
        choices.isConnected &&
        (e.key === "ArrowDown" || e.key === "ArrowUp")
      ) {
        e.preventDefault();
        selectChoice(choiceIndex + (e.key === "ArrowDown" ? 1 : -1));
        return;
      }
      if (
        pending.isConnected &&
        (e.key === "Enter" || e.key === "Tab" || (choices.isConnected && e.key === " ")) &&
        !isReadOnly
      ) {
        e.preventDefault();
        acceptChoice(choiceIndex);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        dismissRecovery();
      }
      return;
    }
    const key = e.key.toLowerCase();
    if (
      key === "backspace" &&
      converted === version &&
      !isReadOnly &&
      !selection &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey &&
      !e.shiftKey &&
      input.selectionStart === 0 &&
      input.selectionEnd === 0 &&
      paper.history(false)
    ) {
      e.preventDefault();
      return;
    }
    if (e.altKey && e.shiftKey && (key === "arrowup" || key === "arrowdown")) {
      enteredContent = true;
      if (expandSelection(key === "arrowdown")) e.preventDefault();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && key === "a" && expandSelection()) {
      e.preventDefault();
      return;
    }
    // Each paragraph is a separate field, so the browser would stop at its edge.
    const mac = navigator.platform.startsWith("Mac");
    if (
      ((e.ctrlKey || e.metaKey) && (key === "home" || key === "end")) ||
      (mac && e.metaKey && !e.altKey && (key === "arrowup" || key === "arrowdown"))
    ) {
      const edge = documentEdge(key === "end" || key === "arrowdown", !e.shiftKey);
      if (!edge) return;
      if (!e.shiftKey) choose(edge);
      else if (!paper.selection || !select(anchor(), edge)) return;
      e.preventDefault();
      return;
    }
    if (key.startsWith("arrow") || key === "home" || key === "end" || key === "tab") {
      enteredContent = true;
      // Moving away and back can leave the caret where it was. The next word is still a new edit.
      typing = undefined;
    }
    const extending = e.shiftKey && !!paper.selection;
    const plain = !e.altKey && !e.metaKey && !e.ctrlKey;
    if (plain && (key === "arrowup" || key === "arrowdown") && (extending || !e.shiftKey)) {
      const up = key === "arrowup";
      const structural = selection?.cells || selection?.unit !== undefined;
      if (extending || !structural) {
        // Without Shift a range collapses to its near edge and then moves.
        const edge = up ? input.selectionStart : input.selectionEnd;
        const head = e.shiftKey
          ? headPoint(active)
          : ((up ? selection?.from : selection?.to) ?? { ...active, caret: edge });
        const step = verticalStep(head, up, e.shiftKey, column, lineEnd);
        if (step && (!e.shiftKey || select(anchor(), step.point))) {
          if (e.shiftKey) revealCaret();
          else choose(step.point);
          verticalColumn = step.column;
          e.preventDefault();
          return;
        }
      }
      if (e.shiftKey || !selection) {
        // A selection across fields is mirrored into one input. Reproduce
        // the platform's last vertical step without moving inside that mirror.
        if (selection) {
          const edge = mac && paintedLineEdge(selection.head, !up, lineEnd);
          if (edge && select(anchor(), edge)) revealCaret();
          e.preventDefault();
        }
        const rect = column === undefined && caretRect(headPoint(active), lineEnd);
        const base = layer.getBoundingClientRect();
        verticalColumn = rect ? (rect.left - base.left) / currentScale(base) : column;
        return;
      }
    }
    if (rich.active) {
      // Delegate movement and extension within a paragraph to the browser.
      // At a document-object boundary the structured editor takes over.
      if (moveToLineBoundary(e)) return;
      if (key === "home" || key === "end") return;
      if (key === "arrowleft" || key === "arrowright") {
        if (e.metaKey) return;
        const direction = (key === "arrowleft") !== rich.rtl ? -1 : 1;
        const { caret } = headPoint(active);
        const atEdge =
          caret ===
          (direction < 0 ? 0 : paper.block(active.block).fields[active.field]!.text.length);
        const neighbor = atEdge && adjacent(active, direction);
        if (!neighbor) return;
        const leaves = neighbor.block !== active.block;
        if (e.shiftKey) {
          if (leaves && select(anchor(), neighbor)) {
            revealCaret();
            e.preventDefault();
          }
        } else if (
          !selection &&
          input.selectionStart === input.selectionEnd &&
          (leaves || paper.block(neighbor.block).fields[neighbor.field]?.math)
        ) {
          choose(horizontalNeighbor(active, direction, neighbor) ?? neighbor);
          e.preventDefault();
        }
        return;
      }
    }
    if (extending && (key === "arrowleft" || key === "arrowright")) {
      const dir = (key === "arrowleft") !== input.matches(":dir(rtl)") ? -1 : 1;
      const point = headPoint(active);
      let next: InkPoint | null = null;
      const value = paper.block(point.block).fields[point.field]!.text;
      if (dir < 0 ? point.caret === 0 : point.caret === value.length) {
        next = adjacent(point, dir);
        // An inline field boundary is not a character. Include one grapheme
        // unless returning to the original selection boundary.
        if (next?.block === point.block) {
          const base = anchor();
          if (base.block !== next.block || base.field !== next.field || base.caret !== next.caret)
            next = stepGrapheme(next, dir) ?? next;
        }
      } else if (selection) {
        next = stepGrapheme(point, dir);
        // Crossing a formatting boundary consumed no character. When
        // retracing that step collapse on the original side of the seam.
        if (next && (dir < 0 ? next.caret === 0 : next.caret === value.length)) {
          const base = selection.anchor;
          const across = adjacent(next, dir);
          if (
            base.block === point.block &&
            across?.block === base.block &&
            across.field === base.field &&
            across.caret === base.caret
          )
            next = base;
        }
      }
      if (next && select(anchor(), next, true)) {
        revealCaret();
        e.preventDefault();
      } else if (selection) e.preventDefault();
      return;
    }
    if (plain && !prose.active && (key === "home" || key === "end")) {
      // A structured field can occupy several lines or only part of one.
      const edge = paintedLineEdge(headPoint(active), key === "end", lineEnd);
      if (edge && (!e.shiftKey || (extending && select(anchor(), edge)))) {
        if (e.shiftKey) revealCaret();
        else choose(edge);
        atLineEnd = key === "end";
        e.preventDefault();
        return;
      }
    }
    if (selection) {
      if (rich.active && !isReadOnly && key === "enter" && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        if (!paper.replaceSelection?.(version, selection.from, selection.to, "\n\n")) unavailable();
        return;
      }
      if (!isReadOnly && (key === "backspace" || key === "delete")) {
        // A refused deletion has no draft to recover. Keep the selection and
        // the native input intact when the document declines the splice.
        e.preventDefault();
        const deleted = selection.cells
          ? paper.replaceCells?.(version, selection.from, selection.to, "")
          : paper.replaceSelection?.(version, selection.from, selection.to, "", selection.unit);
        if (!deleted) unavailable();
        return;
      }
      if (
        key === "escape" ||
        key.startsWith("arrow") ||
        key === "tab" ||
        key === "home" ||
        key === "end"
      ) {
        e.preventDefault();
        choose(
          key === "escape"
            ? selection.anchor
            : key === "arrowleft" || key === "arrowup" || key === "home"
              ? selection.from
              : selection.to,
        );
      } else if (!isReadOnly && (e.ctrlKey || e.metaKey) && (key === "z" || key === "y")) {
        e.preventDefault();
        choose(selection.anchor);
        paper.history(key === "y" || e.shiftKey);
      }
      return;
    }
    if (moveToLineBoundary(e)) return;
    if (
      (key === "enter" || key === "escape") &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.shiftKey &&
      !e.altKey
    ) {
      const fields = paper.block(active.block).fields;
      const field = fields[active.field];
      if (field?.math) {
        e.preventDefault();
        e.stopPropagation();
        // Exit the formula as a whole. Another argument of this fraction
        // or matrix is not the text that follows it.
        let last = active.field;
        while (
          fields[last + 1]?.math &&
          fields[last + 1]?.cell?.row === field.cell?.row &&
          fields[last + 1]?.cell?.column === field.cell?.column
        )
          last++;
        const next = adjacent({ ...active, field: last }, 1);
        if (next) choose(next);
        else input.blur();
        return;
      }
    }
    if (showToolbar && e.altKey && key === "f10" && toolbar.querySelector("button")) {
      e.preventDefault();
      toolbar.querySelector("button")!.focus();
      return;
    }
    if (
      !isReadOnly &&
      (key === "backspace" || key === "delete") &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      input.selectionStart === input.selectionEnd &&
      paper.eraseSymbol?.(version, { ...active, caret: input.selectionStart }, key === "backspace")
    ) {
      e.preventDefault();
      return;
    }
    const action = isReadOnly
      ? null
      : key === "enter"
        ? "split"
        : key === "backspace"
          ? "joinPrevious"
          : key === "delete"
            ? "joinNext"
            : null;
    if (
      action &&
      (action === "split" || input.selectionStart === input.selectionEnd) &&
      paper.actions?.({ ...active, caret: input.selectionStart }).includes(action)
    ) {
      e.preventDefault();
      apply(action);
      return;
    }
    if (action === "split" && rich.active) {
      e.preventDefault();
      const from = { ...active, caret: input.selectionStart };
      const to = { ...active, caret: input.selectionEnd };
      if (!paper.replaceSelection?.(version, from, to, "\n\n")) unavailable();
      return;
    }
    if (!isReadOnly && (e.ctrlKey || e.metaKey) && (key === "z" || key === "y")) {
      e.preventDefault();
      paper.history(key === "y" || e.shiftKey);
    } else if (key === "tab") {
      if (move(e.shiftKey ? -1 : 1)) e.preventDefault();
    } else if (!e.shiftKey && input.selectionStart === input.selectionEnd) {
      if (key === "arrowleft" || key === "arrowright") {
        const backward = (key === "arrowleft") !== input.matches(":dir(rtl)");
        if (
          backward
            ? !input.selectionStart && move(-1, true)
            : input.selectionEnd === input.value.length && move(1, true)
        )
          e.preventDefault();
      }
    }
  };
  input.onselectionchange = selectionChanged;
  function selectionChanged() {
    if (selection) {
      if (rich.active && !stateCache) tools();
      return;
    }
    if (
      input.selectionStart === lastStart &&
      input.selectionEnd === lastEnd &&
      input.selectionDirection === lastDirection
    )
      return;
    if (active && !refused && !composing && focused()) {
      scopeHistory = [];
      tools();
      position(false);
      repaint(active.block);
    }
  }
  function dismissRecovery() {
    if (!active) return;
    clearPending();
    notice.hidden = true;
    recovered = false;
    input.style.cssText = caretStyle;
    controls.hold(null);
    choose(active);
  }
  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.textContent = "Esc";
  dismiss.style.cssText =
    "float:right;margin-inline-start:8px;padding:0 4px;border:1px solid var(--border,#aaa);border-radius:4px;cursor:pointer";
  dismiss.onclick = dismissRecovery;
  function hold() {
    recovered = controls.hold(input.value);
    notice.replaceChildren(dismiss, recovered ? controls.refused : controls.unstored);
  }
  function parkAtCaret() {
    const caret = rich.caret();
    const edge = caret ?? (prose.active ? input.getBoundingClientRect() : undefined);
    rich.release();
    prose.reset();
    if (!edge) return;
    const box = layer.getBoundingClientRect();
    const scale = currentScale(box);
    const height = caret ? edge.height / scale : size;
    input.style.left = (edge.left - box.left) / scale + "px";
    input.style.top =
      Math.max(viewport.top, Math.min((edge.top - box.top) / scale, viewport.bottom - height)) +
      "px";
    input.style.height = height + "px";
  }
  function showRecovery() {
    parkAtCaret();
    hold();
    notice.hidden = false;
    // Keep the original focused input so IME, selection and copying continue
    // to work. Position both elements without reflowing the paper.
    notice.style.paddingBottom = "42px";
    placePopup(notice);
    Object.assign(input.style, {
      opacity: "1",
      pointerEvents: "auto",
      zIndex: "4",
      left: notice.offsetLeft + 8 + "px",
      top: notice.offsetTop + notice.offsetHeight - 36 + "px",
      width: Math.max(1, notice.offsetWidth - 16) + "px",
      height: "28px",
      padding: "3px 5px",
      boxSizing: "border-box",
      border: "1px solid var(--border,#aaa)",
      borderRadius: "3px",
      background: "var(--background,Canvas)",
      color: "var(--foreground,CanvasText)",
      font: "13px/1.4 var(--font-mono,monospace)",
      overflow: "auto",
    });
  }
  function commit(event?: Event) {
    if (isReadOnly || detached || !active || composing) {
      if (composing && prose.active) prose.fitComposition();
      if (!composing && isReadOnly && active && !pending.isConnected) {
        const orig = paper.block(active.block).fields[active.field]?.text ?? "";
        if (input.value !== orig) {
          refused = true;
          showRecovery();
        }
      }
      return;
    }
    const wasPending = pending.isConnected;
    if (wasPending) refused = false;
    else if (refused) {
      hold();
      return;
    }
    if (selection) {
      const deleting = event instanceof InputEvent && event.inputType.startsWith("delete");
      const group =
        event instanceof InputEvent &&
        event.inputType === "insertText" &&
        event.data === input.value &&
        input.value &&
        selection.from.block === selection.to.block
          ? {}
          : undefined;
      if (
        paper.replaceSelection?.(
          version,
          selection.from,
          selection.to,
          input.value,
          selection.unit,
          group,
        )
      ) {
        if (group && active)
          typing = {
            group,
            until: performance.now() + 750,
            revision: version,
            point: { ...active, caret: input.selectionEnd },
          };
        return;
      }
      if (deleting) {
        input.value = paper.selection?.(version, selection.from, selection.to) ?? "";
        input.setSelectionRange(0, input.value.length);
        return;
      }
      selection = undefined;
    } else {
      const field = paper.block(active.block).fields[active.field]!;
      const original = field.text;
      if (input.value === original) {
        if (wasPending) {
          clearPending();
          choose({ ...active, caret: input.selectionEnd });
        }
        return;
      }
      if ((field.math || field.cell || input.value.includes("\\")) && paper.typeMath) {
        const result = paper.typeMath(
          version,
          { ...active, caret: input.selectionEnd },
          input.value,
        );
        if (result === true) {
          clearPending();
          return;
        }
        if (result) {
          refused = true;
          parkAtCaret();
          pending.textContent = result.preview;
          if (!commandPopup.isConnected) layer.append(commandPopup);
          showChoices(result.choices ?? []);
          if (!wasPending) tools();
          return;
        }
      }
      if (wasPending) clearPending();
      if (input.value.includes("\n") && paper.replaceSelection) {
        // The native textarea also includes the old suffix after a paste.
        // Leave that suffix outside the edit so the caret stays before it.
        const end = input.selectionEnd;
        const suffix = input.value.slice(end);
        const to = original.endsWith(suffix) ? original.length - suffix.length : original.length;
        if (
          paper.replaceSelection(
            version,
            { ...active, caret: 0 },
            { ...active, caret: to },
            original.endsWith(suffix) ? input.value.slice(0, end) : input.value,
          )
        )
          return;
      }
      const caret = input.selectionEnd;
      const data =
        event instanceof InputEvent && event.inputType === "insertText" && !event.isComposing
          ? event.data
          : null;
      const from = caret - (data?.length ?? 0);
      const after = input.value.slice(caret);
      if (
        !field.math &&
        data &&
        from >= 0 &&
        input.value === original.slice(0, from) + data + after &&
        original.length >= from + after.length &&
        original.endsWith(after)
      ) {
        const now = performance.now();
        const point = { ...active, caret };
        // Typing over a selection begins a new edit, undone with what follows.
        const inserted = original.length === from + after.length;
        const group =
          inserted &&
          typing &&
          typing.point.block === point.block &&
          typing.point.field === point.field &&
          typing.point.caret === from &&
          typing.revision === version &&
          now < typing.until
            ? typing.group
            : {};
        if (paper.replace(version, point, input.value, group)) {
          typing = { group, point, revision: version, until: now + 750 };
          return;
        }
      } else if (paper.replace(version, { ...active, caret }, input.value)) return;
    }
    refused = true;
    tools();
    marks.replaceChildren();
    showRecovery();
  }
  input.onbeforeinput = (e) => {
    if (
      active &&
      !selection &&
      !isReadOnly &&
      !composing &&
      !refused &&
      e.cancelable &&
      e.inputType === "insertText" &&
      e.data
    ) {
      const result = paper.typeText?.(
        version,
        { ...active, caret: input.selectionStart },
        e.data,
        input.selectionEnd,
      );
      if (result) {
        e.preventDefault();
        // A closing delimiter advances to the next caret in the same
        // cell. Tab alone skips the empty exit to reach the next cell.
        if (result === "advance") move(1, true);
        conversion = result === "converted" ? version : undefined;
        return;
      }
    }
    if (isReadOnly && !e.inputType.startsWith("history")) {
      e.preventDefault();
      return;
    }
    if (
      !isReadOnly &&
      !composing &&
      !refused &&
      (e.inputType === "historyUndo" || e.inputType === "historyRedo")
    ) {
      e.preventDefault();
      paper.history(e.inputType === "historyRedo");
    }
  };

  bindClipboard(
    input,
    () => ({
      paper,
      version,
      active,
      selection,
      locked: isReadOnly || composing || refused,
    }),
    focused,
    controls.clipboardPort,
  );
  input.oninput = commit;
  input.addEventListener("compositionstart", startComposition);
  input.addEventListener("compositionend", finishComposition);
  function startComposition() {
    composing = true;
    tools();
  }
  function finishComposition() {
    endComposition();
  }
  function endComposition(cancelled = false) {
    composing = false;
    if (prose.active) syncProse();
    if (!cancelled) commit();
    if (isReadOnly) rich.release();
    if (deferredLayout) {
      const { metrics, fonts } = deferredLayout;
      deferredLayout = undefined;
      relayout(metrics, fonts);
    }
    tools();
  }

  function recomputeSearch(preserveActive = false, changed?: number) {
    search.refresh(paper, preserveActive, changed);
    painted.forEach((_, i) => repaint(i));
    highlightSearchNative();
    return currentSearchState();
  }

  function revealActiveMatch(focusMatch = false) {
    const match = search.active;
    if (!match) return;
    if (!painted.has(match.block)) {
      scrollToLayerY(Math.max(0, tops[match.block]! - marginTop));
      render();
    } else {
      const blockTop = tops[match.block]!;
      if (
        blockTop < viewport.top + 16 ||
        blockTop + paintedHeights[match.block]! > viewport.bottom - 16
      ) {
        scrollToLayerY(Math.max(0, blockTop - marginTop));
        render();
      }
    }
    painted.forEach((_, i) => repaint(i));
    highlightSearchNative();
    if (focusMatch) {
      choose({ block: match.block, field: match.field, caret: match.from }, false);
      input.setSelectionRange(match.from, match.to);
      position(false);
      repaint(match.block);
    }
  }

  function bindPaperSubscription() {
    return paper.subscribe((point, changedAt, changedCount, dirty) => {
      if (changedCount === 1) measurement.yieldToInput();
      reading = undefined;
      resetReturn();
      scopeHistory = [];
      enteredContent = true;
      selection = undefined;
      drag = undefined;
      const i = changedAt ?? point.block;
      // A source-only invocation has no editable caret. Preserve the
      // previous field if it survived the edit, including undo and redo.
      const fieldAt = (p: InkPoint) =>
        p.block >= 0 && p.block < paper.length ? paper.block(p.block).fields[p.field] : undefined;
      if (fieldAt(point)) active = point;
      else {
        const prior = active && fieldAt(active);
        if (active && prior) {
          point = { ...active, caret: Math.min(active.caret, prior.text.length) };
          active = point;
        } else active = undefined;
      }
      recent.delete(i);
      // Position changes to either side of a shared line invalidate both rows.
      const deltaLength = paper.length - heights.length;
      const start = changedAt ?? i;
      const end = start + (changedCount ?? 1);
      const earlier = measurement.runIns[start - 1] || measurement.runInWidth(start - 1);
      // A structural change can leave the next paragraph with a different predecessor.
      const later =
        (deltaLength !== 0 && end < paper.length && !!measurement.paragraphLayout(end)) ||
        measurement.runIns[end - deltaLength - 1] ||
        measurement.runInWidth(end - 1);
      if (earlier || later) {
        changedAt = earlier ? start - 1 : start;
        changedCount = Math.min(paper.length, later ? end + 1 : end) - changedAt;
      }
      const structureChanged = !!earlier || !!later || deltaLength !== 0 || (changedCount ?? 1) > 1;
      // Canvas edits can calculate exact geometry from font metrics. A DOM
      // visibility read here forces synchronous layout on every typed key.
      const plan = !structureChanged && !dirty?.length ? planFor(i) : null;
      if (plan || (structureChanged && (!dirty?.length || deltaLength))) rich.release();
      if (!plan && embedded && !layer.getClientRects().length) {
        rich.release();
        // Source mode can publish changes while the Visual tab has no layout.
        // Rebuild estimates and let hydration resume once rows have geometry.
        for (const row of painted.values()) row.element.remove();
        painted.clear();
        recent.clear();
        initHeights();
        stats = documentStats(paper);
        paginate();
        syncPortals();
      } else if (dirty?.length && !deltaLength) {
        // Run-in headings and paragraph insets also depend on neighboring rows.
        const affected = new Set<number>();
        for (const index of dirty) {
          if (index > 0) affected.add(index - 1);
          affected.add(index);
          if (index + 1 < paper.length) affected.add(index + 1);
        }
        // A citation refresh can invalidate distant rows on each key. Keep
        // the actual host if only its literal changed and the preceding
        // block (which determines its indentation) did not change. Measure
        // the entire affected range as usual, including this row.
        const current = active && painted.get(active.block);
        const retained =
          active &&
          current &&
          !dirty.includes(active.block - 1) &&
          rich.retain(current.element, paper.block(active.block))
            ? active.block
            : undefined;
        if (retained === undefined) rich.release();
        const rows = [...affected].sort((a, b) => a - b);
        for (const index of rows) {
          recent.delete(index);
          if (index === retained) continue;
          painted.get(index)?.element.remove();
          painted.delete(index);
        }
        // Group adjacent rows so all their DOM writes precede the first
        // layout read. Never measure the intervening pages of a sparse edit.
        for (let at = 0; at < rows.length;) {
          const first = rows[at++]!;
          let count = 1;
          while (rows[at] === first + count) {
            count++;
            at++;
          }
          measurement.splice(first, count, count);
        }
        for (const index of dirty) stats.update(index);
        paginate(rows[0], rows.at(-1));
        render();
        syncPortals();
      } else if (structureChanged) {
        const delta = paper.length - heights.length;
        if (changedAt !== undefined && changedCount !== undefined && changedCount <= 64) {
          const oldCount = changedCount - delta;
          const oldEnd = changedAt + oldCount;
          const shifted: [number, { element: HTMLElement; plan: Paragraph | null }][] = [];
          for (const [idx, row] of painted) {
            if (idx >= changedAt && idx < oldEnd) {
              row.element.remove();
              painted.delete(idx);
            } else if (idx >= oldEnd) {
              painted.delete(idx);
              const nextIdx = idx + delta;
              row.element.dataset.block = String(nextIdx);
              shifted.push([nextIdx, row]);
            }
          }
          for (const [nextIdx, row] of shifted) painted.set(nextIdx, row);
          recent.clear();
          measurement.splice(changedAt, oldCount, changedCount);

          stats.splice(changedAt, oldCount, changedCount);
          for (const index of dirty ?? []) {
            if (index >= changedAt && index < changedAt + changedCount) continue;
            painted.get(index)?.element.remove();
            painted.delete(index);
            measurement.splice(index, 1, 1);
            stats.update(index);
          }
        } else {
          for (const row of painted.values()) row.element.remove();
          painted.clear();
          recent.clear();
          initHeights();
          stats = documentStats(paper);
        }
        paginate();
        render();
        syncPortals();
      } else {
        stats.update(i);
        const row = painted.get(i);
        const hadNotes = !!measurement.noteHeights[i];
        const previousSkip = measurement.displaySkips[i] ?? 0;
        if (plan || paper.block(i).pageBreak) {
          measurement.displaySkips[i] = 0;
          measurement.pageCuts[i] = undefined;
          measurement.proofSkips[i] = undefined;
          measurement.headingInsets[i] = undefined;
        }
        if (paper.block(i).pageBreak) {
          measurement.noteHeights[i] = 0;
          row?.element.remove();
          painted.delete(i);
          heights[i] = 0;
          measured[i] = 1;
          paginate(i);
          render();
          syncPortals();
        } else if (plan) {
          const height = plan.height;
          const resized = hadNotes || previousSkip > 0 || height !== heights[i];
          measurement.noteHeights[i] = 0;
          heights[i] = height;
          measured[i] = 1;
          if (row && row.plan) {
            row.plan = plan;
            describeCanvas(row.element, i, plan);
          } else if (row) {
            row.element.remove();
            painted.delete(i);
          }
          if (resized) {
            paginate(i);
            render();
          } else if (!row || !row.plan) {
            render();
          }
        } else if (row) {
          // The native editor already owns the new text. Keep its mirror
          // and selection geometry alive when the block is still literal.
          const literal =
            prose.active &&
            !dirty &&
            i === active?.block &&
            literalParagraph(paper.block(i)) &&
            row.element.getAttribute("aria-hidden") === "true" &&
            row.element.querySelector('[data-ink-field="0"]');
          const nextEl =
            literal || rich.retain(row.element, paper.block(i))
              ? row.element
              : createBlockElement(i, null);
          if (literal) {
            literal.textContent = paper.block(i).fields[0]!.text || "\u200b";
          } else if (nextEl !== row.element) {
            rich.release();
            retainPortals(i, row.element, nextEl);
            nextEl.dataset.page = String(pages[i]);
            nextEl.style.top = tops[i] + "px";
            row.element.replaceWith(nextEl);
            row.element = nextEl;
            row.plan = null;
          }
          const height = nextEl.offsetHeight;
          measured[i] = 1;
          const resized =
            measurement.measureBlockParts(i, nextEl) || hadNotes || height !== heights[i];
          if (resized) {
            heights[i] = height;
            paginate(i);
            render();
          }
          if (!resized) applyPageGaps(i, nextEl);
          if (controls.figures || controls.artworks) syncPortals();
        } else {
          const height = measurement.measureRows(i, 1)[0]!;
          measured[i] = 1;
          if (
            hadNotes ||
            measurement.noteHeights[i] ||
            height !== heights[i] ||
            previousSkip !== (measurement.displaySkips[i] ?? 0)
          ) {
            heights[i] = height;
            paginate(i);
            render();
          }
        }
      }
      if (search.query) {
        const otherBlocksChanged = dirty?.some((block) => block !== i);
        recomputeSearch(true, structureChanged || otherBlocksChanged ? undefined : i);
      }
      if (!structureChanged && i !== point.block) repaint(i);
      if (!active) {
        prose.reset();
        version = paper.revision;
        input.value = "";
        marks.replaceChildren();
        tools();
      } else if (focused()) choose(point);
      else {
        active = point;
        version = paper.revision;
        const field = paper.block(point.block).fields[point.field];
        if (field) {
          input.value = field.text;
          input.setSelectionRange(point.caret, point.caret);
        }
        position(false);
        repaint(i);
        tools();
      }
    });
  }

  let unsubscribe = bindPaperSubscription();

  let deferredLayout: { metrics: InkPageMetrics | undefined; fonts: boolean } | undefined;
  function relayout(nextMetrics?: InkPageMetrics, fontsLoaded = false) {
    if (composing && rich.active) {
      deferredLayout = {
        metrics: nextMetrics ?? deferredLayout?.metrics,
        fonts: fontsLoaded || !!deferredLayout?.fonts,
      };
      return;
    }
    if (detached) return;
    if (nextMetrics) {
      sheets.replaceChildren();
      paintedSheets.clear();
      metrics = nextMetrics;
      marginLeft = metrics.marginLeft;
      marginRight = metrics.marginRight;
      marginTop = metrics.marginTop;
      marginBottom = metrics.marginBottom;
      pageGap = metrics.gap;
      pageHeight = Math.max(100, metrics.paperHeight - metrics.marginTop - metrics.marginBottom);
      size = metrics.fontSize;
    }
    const next = measureWidth();
    if (next !== width || nextMetrics || fontsLoaded) {
      if (nextMetrics || fontsLoaded) layout = paperLayout();
      const anchor = visibleCaretAnchor();
      rich.read();
      const nativeRange = rich.active ? selection : undefined;
      rich.release();
      const prevWidth = width;
      width = next;
      if (!embedded) layer.style.width = width + marginLeft + marginRight + "px";
      for (const { element } of painted.values()) element.remove();
      painted.clear();
      recent.clear();
      if (nextMetrics || fontsLoaded) initHeights();
      else initHeights(heights, prevWidth);
      paginate();
      if (anchor) scrollToAnchor(anchor);
      render();
      if (nativeRange && document.activeElement === input) {
        choose(nativeRange.anchor, false);
        select(nativeRange.anchor, nativeRange.head);
      } else position(document.activeElement === input);
      emitState();
      return;
    }
    painted.forEach((_, i) => repaint(i));
    render();
  }

  // A cold start may have measured the fallback font. Discard those advances
  // once the paper fonts arrive so canvas carets and line wraps agree.
  if (embedded && document.fonts.status === "loading") {
    void document.fonts.ready.then(() => relayout(undefined, true));
  }
  const resize = new ResizeObserver(() => {
    if (!layer.getClientRects().length) return;
    measurement.resume();
    relayout();
  });
  resize.observe(scroll);
  const onScroll = (event: Event) => {
    if (!event.isTrusted) {
      if (scrollRaf) {
        cancelAnimationFrame(scrollRaf);
        scrollRaf = 0;
      }
      render();
      return;
    }
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      if (!detached) render(true);
    });
  };
  // Equation scrolling moves the formula independently of the page
  // overlay used for the caret and selection.
  function onEquationScroll(event: Event) {
    if (event.target instanceof HTMLElement && event.target.hasAttribute("data-ink-scrollable")) {
      if (selection) highlightNativeRange();
      else position(false);
    }
  }
  layer.addEventListener("scroll", onEquationScroll, true);
  scroll.addEventListener("scroll", onScroll, { passive: true });
  // A reload can discard the renderer without running React cleanups.
  // Retain only in-flight input. A bfcache page keeps its live editor.
  function holdOnExit(event?: PageTransitionEvent) {
    if (!event?.persisted && (composing || pending.isConnected)) controls.hold(input.value);
  }
  const ownerWindow = scroll.ownerDocument.defaultView;
  ownerWindow?.addEventListener("pagehide", holdOnExit);
  render();

  function readSelection(): InkViewState {
    rich.read();
    return readViewState({
      paper,
      input,
      active,
      selection,
      isReadOnly,
      composing,
      refused,
      stats,
      totalPages,
    });
  }

  function snapshot(): InkViewState {
    return (stateCache ??= readSelection());
  }

  return {
    // Commands can run before the browser delivers selectionchange.
    // Read native endpoints without replacing the subscribed snapshot.
    readSelection,
    state: () =>
      composing ? ("composing" as const) : refused ? ("unconverted" as const) : ("clean" as const),
    snapshot,
    // Restoring a saved history changes command availability without
    // publishing an edit, moving the selection or measuring the page.
    refreshHistory: emitState,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    focus(options?: { preventScroll?: boolean }) {
      if (detached) return;
      if (!active) move(1);
      focusInput(options);
    },
    apply,
    command: runCommand,
    setReadOnly(next: boolean) {
      if (isReadOnly === next) return;
      isReadOnly = next;
      scroll.dataset.inkEditable = String(!next);
      input.readOnly = next;
      if (next && rich.active && selection && !composing) {
        rich.release();
        highlightNativeRange();
      }
      if (focused() && !composing) position(false);
      emitState();
    },
    scrollTop: () => scroll.scrollTop,
    setScrollTop(top: number) {
      if (detached) return;
      scroll.scrollTop = top;
      render();
    },
    history(redo: boolean) {
      if (isReadOnly || detached || composing || refused) return false;
      const ok = paper.history(redo);
      emitState();
      return ok;
    },
    goToPage(requested: number) {
      if (detached || !pageStarts.length) return;
      const target = Math.max(1, Math.min(totalPages, Math.floor(requested)));
      // The last page stays the last one when measuring adds pages.
      scrollToAnchor({ page: target === totalPages ? Infinity : target });
      visiblePage = target;
      render();
      controls.onPageChange?.(visiblePage, totalPages);
    },
    goToBlock(blockIndex: number) {
      if (detached || blockIndex < 0 || blockIndex >= paper.length) return;
      const fields = paper.block(blockIndex).fields;
      scrollToAnchor({ block: blockIndex, offset: marginTop });
      render();
      if (fields.length) choose({ block: blockIndex, field: 0, caret: 0 }, false);
    },
    page: () => visiblePage,
    pageCount: () => totalPages,
    searchState: currentSearchState,
    find(query: string, options?: { caseSensitive?: boolean; wholeWord?: boolean }) {
      search.configure(query, options);
      const result = recomputeSearch(false);
      if (result.total > 0) revealActiveMatch(false);
      return result;
    },
    navigateFind(direction: 1 | -1) {
      if (!search.total) return currentSearchState();

      search.navigate(direction);
      revealActiveMatch(false);
      return currentSearchState();
    },
    replaceFind(replacement: string, all = false) {
      if (isReadOnly || detached || composing || refused || !search.total) return false;

      const updates = search.replacements(paper, replacement, all);
      const first = updates[0];
      if (!first) return false;
      const replaced =
        updates.length === 1
          ? paper.replace(paper.revision, first.point, first.text)
          : (paper.replaceFields?.(paper.revision, updates) ?? false);
      // The document subscription has already refreshed matches and highlights.
      if (replaced && search.total) revealActiveMatch(false);
      return replaced;
    },
    clearFind() {
      if (!search.query && !search.total) return;

      search.clear();
      searchMarks.replaceChildren();
      painted.forEach((_, i) => repaint(i));
    },
    selectAll() {
      return !detached && expandSelection();
    },
    refreshGeneratedContent() {
      relayout(undefined, true);
    },
    syncLayout(nextMetrics?: InkPageMetrics) {
      relayout(nextMetrics);
    },
    replaceDocument(
      nextPaper: InkDocument,
      sameOwner?: (before: number, after: number) => boolean,
    ) {
      if (detached || nextPaper === paper || pending.isConnected) return;
      if (rich.active && composing) {
        if (!controls.hold(input.value)) return;
        composing = false;
        active = undefined;
        rich.release();
        input.blur();
        input.value = "";
      }
      measurement.cancel();
      unsubscribe();
      const prevHeights = heights;
      resetReturn();
      sheets.replaceChildren();
      paintedSheets.clear();
      let end = 0;
      let direction: typeof input.selectionDirection = "none";
      if (active) {
        rich.read();
        end = input.selectionEnd;
        direction = input.selectionDirection;
        const next =
          !selection &&
          survivingParagraph(paper, nextPaper, {
            ...active,
            caret: input.selectionStart,
          });
        rich.release();
        active = next && (!sameOwner || sameOwner(active.block, next.block)) ? next : undefined;
        prose.reset();
        if (!active) {
          input.blur();
          input.value = "";
        }
      }
      paper = nextPaper;
      version = paper.revision;
      reading = undefined;
      selection = undefined;
      scopeHistory = [];
      enteredContent = false;
      drag = undefined;
      composing = false;
      refused = false;
      marks.replaceChildren();
      for (const { element } of painted.values()) element.remove();
      painted.clear();
      recent.clear();
      spareCanvases.length = 0;
      unsubscribe = bindPaperSubscription();
      initHeights(prevHeights, width);
      stats = documentStats(paper);
      paginate();
      if (active) {
        // The complete field is unchanged, so both UTF-16 endpoints still apply.
        input.value = paper.block(active.block).fields[active.field]!.text;
        input.setSelectionRange(active.caret, end, direction);
      }
      render();
      syncPortals();
      if (search.query) recomputeSearch(true);
      if (active && document.activeElement === input) position(false);
      tools();
      emitState();
    },
    unmount() {
      if (detached) return;
      detached = true;
      rich.release(false);
      for (const name of finishEvents) input.removeEventListener(name, finishDragSelection, true);
      resetReturn();
      measurement.cancel();
      if (scrollRaf) {
        cancelAnimationFrame(scrollRaf);
        scrollRaf = 0;
      }
      if (pointerMoveRaf) {
        cancelAnimationFrame(pointerMoveRaf);
        pointerMoveRaf = 0;
      }
      pendingPointerMove = null;
      ownerWindow?.removeEventListener("pagehide", holdOnExit);
      holdOnExit();
      layer.onpointerdown = null;
      layer.onmousedown = null;
      layer.onkeydown = layer.onclick = null;
      layer.ondblclick = null;
      layer.onpointermove =
        layer.onpointercancel =
        layer.onpointerup =
        layer.onlostpointercapture =
          null;
      input.oninput = null;
      input.onbeforeinput = null;
      input.oncopy = input.oncut = input.onpaste = null;
      input.onkeydown = null;
      input.onfocus = null;
      input.onblur = null;
      input.onselectionchange = null;
      unsubscribe();
      disconnectPortals();
      resize.disconnect();
      recent.clear();
      painted.clear();
      paintedSheets.clear();
      listeners.clear();
      layer.removeEventListener("scroll", onEquationScroll, true);
      scroll.removeEventListener("scroll", onScroll);
      delete scroll.dataset.scientInk;
      delete scroll.dataset.inkEditable;
      if (embedded) {
        delete host.dataset.paged;
        host.style.removeProperty("--scient-paged-height");
        layer.remove();
      } else {
        toolbar.remove();
        scroll.remove();
      }
    },
  };
}
