import type { InkEmbeddedBlock } from "@scientfactory/scientex/display";
import { renderEquationNumber, type DrawNode } from "./nodes";

import { renderSlide } from "./slides";

function renderSlideBlock(
  target: HTMLElement,
  draw: DrawNode,
  sb: NonNullable<InkEmbeddedBlock["slideBlock"]>,
) {
  const palette =
    sb.variant === "alertblock"
      ? { head: "#b91c1c", bg: "#fef2f2", border: "#fecaca" }
      : sb.variant === "exampleblock"
        ? { head: "#15803d", bg: "#f0fdf4", border: "#bbf7d0" }
        : { head: "#1d4ed8", bg: "#eff6ff", border: "#bfdbfe" };
  const wrap = document.createElement("div");
  wrap.dataset.inkSlideBlock = sb.variant;
  wrap.style.cssText = `border:1px solid ${palette.border};border-radius:6px;background:${palette.bg};overflow:hidden;margin-block:6px;text-align:start;color:#111827`;
  if (sb.title) {
    const hdr = document.createElement("div");
    hdr.style.cssText = `background:${palette.head};color:#ffffff;padding:5px 12px;font-weight:600;font-size:0.95em`;
    hdr.append(draw(sb.title));
    wrap.append(hdr);
  }
  const content = document.createElement("div");
  content.style.cssText = "padding:8px 12px";
  for (const item of sb.items) content.append(draw(item));
  wrap.append(content);
  target.append(wrap);
}

function renderColorBox(
  target: HTMLElement,
  draw: DrawNode,
  cb: NonNullable<InkEmbeddedBlock["colorBox"]>,
) {
  const wrap = document.createElement("div");
  wrap.dataset.inkColorBox = "1";
  const borderCol = cb.borderColor || cb.frameColor;
  const borderRule = cb.frameHidden
    ? "border:none;"
    : cb.borderSide === "west"
      ? `border:none;border-inline-start:${cb.borderWidth} ${cb.borderStyle} ${borderCol};`
      : `border:${cb.borderWidth} ${cb.borderStyle} ${borderCol};`;
  wrap.style.cssText =
    `${borderRule}border-radius:${cb.radius};background:${cb.background};overflow:hidden;margin-block:8px;text-align:${cb.alignment ?? "left"};` +
    (cb.shadow ? "box-shadow:0 3px 8px rgba(15,23,42,0.16);" : "");
  if (cb.title) {
    const hdr = document.createElement("div");
    hdr.style.cssText =
      `background:${cb.frameColor};color:${cb.titleColor};padding:6px 12px;` +
      `font-weight:${cb.boldTitle ? "bold" : "600"}`;
    hdr.append(draw(cb.title));
    wrap.append(hdr);
  }
  const upper = document.createElement("div");
  upper.style.padding = cb.padding;
  for (const item of cb.upper) upper.append(draw(item));
  wrap.append(upper);
  if (cb.lower) {
    const lower = document.createElement("div");
    lower.style.cssText = `padding:${cb.padding};border-top:1px dashed ${cb.frameColor};background:${cb.lowerBackground ?? cb.background}`;
    for (const item of cb.lower) lower.append(draw(item));
    wrap.append(lower);
  }
  target.append(wrap);
}

function renderAlgorithm(
  target: HTMLElement,
  draw: DrawNode,
  alg: NonNullable<InkEmbeddedBlock["algorithm"]>,
) {
  const wrap = document.createElement("div");
  wrap.dataset.inkAlgorithm = "1";
  wrap.style.cssText = alg.floating
    ? "border-block:1px solid currentColor;margin-block:.28em;padding-block:.16em;text-align:start"
    : "margin-block:.4em;text-align:start";
  if (alg.heading || alg.caption) {
    const hdr = document.createElement("div");
    hdr.style.cssText =
      "border-bottom:1px solid currentColor;padding-block-end:.15em;margin-block-end:.15em";
    if (alg.heading) {
      const strong = document.createElement("strong");
      strong.textContent = alg.heading + (alg.caption ? " " : "");
      hdr.append(strong);
    }
    if (alg.caption) hdr.append(draw(alg.caption));
    wrap.append(hdr);
  }
  const steps = document.createElement("div");
  if (alg.fontSize) {
    steps.style.fontSize = `var(--scient-latex-size-${alg.fontSize},${alg.fontScale ?? 1}em)`;
    steps.style.lineHeight = `var(--scient-latex-baseline-${alg.fontSize},1.2)`;
  }
  wrap.append(steps);
  // The list reserves its number column even on unnumbered rows (Statex,
  // Input, and rows skipped by a numbering interval).
  const numbered = alg.lines.some((line) => line.number !== undefined);
  for (const line of alg.lines) {
    const row = document.createElement("div");
    row.style.cssText = "display:flex;align-items:baseline";
    if (numbered) {
      const num = document.createElement("span");
      num.style.cssText =
        "flex:0 0 1.5em;text-align:end;font-size:.8em;line-height:1;margin-inline-end:.6em;user-select:none";
      num.textContent = line.number ?? "";
      row.append(num);
    }
    const main = document.createElement("div");
    main.style.cssText = `flex:1;min-width:0;padding-inline-start:${line.indent * 1.5}em`;
    if (line.prefix) {
      const pre = document.createElement("strong");
      pre.textContent = line.prefix + " ";
      main.append(pre);
    }
    main.append(draw(line.body));
    if (line.suffix) {
      const suf = document.createElement("strong");
      suf.textContent = " " + line.suffix;
      main.append(suf);
    }
    row.append(main);
    if (line.comment) {
      const com = document.createElement("span");
      com.style.cssText = "margin-inline-start:auto;padding-inline-start:1em";
      com.append(line.blockComment ? "/* " : "\u25b9 ", draw(line.comment));
      if (line.blockComment) com.append(" */");
      row.append(com);
    }
    steps.append(row);
  }
  target.append(wrap);
}

function renderDescription(
  target: HTMLElement,
  draw: DrawNode,
  d: NonNullable<InkEmbeddedBlock["description"]>,
) {
  const dl = document.createElement("dl");
  dl.dataset.inkDescription = "1";
  dl.style.cssText = "margin:6px 0;padding:0;text-align:left";
  for (const item of d.items) {
    if (d.style === "nextline") {
      const dt = document.createElement("dt");
      dt.style.cssText = "font-weight:bold;margin-top:6px";
      dt.append(draw(item.term));
      const dd = document.createElement("dd");
      dd.style.cssText = `margin:2px 0 4px 0;margin-inline-start:${d.leftMargin ?? "1.8em"}`;
      dd.append(draw(item.body));
      dl.append(dt, dd);
    } else {
      const row = document.createElement("div");
      const indent = d.leftMargin ?? "1.5em";
      row.style.cssText = `margin:4px 0;padding-inline-start:${indent};text-indent:-${indent}`;
      const dt = document.createElement("dt");
      dt.style.cssText = "display:inline;font-weight:bold;margin-inline-end:0.55em";
      dt.append(draw(item.term));
      const dd = document.createElement("dd");
      dd.style.cssText = "display:inline;margin:0";
      dd.append(draw(item.body));
      row.append(dt, dd);
      dl.append(row);
    }
  }
  target.append(dl);
}

function renderExamList(
  target: HTMLElement,
  draw: DrawNode,
  ex: NonNullable<InkEmbeddedBlock["examList"]>,
) {
  const container = document.createElement(ex.inline ? "div" : "ol");
  container.dataset.inkExamList = "1";
  container.style.cssText = ex.inline
    ? "display:flex;flex-wrap:wrap;gap:6px 18px;margin:4px 0;padding:0;text-align:left"
    : "list-style:none;margin:6px 0;padding-inline-start:1.2em;text-align:left";
  for (const item of ex.items) {
    const li = document.createElement(ex.inline ? "span" : "li");
    li.style.cssText = ex.inline
      ? "display:inline-flex;align-items:baseline;gap:5px"
      : "display:flex;align-items:baseline;gap:8px;margin:5px 0";
    if (ex.answers && item.correct) {
      li.style.background = "#dcfce7";
      li.style.borderRadius = "4px";
      li.style.padding = "2px 6px";
      li.style.fontWeight = "600";
    }
    if (item.marker) {
      const m = document.createElement("span");
      m.style.cssText = "font-weight:600;min-width:1.4em;flex-shrink:0;user-select:none";
      m.textContent = item.marker;
      li.append(m);
    }
    const body = document.createElement("div");
    body.style.cssText = "flex:1;min-width:0";
    if (item.title || item.points) {
      const meta = document.createElement("div");
      meta.style.cssText = "display:flex;align-items:baseline;gap:8px;margin-bottom:2px";
      if (item.title) {
        const strong = document.createElement("strong");
        strong.append(draw(item.title));
        meta.append(strong);
      }
      if (item.points) {
        const pts = document.createElement("span");
        pts.style.cssText =
          "font-family:system-ui,-apple-system,sans-serif;font-size:0.8em;color:#475569;user-select:none";
        pts.textContent = item.points;
        meta.append(pts);
      }
      body.append(meta);
    }
    for (const child of item.content) body.append(draw(child));
    li.append(body);
    container.append(li);
  }
  target.append(container);
}

function renderFramedBox(
  target: HTMLElement,
  draw: DrawNode,
  fb: NonNullable<InkEmbeddedBlock["framedBox"]>,
) {
  const wrap = document.createElement("div");
  wrap.style.cssText =
    `border:1px solid ${fb.borderColor ?? "#94a3b8"};border-radius:4px;padding:8px 12px;margin-block:6px;` +
    (fb.background ? `background:${fb.background};` : "");
  for (const item of fb.items) wrap.append(draw(item));
  if (fb.caption) {
    const cap = document.createElement("div");
    cap.style.cssText = "font-size:0.9em;text-align:center;margin-top:6px";
    cap.append(draw(fb.caption));
    wrap.append(cap);
  }
  target.append(wrap);
}

function renderColumns(
  target: HTMLElement,
  draw: DrawNode,
  columns: NonNullable<InkEmbeddedBlock["columns"]>,
  isRoot: boolean,
) {
  const grid = isRoot ? target : document.createElement("div");
  grid.dataset.inkColumns = "";
  grid.style.display = "grid";
  if (columns.widths?.some(Boolean)) {
    grid.style.gridTemplateColumns = columns.widths
      .map((w) => {
        if (!w) return "minmax(0, 1fr)";
        const pct = /^(\d+(?:\.\d+)?)%$/u.exec(w.trim());
        return pct ? `minmax(0, ${pct[1]}fr)` : "minmax(0, 1fr)";
      })
      .join(" ");
  } else {
    grid.style.gridTemplateColumns = `repeat(${columns.count}, minmax(0, 1fr))`;
  }
  grid.style.gap = "var(--scient-latex-column-gap,.9em)";
  grid.style.textAlign = "start";
  grid.style.paddingBlock = "1.15em .75em";
  for (const part of columns.parts) {
    const col = document.createElement("div");
    col.style.minWidth = "0";
    col.append(draw(part));
    grid.append(col);
  }
  if (!isRoot) target.append(grid);
}

function renderFigureLayout(
  target: HTMLElement,
  draw: DrawNode,
  figureLayout: NonNullable<InkEmbeddedBlock["figureLayout"]>,
) {
  const fig = document.createElement("figure");
  fig.style.cssText =
    "margin:.8em 0 1.65em;display:flex;flex-direction:column;gap:.84em;align-items:center";
  const row = document.createElement("div");
  row.style.cssText =
    "display:flex;flex-wrap:wrap;gap:12px;width:100%;justify-content:center;align-items:flex-end";
  for (const panel of figureLayout.panels) {
    const item = document.createElement("div");
    item.style.cssText =
      "display:flex;flex-direction:column;align-items:center;gap:4px;min-width:120px;flex:1 1 0";
    if (panel.width) item.style.flexBasis = panel.width;
    const slot = document.createElement("div");
    slot.dataset.inkArtwork = panel.id;
    slot.style.cssText =
      "width:100%;min-height:110px;display:flex;align-items:center;justify-content:center;overflow:hidden;border:1px solid #e2e8f0;border-radius:4px;background:#fafbfc";
    if (panel.framedRules) {
      const { width, height, ink } = panel.framedRules;
      delete slot.dataset.inkArtwork;
      slot.style.cssText =
        "margin:auto;box-sizing:content-box;max-width:calc(100% - 8pt);padding:3pt;border:.4pt solid currentColor";
      slot.style.width = width + "in";
      slot.style.height = height + "in";
      const rule = document.createElement("div");
      rule.style.cssText = "height:100%;max-width:100%;background:currentColor";
      rule.style.width = ink + "in";
      slot.append(rule);
    }
    item.append(slot);
    if (panel.caption || panel.label) {
      const cap = document.createElement("div");
      cap.style.cssText = "font-size:0.88em;text-align:center";
      if (panel.label) cap.append(panel.label + " ");
      if (panel.caption) cap.append(draw(panel.caption));
      item.append(cap);
    }
    row.append(item);
  }
  fig.append(row);
  if (figureLayout.caption) {
    const cap = document.createElement("figcaption");
    cap.style.cssText = "font-size:1em;text-align:center";
    cap.append(figureLayout.prefix ?? "", draw(figureLayout.caption));
    fig.append(cap);
  }
  target.append(fig);
}

function renderListing(
  size: number,
  target: HTMLElement,
  draw: DrawNode,
  listing: NonNullable<InkEmbeddedBlock["listing"]>,
  tree: Extract<NonNullable<InkEmbeddedBlock["tree"]>, { kind: "row" }>,
) {
  target.dir = "ltr";
  target.style.textAlign = "left";
  target.style.fontFamily = "var(--scient-latex-mono-font,monospace)";
  target.style.lineHeight = "1.24";
  if (listing.theme) {
    target.style.letterSpacing = ".11em";
    target.style.color = listing.theme.basic.color;
    if (listing.theme.basic.bold) target.style.fontWeight = "bold";
    if (listing.theme.basic.italic) target.style.fontStyle = "italic";
  }
  target.style.padding = ".35em .4em";
  if (listing.first !== undefined) {
    target.style.marginInlineStart = "1.5em";
    target.style.width = "calc(" + (target.style.width || "100%") + " - 1.5em)";
  }
  if (listing.background) target.style.backgroundColor = listing.background;
  target.style.fontSize = size * (listing.scale ?? 0.9) + "px";
  target.style.tabSize = String(listing.tabSize);
  if (listing.framed) target.style.border = "1px solid " + (listing.border ?? "currentColor");
  for (const [j, line] of tree.items.entries()) {
    const row = document.createElement("div");
    if (listing.first !== undefined) {
      const marker = document.createElement("span");
      marker.style.cssText =
        "display:inline-block;font-size:.75em;width:1.5em;margin-inline-start:-2.7em;margin-inline-end:1.2em;text-align:right;opacity:.7;user-select:none";
      if (listing.theme) marker.style.color = listing.theme.number.color;
      if (j % listing.step === 0) marker.textContent = String(j + listing.first);
      row.append(marker);
    }
    row.append(draw(line));
    target.append(row);
  }
}

let captionId = 0;

function renderTable(
  target: HTMLElement,
  draw: DrawNode,
  spec: NonNullable<InkEmbeddedBlock["table"]>,
  tree: Extract<NonNullable<InkEmbeddedBlock["tree"]>, { kind: "grid" }>,
  protectedContent: string,
) {
  const table = document.createElement("table");
  table.style.cssText =
    "border-collapse:collapse;margin:auto;max-width:100%;color:inherit;font:inherit";
  const style = spec.presentation;
  if (style) {
    if (style.width) table.style.width = style.width;
    if (style.fontScale !== 1) table.style.fontSize = style.fontScale + "em";
    if (style.arrayStretch !== 1) table.style.lineHeight = String(1.2 * style.arrayStretch);
    table.style.setProperty("--scient-latex-tabcolsep", style.tabColSep);
  }
  const caption = spec.caption ? document.createElement("div") : null;
  if (caption && spec.caption) {
    caption.style.cssText = "text-align:center;margin-block:.7em 1em;line-height:1.22";
    caption.dataset.inkTableCaption = "";
    caption.id = "ink-table-caption-" + ++captionId;
    table.setAttribute("aria-labelledby", caption.id);
    caption.append(spec.prefix ?? "", draw(spec.caption));
    if (!style?.captionAfter) target.append(caption);
  }
  function annotation(row: number) {
    for (const note of spec.annotations?.get(row) ?? []) {
      const line = document.createElement("div");
      line.dataset.inkTableNote = "";
      line.dir = "auto";
      line.style.cssText =
        "text-align:start;margin-block:.45em;font-size:.9em;line-height:1.3;overflow-wrap:anywhere";
      line.append(draw(note));
      target.append(line);
    }
  }
  annotation(0);
  const body = table.createTBody();
  const rules = spec.rules;
  table.dataset.inkTable = "";
  const columns = Math.max(
    ...spec.cells.map((line) =>
      line.reduce((max, cell) => Math.max(max, cell.column + cell.colSpan), 0),
    ),
  );
  const ruleCss = (kind: "none" | "thin" | "thick" | undefined) =>
    kind === "thick"
      ? ".08em solid currentColor"
      : kind === "thin"
        ? ".05em solid currentColor"
        : "";
  for (const [r, row] of tree.rows.entries()) {
    const between = r > 0 && spec.annotations?.get(r);
    if (between) {
      const label = body.insertRow().insertCell();
      label.colSpan = columns;
      label.dir = "auto";
      for (const part of between) label.append(draw(part));
    }
    const tr = body.insertRow();
    if (spec.annotations) tr.dataset.inkGridRow = String(r);
    const topRule = rules ? ruleCss(rules[r]) : "";

    for (const [j, part] of row.entries()) {
      const info = spec.cells[r]![j]!;
      const cell = document.createElement(!r && spec.header ? "th" : "td");
      cell.dir = "auto";
      if (cell.tagName === "TH") cell.scope = "col";
      cell.colSpan = info.colSpan;
      cell.rowSpan = info.rowSpan;
      cell.setAttribute("aria-colindex", String(info.column + 1));
      const bottomRule = ruleCss(rules?.[r + info.rowSpan]);
      cell.style.cssText =
        "font-weight:inherit;vertical-align:baseline;border:0;padding:0 var(--scient-latex-tabcolsep,calc(6 * 96px / 72.27));text-align:" +
        info.alignment;
      if (style) {
        if (style.trimLeft && info.column === 0) cell.style.paddingLeft = "0";
        if (style.trimRight && info.column + info.colSpan === columns)
          cell.style.paddingRight = "0";
        const width = style.columnWidths[info.column];
        if (width && info.colSpan === 1) cell.style.width = width + "in";
        // Natural-width columns keep each entry on one line. Paragraph
        // and flexible columns still wrap to their available width.
        if (style.naturalColumns?.[info.column] && info.colSpan === 1)
          cell.style.whiteSpace = "pre";
        cell.style.paddingTop = style.extraRowHeight;
      }
      if (info.rowSpan > 1) cell.style.verticalAlign = "middle";
      const above = spec.spacing?.[r];
      const below = spec.spacing?.[r + info.rowSpan];
      if (topRule || above?.partial?.length) cell.style.paddingTop = ".65ex";
      if (above?.gap) cell.style.paddingTop = ".5em";
      if (bottomRule || below?.partial?.length) cell.style.paddingBottom = ".4ex";
      // Partial booktabs rules are inset at their specified ends. Draw
      // each segment in place without changing column sizes or hit targets.
      const lastColumn = info.column + info.colSpan - 1;
      const partial = below?.partial?.find((p) => p.first <= info.column && p.last >= lastColumn);
      const under = above?.partial?.some((p) => p.first <= info.column && p.last >= lastColumn);
      if (partial) {
        const line = document.createElement("span");
        cell.style.position = "relative";
        line.style.cssText =
          "position:absolute;bottom:0;height:.03em;min-height:.5px;background:currentColor;pointer-events:none";
        line.style.left = partial.left && info.column === partial.first ? ".5em" : "0";
        line.style.right = partial.right && lastColumn === partial.last ? ".5em" : "0";
        cell.append(line);
      }
      const guides: string[] = [];
      for (const side of ["top", "right", "bottom", "left"] as const) {
        if ((side === "bottom" && partial) || (side === "top" && under)) continue;
        const rule = side === "top" ? topRule : side === "bottom" ? bottomRule : "";
        if (rule || (info.edges?.[side] ?? !spec.borderless)) {
          cell.style.setProperty("border-" + side, rule || ".5px solid currentColor");
        } else if (
          side === "left" ||
          side === "top" ||
          (side === "right" && info.column + info.colSpan === columns) ||
          (side === "bottom" && r + info.rowSpan === tree.rows.length)
        ) {
          guides.push(side);
        }
      }
      if (guides.length) cell.dataset.inkGuides = guides.join(" ");
      if (info.omitted) {
        cell.dataset.inkOmitted = "";
      } else if (info.locked) {
        const button = document.createElement("button");
        button.type = "button";
        const label = info.verticalLabel;
        if (label) {
          cell.style.verticalAlign = "bottom";
          cell.style.textAlign = "center";
          button.style.cssText =
            "writing-mode:vertical-rl;white-space:nowrap;font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer";
          if (label.upward) button.style.transform = "rotate(180deg)";
          button.title = protectedContent;
          if (label.dotColor) {
            const dot = document.createElement("span");
            dot.style.color = label.dotColor;
            dot.textContent = "● ";
            button.append(dot);
          }
          button.append(label.text);
        } else button.textContent = protectedContent;
        cell.append(button);
      } else cell.append(draw(part));
      tr.append(cell);
    }
  }
  // Keep a table's intrinsic minimum width inside its own viewport. The
  // editor already follows the active field in scrollable math displays.
  const viewport = document.createElement("div");
  viewport.dataset.inkScrollable = "";
  viewport.style.cssText = "max-width:100%;overflow-x:auto;scrollbar-width:none";
  viewport.append(table);
  target.append(viewport);
  if (caption && style?.captionAfter) target.append(caption);
  annotation(tree.rows.length);
}

function renderList(
  target: HTMLElement,
  draw: DrawNode,
  kind: NonNullable<InkEmbeddedBlock["list"]>,
  markers: InkEmbeddedBlock["listMarkers"],
  tree: Extract<NonNullable<InkEmbeddedBlock["tree"]>, { kind: "row" }>,
) {
  const list = document.createElement(kind === "ordered" ? "ol" : "ul");
  const prefix = "--scient-latex-" + (kind === "ordered" ? "enumerate" : "itemize");
  list.style.cssText =
    "margin:var(" +
    prefix +
    "-topsep, .8em) 0;padding-inline-start:var(" +
    prefix +
    "-leftmargin,2.5em);list-style-type:" +
    (kind === "ordered" ? "decimal" : '"∙ "');
  if (markers) list.style.listStyleType = "none";
  for (const [index, item] of tree.items.entries()) {
    const li = document.createElement("li");
    if (markers) {
      const marker = document.createElement("span");
      marker.style.marginInlineEnd = "0.5em";
      if (markers.style === "bold") marker.style.fontWeight = "bold";
      if (markers.style === "italic") marker.style.fontStyle = "italic";
      if (markers.style === "small-caps") marker.style.fontVariant = "small-caps";
      marker.textContent = markers.labels[index] ?? "";
      li.append(marker);
    }
    li.style.marginBlock = index
      ? "calc(var(" + prefix + "-itemsep,.82em) + var(--ink-item-break,0px)) 0"
      : "0";
    li.append(draw(item));
    list.append(li);
  }
  target.append(list);
}

export function renderBody(
  size: number,
  target: HTMLElement,
  blk: InkEmbeddedBlock,
  draw: DrawNode,
  width: number,
  protectedContent: string,
  isRoot: boolean,
) {
  if (blk.slide) {
    renderSlide(target, draw, blk.slide, width);
    return;
  }
  if (blk.slideBlock) {
    renderSlideBlock(target, draw, blk.slideBlock);
    return;
  }
  if (blk.colorBox) {
    renderColorBox(target, draw, blk.colorBox);
    return;
  }
  if (blk.algorithm) {
    renderAlgorithm(target, draw, blk.algorithm);
    return;
  }
  if (blk.description) {
    renderDescription(target, draw, blk.description);
    return;
  }
  if (blk.examList) {
    renderExamList(target, draw, blk.examList);
    return;
  }
  if (blk.framedBox) {
    renderFramedBox(target, draw, blk.framedBox);
    return;
  }
  if (blk.columns) {
    renderColumns(target, draw, blk.columns, isRoot);
    return;
  }
  if (blk.figureLayout) {
    renderFigureLayout(target, draw, blk.figureLayout);
    return;
  }
  if (blk.equationNumber && blk.tree) {
    renderEquationNumber(target, draw, blk.equationNumber, blk.equationRows, blk.tree);
    return;
  }
  if (blk.listing && blk.tree?.kind === "row") {
    renderListing(size, target, draw, blk.listing, blk.tree);
    return;
  }
  if (blk.tree?.kind === "grid" && blk.table) {
    renderTable(target, draw, blk.table, blk.tree, protectedContent);
    return;
  }
  if (blk.list && blk.tree?.kind === "row") {
    if (isRoot) target.dataset.inkList = "";
    renderList(target, draw, blk.list, blk.listMarkers, blk.tree);
    return;
  }
  if (blk.tree) target.append(draw(blk.tree));
}
