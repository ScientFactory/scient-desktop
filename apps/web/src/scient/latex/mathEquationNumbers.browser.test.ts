import { expect, it, vi } from "vite-plus/test";

import { positionEquationNumbers } from "./mathEquationNumbers";
import { revealTableCell } from "./useLatexTableSelection";
import "./scient-latex.css";

interface Scene extends Disposable {
  readonly element: HTMLElement;
  readonly stops: (() => void)[];
}

function scene(width: number, direction: "ltr" | "rtl" = "ltr"): Scene {
  const element = document.createElement("div");
  element.dir = direction;
  element.style.cssText = `width:${width}px;font-size:16px;line-height:1.4`;
  document.body.append(element);
  const stops: (() => void)[] = [];
  return {
    element,
    stops,
    [Symbol.dispose]: () => {
      for (const stop of stops.splice(0)) stop();
      element.remove();
    },
  };
}

/** Collects attribute writes under `element` over six frames. */
async function writesWhileIdle(element: HTMLElement) {
  const writes: MutationRecord[] = [];
  const watcher = new MutationObserver((records) => writes.push(...records));
  watcher.observe(element, { attributes: true, subtree: true });
  // oxlint-disable-next-line t3code/no-frame-waits-in-browser-tests -- sample six idle frames for recurring observer writes after placement has settled.
  for (let frame = 0; frame < 6; frame++) await new Promise(requestAnimationFrame);
  watcher.disconnect();
  return writes.concat(watcher.takeRecords());
}

/**
 * A reading display: rows of MathLive-like cells (the outer array's cell structure) in the
 * preview's shadow root, and one number per row. Widths are each row's ink in pixels.
 */
function display(scene: Scene, rows: readonly number[], labels: readonly string[]) {
  const root = document.createElement("div");
  root.className = "scient-latex-visual-display-math";
  root.toggleAttribute("data-equation-numbered", true);
  const field = document.createElement("span");
  field.className = "scient-latex-mathfield";
  const preview = document.createElement("span");
  preview.className = "scient-latex-math-preview";
  const shadow = preview.attachShadow({ mode: "open" });
  const cell = (width: number) =>
    `<span style="display:block;position:relative;height:24px"><span class="ML__pstrut" style="position:absolute;top:0;height:18px"></span><span style="display:inline-block;width:${width}px;height:24px;background:#000"></span></span>`;
  shadow.innerHTML =
    rows.length === 1
      ? `<span class="ML__latex" style="display:inline-block;width:${rows[0]}px;height:24px;background:#000"></span>`
      : `<span class="ML__mtable" style="display:inline-block;vertical-align:top"><span class="col-align-l" style="display:inline-block;vertical-align:top"><span class="ML__vlist-t" style="display:block"><span class="ML__vlist-r" style="display:block"><span class="ML__vlist" style="display:block">${rows.map(cell).join("")}</span></span></span></span></span>`;
  field.append(preview);
  const band = document.createElement("span");
  band.className = "scient-latex-equation-numbers";
  for (const [index, label] of labels.entries()) {
    const number = document.createElement("span");
    number.dataset.latexEquationRow = String(index);
    number.textContent = label;
    band.append(number);
  }
  root.append(field, band);
  scene.element.append(root);
  let resized = 0;
  root.addEventListener("scient-latex-content-resized", () => resized++);
  scene.stops.push(positionEquationNumbers(root, rows.length));
  return {
    root,
    preview,
    resized: () => resized,
    numbers: () => [...band.children].map((number) => number.getBoundingClientRect()),
    ink: () =>
      rows.length === 1
        ? [shadow.querySelector(".ML__latex")!.getBoundingClientRect()]
        : [...shadow.querySelectorAll(".ML__vlist > span > span:not(.ML__pstrut)")].map((ink) =>
            ink.getBoundingClientRect(),
          ),
    /** Ink as painted: a clipped formula ends at its field's content edge. */
    visibleRight: (box: DOMRect) => {
      if (getComputedStyle(field).overflowX !== "clip") return box.right;
      const frame = field.getBoundingClientRect();
      return Math.min(box.right, frame.right - parseFloat(getComputedStyle(field).paddingRight));
    },
  };
}

/** Boxes that share more than subpixel snapping. */
const overlaps = (a: DOMRect, b: { left: number; right: number; top: number; bottom: number }) =>
  a.left < b.right - 0.5 &&
  a.right > b.left + 0.5 &&
  a.top < b.bottom - 0.5 &&
  a.bottom > b.top + 0.5;

it("places single numbers as amsmath does without touching the formula", async () => {
  using page = scene(360);
  const fits = display(page, [200], ["(1)"]);
  const beside = display(page, [310], ["(2)"]);
  const below = display(page, [340], ["(3)"]);
  const tag = display(page, [120], ["(Euler identity)"]);
  const huge = display(page, [120], ["(an explanatory tag longer than the whole line it is on)"]);
  await vi.waitFor(() => expect(huge.root.getAttribute("data-equation-fit")).toBe("below"));
  expect(fits.root.getAttribute("data-equation-fit")).toBeNull();
  expect(beside.root.getAttribute("data-equation-fit")).toBe("beside");
  expect(below.root.getAttribute("data-equation-fit")).toBe("below");
  expect(tag.root.getAttribute("data-equation-fit")).toBe("center");
  expect(huge.root.getAttribute("data-equation-fit")).toBe("below");
  for (const item of [fits, beside, below, tag, huge]) {
    const [number] = item.numbers();
    const [ink] = item.ink();
    expect(overlaps(number!, ink!)).toBe(false);
    expect(number!.right).toBeLessThanOrEqual(item.root.getBoundingClientRect().right + 0.5);
    expect(number!.left).toBeGreaterThanOrEqual(item.root.getBoundingClientRect().left - 0.5);
  }
  // A number moved below lengthens the block; pagination is told so.
  expect(below.numbers()[0]!.top).toBeGreaterThanOrEqual(below.ink()[0]!.bottom - 0.5);
  expect(below.resized()).toBeGreaterThan(0);
  expect(fits.resized()).toBe(0);

  // Settled: no further writes while nothing changes.
  expect(await writesWhileIdle(page.element)).toEqual([]);

  // The pane widens: the number returns beside the formula.
  page.element.style.width = "800px";
  await vi.waitFor(() => expect(below.root.getAttribute("data-equation-fit")).toBeNull());
  expect(below.numbers()[0]!.left).toBeGreaterThan(below.ink()[0]!.right);
});

it("keeps numbers beside a right-to-left document's formulas on the same side", async () => {
  using page = scene(360, "rtl");
  const beside = display(page, [310], ["(1)"]);
  await vi.waitFor(() => expect(beside.root.getAttribute("data-equation-fit")).toBe("beside"));
  const [number] = beside.numbers();
  const [ink] = beside.ink();
  expect(number!.left).toBeGreaterThanOrEqual(ink!.right + 7);
  expect(ink!.left).toBeGreaterThanOrEqual(beside.root.getBoundingClientRect().left - 0.5);
});

it("moves a long row's number under it only where the next row leaves room", async () => {
  using page = scene(360);
  const single = display(page, [340, 120, 340], ["(1)", "(2)", "(3)"]);
  const unnumberedEnd = display(page, [120, 380], ["(1)", ""]);
  const adjacent = display(page, [340, 345, 100], ["(4)", "(5)", "(6)"]);
  await vi.waitFor(() => {
    expect(single.root.hasAttribute("data-equation-last-below")).toBe(true);
    expect(adjacent.root.hasAttribute("data-equation-clip")).toBe(true);
  });

  // The last number adds bottom padding. Let the positioner handle that size before
  // checking the final geometry and watching for writes across six idle frames.
  await new Promise<void>((resolve) => {
    const resized = new ResizeObserver(() => {
      resized.disconnect();
      // oxlint-disable-next-line t3code/no-frame-waits-in-browser-tests -- the earlier resize observer schedules row placement in this frame.
      requestAnimationFrame(() => resolve());
    });
    resized.observe(single.root, { box: "border-box" });
  });

  expect(unnumberedEnd.root.hasAttribute("data-equation-last-below")).toBe(false);
  expect(single.root.getAttribute("data-equation-fit")).toBe("below");
  expect(single.root.hasAttribute("data-equation-clip")).toBe(false);
  expect(single.root.hasAttribute("data-equation-last-below")).toBe(true);
  const ink = single.ink();
  for (const number of single.numbers())
    for (const row of ink) expect(overlaps(number, row)).toBe(false);
  // The short row keeps its number beside it.
  expect(single.numbers()[1]!.top).toBeLessThan(ink[1]!.bottom);
  expect(single.numbers()[0]!.top).toBeGreaterThanOrEqual(ink[0]!.bottom - 0.5);
  expect(single.numbers()[2]!.bottom).toBeLessThanOrEqual(
    single.root.getBoundingClientRect().bottom + 0.5,
  );

  // Two long rows in a row: a number under the first would sit on the second.
  expect(adjacent.root.hasAttribute("data-equation-clip")).toBe(true);
  const rows = adjacent.ink();
  for (const [index, number] of adjacent.numbers().entries()) {
    expect(number.top).toBeLessThan(rows[index]!.bottom);
    for (const row of rows)
      expect(
        overlaps(number, { ...row.toJSON(), right: adjacent.visibleRight(row) } as DOMRect),
      ).toBe(false);
  }
  expect(await writesWhileIdle(page.element)).toEqual([]);
  // Turning numbering off reuses the wrapper for the unnumbered display.
  for (const stop of page.stops.splice(0)) stop();
  for (const { root } of [single, adjacent]) {
    expect(root.hasAttribute("data-equation-clip")).toBe(false);
    expect(root.hasAttribute("data-equation-last-below")).toBe(false);
    expect(root.hasAttribute("data-equation-fit")).toBe(false);
  }
});

it("scrolls a focused table cell into its box sideways only", () => {
  for (const direction of ["ltr", "rtl"] as const) {
    using page = scene(240, direction);
    page.element.innerHTML = `<div class="scient-latex-rich-table-scroll" style="max-width:240px"><table><tr>${Array.from(
      { length: 8 },
      (_, index) => `<td style="min-width:80px" tabindex="0">${index}</td>`,
    ).join("")}</tr></table></div>`;
    const box = page.element.querySelector<HTMLElement>(".scient-latex-rich-table-scroll")!;
    const cells = [...page.element.querySelectorAll("td")];
    const inside = () => {
      const frame = box.getBoundingClientRect();
      return cells.map((cell) => {
        const ink = cell.getBoundingClientRect();
        return ink.left >= frame.left - 0.5 && ink.right <= frame.right + 0.5;
      });
    };
    expect(getComputedStyle(box).overflowY).toBe("hidden");
    const last = cells.at(-1)!;
    expect(inside().at(-1)).toBe(false);
    revealTableCell(last);
    expect(inside().at(-1)).toBe(true);
    revealTableCell(cells[0]!);
    expect(inside()[0]).toBe(true);
    expect(box.scrollTop).toBe(0);
  }
});
