import { observeResize } from "~/lib/observeResize";
import { mathArrayCellSelector } from "./mathEditingGuides";

/** amsmath's \\mintagsep: the least space TeX leaves between a formula and its number. */
const TAG_GAP_EM = 0.5;
/** Each side of a numbered display reserves this gutter (scient-latex.css). */
const GUTTER_EM = 3;

type EquationFit = "center" | "beside" | "below" | null;

interface FitMeasure {
  readonly fit: EquationFit;
  /** Unset for a single number on its own line, which may wrap there and so has no width of its own. */
  readonly space: string | null;
}

/**
 * Places numbers as amsmath places a right tag: in the gutters, else formula centred on the
 * line, else moved left just clear of the number, else number on the line below. Layout
 * pixels ignore zoom, and the choice never reads its own placement, so it cannot oscillate.
 */
function measureFit(
  root: HTMLElement,
  formula: Element | null | undefined,
  { em, number, count }: Tags = readTags(root),
): FitMeasure | null {
  const width = root.clientWidth;
  if (!(formula instanceof HTMLElement) || width === 0) return null;
  const ink = formula.offsetWidth;
  if (ink === 0) return null;
  const space = number + TAG_GAP_EM * em;
  const fit =
    space <= GUTTER_EM * em && ink <= width - 2 * GUTTER_EM * em
      ? null
      : ink <= width - 2 * space
        ? "center"
        : ink + space <= width
          ? "beside"
          : "below";
  return { fit, space: fit === "below" && count === 1 ? null : `${space}px` };
}

interface Tags {
  readonly em: number;
  /** The widest number. */
  readonly number: number;
  readonly count: number;
}

function readTags(root: HTMLElement): Tags {
  const labels = root.querySelectorAll<HTMLElement>("[data-latex-equation-row]");
  let number = 0;
  for (const label of labels) number = Math.max(number, label.offsetWidth);
  return { em: parseFloat(getComputedStyle(root).fontSize) || 16, number, count: labels.length };
}

/** Returns whether the block's height may have changed: only a number moving below does. */
function applyFit(root: HTMLElement, measure: FitMeasure): boolean {
  if (
    measure.space !== null &&
    root.style.getPropertyValue("--scient-equation-tag-space") !== measure.space
  )
    root.style.setProperty("--scient-equation-tag-space", measure.space);
  const previous = root.getAttribute("data-equation-fit");
  if (previous === measure.fit) return false;
  if (measure.fit) root.setAttribute("data-equation-fit", measure.fit);
  else root.removeAttribute("data-equation-fit");
  return previous === "below" || measure.fit === "below";
}

/** A number moved to its own line changes a block's height after pagination measured it. */
function reportResized(root: HTMLElement) {
  root.dispatchEvent(new Event("scient-latex-content-resized", { bubbles: true }));
}

// Passive formulas are measured when their size is delivered, while layout is still clean,
// and their placements are written together in the next frame, so no fit forces a layout.
const pendingFits = new Map<HTMLElement, { measure: FitMeasure; placed: () => void }>();
let fitFrame = 0;

function scheduleFit(root: HTMLElement, measure: FitMeasure, placed: () => void) {
  pendingFits.set(root, { measure, placed });
  if (!fitFrame) fitFrame = requestAnimationFrame(flushFits);
}

function flushFits() {
  fitFrame = 0;
  const batch = [...pendingFits];
  pendingFits.clear();
  for (const [root, { measure, placed }] of batch) {
    if (!root.isConnected) continue;
    const previous = root.getAttribute("data-equation-fit");
    const resized = applyFit(root, measure);
    if (root.getAttribute("data-equation-fit") !== previous) placed();
    if (resized) reportResized(root);
  }
}

// A change to an unnumbered display can reuse the same wrapper.
function clearFit(root: HTMLElement) {
  root.removeAttribute("data-equation-fit");
  root.removeAttribute("data-equation-last-below");
  root.removeAttribute("data-equation-clip");
  root.style.removeProperty("--scient-equation-tag-space");
}

/** Match outer equation rows to MathLive's rendered baselines without changing math. */
export function positionEquationNumbers(root: HTMLElement, rowCount: number): () => void {
  // Live paper gives each tag a grid row. A top measured against the whole
  // display would be applied again relative to that row. Node views can be
  // detached here, so check the paper again when layout is delivered.
  if (root.closest("[data-live-typesetting]")) return () => {};
  // Passive single equations expose their ascent/depth in the rendered struts.
  // Use those metrics without reading layout; only the line's width is observed.
  if (rowCount <= 1) {
    let active: (() => void) | undefined;
    let stopFit: (() => void) | undefined;
    // Numbers and font size are read again only when the block's height changes, as a new
    // font size changes it; a resize that changes only the width costs two layout reads.
    let tags: { value: Tags; height: number } | undefined;
    const place = () => {
      const shadow = root.querySelector(".scient-latex-math-preview")?.shadowRoot;
      const ascent = shadow?.querySelector<HTMLElement>(".ML__latex > .ML__strut");
      const extent = shadow?.querySelector<HTMLElement>(".ML__latex > .ML__strut--bottom");
      const height = parseFloat(ascent?.style.height ?? ""),
        total = parseFloat(extent?.style.height ?? "");
      const below =
        root.getAttribute("data-equation-fit") === "below" ||
        !!root.closest("[data-live-typesetting]");
      for (const number of root.querySelectorAll<HTMLElement>("[data-latex-equation-row]")) {
        if (!below && Number.isFinite(height) && Number.isFinite(total)) {
          number.style.top = `calc(50% + ${height - total / 2}em)`;
          number.style.transform = "translateY(-.8em)";
        } else {
          number.style.removeProperty("top");
          number.style.removeProperty("transform");
        }
      }
    };
    const refresh = () => {
      active?.();
      active = undefined;
      stopFit?.();
      stopFit = undefined;
      pendingFits.delete(root);
      if (root.querySelector("math-field")) {
        active = observeEquationNumbers(root, 1);
        return;
      }
      place();
      // Each new subscription reports the current size once, so a new rendering is
      // fitted too. Blocks skipped off screen report nothing until they render.
      stopFit = observeResize(root, (entries) => {
        const size = entries.at(-1)?.contentRect;
        if (!size || size.width === 0) return;
        if (root.closest("[data-live-typesetting]")) {
          place();
          return;
        }
        if (tags?.height !== size.height) tags = { value: readTags(root), height: size.height };
        const measure = measureFit(
          root,
          root.querySelector(".scient-latex-math-preview:not([hidden])"),
          tags.value,
        );
        if (measure) scheduleFit(root, measure, place);
      });
    };
    root.addEventListener("scient-latex-math-mounted", refresh);
    root.addEventListener("scient-latex-math-preview", refresh);
    refresh();
    return () => {
      active?.();
      stopFit?.();
      pendingFits.delete(root);
      clearFit(root);
      root.removeEventListener("scient-latex-math-mounted", refresh);
      root.removeEventListener("scient-latex-math-preview", refresh);
    };
  }
  let dispose: (() => void) | undefined;
  const refresh = () => {
    dispose?.();
    dispose = observeEquationNumbers(root, rowCount);
  };
  root.addEventListener("scient-latex-math-mounted", refresh);
  root.addEventListener("scient-latex-math-preview", refresh);
  refresh();
  return () => {
    root.removeEventListener("scient-latex-math-mounted", refresh);
    root.removeEventListener("scient-latex-math-preview", refresh);
    dispose?.();
    clearFit(root);
  };
}

interface RowLayout {
  root: HTMLElement;
  formula: Element | null;
  measureRows: () => (() => boolean) | undefined;
}

// Fit changes can move the formula. Apply them together, then read every
// baseline before writing any tag positions or notifying pagination.
const pendingRows = new Set<RowLayout>();
let rowFrame = 0;
function flushRows() {
  rowFrame = 0;
  const batch = [...pendingRows].filter(({ root }) => !root.closest("[data-live-typesetting]"));
  pendingRows.clear();
  const fits = batch.map(({ root, formula }) => measureFit(root, formula));
  const resized = new Set<HTMLElement>();
  for (const [index, { root }] of batch.entries()) {
    const fit = fits[index];
    if (fit && applyFit(root, fit)) resized.add(root);
  }
  const placements = batch.map(({ measureRows }) => measureRows());
  for (const [index, { root }] of batch.entries()) {
    if (placements[index]?.()) resized.add(root);
  }
  for (const root of resized) reportResized(root);
}

function observeEquationNumbers(root: HTMLElement, rowCount: number): (() => void) | undefined {
  const math = root.querySelector("math-field");
  const preview = root.querySelector(".scient-latex-math-preview");
  const shadow = math?.shadowRoot ?? preview?.shadowRoot ?? preview;
  if (!shadow) return;
  const measureRows = () => {
    const fit = root.getAttribute("data-equation-fit");
    const rect = root.getBoundingClientRect();
    const scale = root.offsetHeight > 0 ? rect.height / root.offsetHeight : 0;
    if (!scale) return;
    const numbers = [...root.querySelectorAll<HTMLElement>("[data-latex-equation-row]")];
    const table = shadow.querySelector(".ML__mtable");
    const columns = table
      ? [...table.querySelectorAll<HTMLElement>(":scope > [class*='col-align-']")].map((part) =>
          [...part.querySelectorAll<HTMLElement>(mathArrayCellSelector)].filter(
            (cell) => cell.closest(".ML__mtable") === table,
          ),
        )
      : [];
    const cells = columns[0] ?? [];
    const em = parseFloat(getComputedStyle(root).fontSize) || 16;
    const gap = TAG_GAP_EM * em * scale;
    // Ink boxes of each row, read only when some row may reach its number. They are
    // placed where the line-below layout (centred, no gutters) puts them, whatever the
    // current layout, so the choice below cannot change its own input.
    const formula = math ?? preview;
    const inkFrame =
      fit === "below" && rowCount > 1 && formula ? formula.getBoundingClientRect() : undefined;
    const shift = inkFrame
      ? rect.left + Math.max(0, (rect.width - inkFrame.width) / 2) - inkFrame.left
      : 0;
    const rowInk = inkFrame
      ? Array.from({ length: rowCount }, (_, row) =>
          columns.flatMap((part) => {
            if (part.length !== rowCount) return [];
            const box = part[row]!.getBoundingClientRect();
            return [{ top: box.top, bottom: box.bottom, right: box.right + shift }];
          }),
        )
      : [];
    const below = new Set<number>();
    for (const [row, number] of numbers.entries()) {
      const ink = rowInk[row] ?? [];
      if (
        number.textContent &&
        ink.length > 0 &&
        Math.max(...ink.map((box) => box.right)) + gap > rect.right - number.offsetWidth * scale
      )
        below.add(row);
    }
    // amsmath gives a tag that cannot share its row a line of its own below that row.
    // Rows here cannot be pushed apart, so a number moves under its row only where the
    // next row's ink leaves room; otherwise every number stays beside and the formula
    // gives way to the number column instead (clipped there, panned while editing).
    let clip = false;
    for (const row of below) {
      const number = numbers[row]!;
      const top = Math.max(...rowInk[row]!.map((box) => box.bottom));
      const bottom = top + number.offsetHeight * scale;
      const left = rect.right - number.offsetWidth * scale - gap;
      if (
        (rowInk[row + 1] ?? []).some(
          (box) => box.top < bottom && box.bottom > top && box.right > left,
        )
      ) {
        clip = true;
        break;
      }
    }
    if (clip) below.clear();
    const positions: { number: HTMLElement; top: string; transform: string }[] = [];
    for (const [row, number] of numbers.entries()) {
      if (fit === "below" && rowCount === 1) {
        positions.push({ number, top: "", transform: "" });
        continue;
      }
      if (below.has(row)) {
        const top = `${(Math.max(...rowInk[row]!.map((box) => box.bottom)) - rect.top) / scale}px`;
        positions.push({ number, top, transform: "none" });
        continue;
      }
      const strut =
        rowCount === 1
          ? shadow.querySelector<HTMLElement>(".ML__latex > .ML__strut,.ML__content > .ML__strut")
          : cells.length === rowCount
            ? cells[row]?.parentElement?.querySelector<HTMLElement>(":scope > .ML__pstrut")
            : null;
      if (strut) {
        const top = `${(strut.getBoundingClientRect().bottom - rect.top) / scale}px`;
        positions.push({ number, top, transform: "translateY(-0.8em)" });
      } else {
        const top = `${((row + 0.5) * 100) / rowCount}%`;
        positions.push({ number, top, transform: "translateY(-50%)" });
      }
    }
    const lastBelow = below.has(rowCount - 1);
    return () => {
      const resized =
        root.hasAttribute("data-equation-clip") !== clip ||
        root.hasAttribute("data-equation-last-below") !== lastBelow;
      root.toggleAttribute("data-equation-clip", clip);
      root.toggleAttribute("data-equation-last-below", lastBelow);
      for (const { number, top, transform } of positions) {
        if (number.style.top !== top) number.style.top = top;
        if (number.style.transform !== transform) number.style.transform = transform;
      }
      return resized;
    };
  };
  const layout = { root, formula: math ?? preview, measureRows };
  const schedule = () => {
    pendingRows.add(layout);
    if (!rowFrame) rowFrame = requestAnimationFrame(flushRows);
  };
  const stopResize = observeResize(math ? [root, math] : root, schedule);
  const mutation = new MutationObserver(schedule);
  mutation.observe(shadow, { childList: true, characterData: true, subtree: true });
  schedule();
  return () => {
    stopResize();
    mutation.disconnect();
    pendingRows.delete(layout);
    if (!pendingRows.size && rowFrame) {
      cancelAnimationFrame(rowFrame);
      rowFrame = 0;
    }
  };
}
