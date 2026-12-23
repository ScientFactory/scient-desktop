import { observeResize } from "~/lib/observeResize";

interface Edge {
  horizontal: boolean;
  at: number;
  from: number;
  to: number;
}

type Segment = [number, number];

/** Both printed borders and page gaps cut intervals out of a guide. */
function subtract(parts: Segment[], start: number, end: number) {
  return parts.flatMap<Segment>(([from, to]) => {
    if (end <= from || start >= to) return [[from, to]];
    const remaining: Segment[] = [];
    if (start > from) remaining.push([from, start]);
    if (end < to) remaining.push([end, to]);
    return remaining;
  });
}

/** Fill only missing rendered borders, including partially ruled merged cells. */
export function installLatexTableEditingGuides(root: HTMLElement): () => void {
  const svg = root.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("scient-latex-table-guides");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("preserveAspectRatio", "none");
  const path = root.ownerDocument.createElementNS(svg.namespaceURI, "path");
  svg.append(path);
  root.append(svg);
  root.setAttribute("data-table-guides", "");
  let frame = 0;
  let observedTable: HTMLTableElement | null = null;
  let stopTableResize: (() => void) | undefined;
  const paint = () => {
    frame = 0;
    const table = root.querySelector<HTMLTableElement>(".scient-latex-rich-table-scroll > table");
    if (table !== observedTable) {
      stopTableResize?.();
      stopTableResize = table ? observeResize(table, schedule) : undefined;
      observedTable = table;
    }
    const bounds = root.getBoundingClientRect();
    if (!table || !bounds.width || !bounds.height) {
      path.removeAttribute("d");
      return;
    }
    const viewport = table.parentElement?.getBoundingClientRect() ?? bounds;
    const inset = [
      (viewport.top - bounds.top) / bounds.height,
      (bounds.right - viewport.right) / bounds.width,
      (bounds.bottom - viewport.bottom) / bounds.height,
      (viewport.left - bounds.left) / bounds.width,
    ].map((value) => `${Math.max(0, value) * 100}%`);
    svg.style.clipPath = `inset(${inset.join(" ")})`;
    const tolerance = Math.max(0.5, (bounds.width / (root.offsetWidth || 1)) * 0.5);
    const key = (edge: Edge, bucket = Math.round(edge.at / tolerance)) =>
      `${edge.horizontal ? "h" : "v"}:${bucket}`;
    const real = new Map<string, Edge[]>();
    const candidates: Edge[] = [];
    const add = (element: HTMLElement) => {
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const style = getComputedStyle(element);
      const sides = [
        ["top", true, rect.top, rect.left, rect.right],
        ["bottom", true, rect.bottom, rect.left, rect.right],
        ["left", false, rect.left, rect.top, rect.bottom],
        ["right", false, rect.right, rect.top, rect.bottom],
      ] as const;
      for (const [side, horizontal, at, from, to] of sides) {
        const borderStyle = style.getPropertyValue(`border-${side}-style`);
        const width = parseFloat(style.getPropertyValue(`border-${side}-width`));
        const edge = { horizontal, at, from, to };
        if (width > 0 && borderStyle !== "none" && borderStyle !== "hidden") {
          const bucket = key(edge);
          const borders = real.get(bucket) ?? [];
          borders.push(edge);
          real.set(bucket, borders);
        } else if (element !== table) candidates.push(edge);
      }
    };
    for (const cell of table.querySelectorAll<HTMLElement>("td,th")) {
      if (
        cell.closest("table") !== table ||
        cell.closest(
          ".scient-latex-longtable-rule,.scient-latex-table-page-gap,[data-paged-measurement]",
        )
      )
        continue;
      add(cell);
    }
    // A border on the table itself also supplies the corresponding outer edge.
    add(table);
    const missing = new Map<string, { edge: Edge; parts: Segment[] }>();
    for (const edge of candidates) {
      let parts: Segment[] = [[edge.from, edge.to]];
      const bucket = Math.round(edge.at / tolerance);
      const adjacent = [-1, 0, 1].flatMap((delta) => real.get(key(edge, bucket + delta)) ?? []);
      for (const border of adjacent) {
        if (Math.abs(border.at - edge.at) > tolerance) continue;
        parts = subtract(parts, border.from, border.to);
      }
      const group = missing.get(key(edge)) ?? { edge, parts: [] };
      group.parts.push(...parts);
      missing.set(key(edge), group);
    }
    const lines: string[] = [];
    const pageGaps = [...table.querySelectorAll(".scient-latex-table-page-gap")].map((row) =>
      row.getBoundingClientRect(),
    );
    for (const { edge, parts } of missing.values()) {
      // Shared missing edges paint once, so their opacity stays uniform.
      parts.sort((a, b) => a[0] - b[0]);
      const merged: Segment[] = [];
      for (const part of parts) {
        const previous = merged.at(-1);
        if (previous && part[0] <= previous[1] + tolerance)
          previous[1] = Math.max(previous[1], part[1]);
        else merged.push([...part]);
      }
      let printable = merged;
      for (const gap of pageGaps) {
        if (!edge.horizontal) printable = subtract(printable, gap.top, gap.bottom);
        else if (edge.at > gap.top && edge.at < gap.bottom) printable = [];
      }
      for (const [from, to] of printable) {
        if (to - from < tolerance) continue;
        const at = edge.at - (edge.horizontal ? bounds.top : bounds.left);
        const start = from - (edge.horizontal ? bounds.left : bounds.top);
        const end = to - (edge.horizontal ? bounds.left : bounds.top);
        lines.push(edge.horizontal ? `M${start} ${at}H${end}` : `M${at} ${start}V${end}`);
      }
    }
    const viewBox = `0 0 ${bounds.width} ${bounds.height}`;
    const segments = lines.join("");
    if (svg.getAttribute("viewBox") !== viewBox) svg.setAttribute("viewBox", viewBox);
    if (path.getAttribute("d") !== segments) path.setAttribute("d", segments);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };
  const observer = new MutationObserver((records) => {
    if (records.some((record) => !svg.contains(record.target))) schedule();
  });
  observer.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["style", "class", "colspan", "rowspan", "data-table-style"],
  });
  // Page zoom changes rendered geometry without changing the table's layout size.
  const stage = root.closest(".scient-latex-page-stage");
  if (stage) observer.observe(stage, { attributes: true, attributeFilter: ["style"] });
  const stopResize = observeResize(root, schedule);
  root.addEventListener("scroll", schedule, true);
  schedule();
  return () => {
    observer.disconnect();
    stopResize();
    stopTableResize?.();
    root.removeEventListener("scroll", schedule, true);
    cancelAnimationFrame(frame);
    root.removeAttribute("data-table-guides");
    svg.remove();
  };
}
