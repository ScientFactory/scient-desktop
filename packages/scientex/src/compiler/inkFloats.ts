import {
  latexTableColumnTypes,
  latexTableRowPrefix,
  latexTableSourceShape,
  latexTableSplit,
} from "../latexTableAuthoring";
import { latexVisualTablePresentation, tableRowRules } from "./tables";
import { tableAnnotation, tableFrame } from "./inkTableFrame";
import { longTableSections, longTableVisibleBody } from "../latexLongTable";
import { latexSourceArgument, maskLatexSource } from "../latexSourceSyntax";
import { type InkBlock, type InkCell, type InkFigurePanel, type InkNode } from "../display";
import { BlockState, cell, withTypedSpaces } from "./inkFields";

export function readRawTikzFigure(state: BlockState): InkNode | null {
  const trimmed = state.source.trim();
  if (
    !trimmed.startsWith("\\begin{figure}") ||
    !trimmed.endsWith("\\end{figure}") ||
    !trimmed.includes("\\begin{tikzpicture}")
  )
    return null;
  const panels: InkFigurePanel[] = [];
  const treeItems: InkNode[] = [];
  state.panelArtworks = new Map();
  const subRanges: { from: number; to: number }[] = [];
  const subRe =
    /\\begin\{subfigure\}(?:\[[^\]]*\])?(?:\{([^{}]+)\})?([\s\S]*?)\\end\{subfigure\}/gu;
  let sm: RegExpExecArray | null;
  while ((sm = subRe.exec(state.source)) !== null) {
    const subFrom = sm.index;
    const subTo = sm.index + sm[0].length;
    subRanges.push({ from: subFrom, to: subTo });
    const tikzMatch = /\\begin\{tikzpicture\}[\s\S]*?\\end\{tikzpicture\}/u.exec(sm[0]);
    if (!tikzMatch) continue;
    const panelId = `p${panels.length}`;
    state.panelArtworks.set(panelId, { kind: "tikz", code: tikzMatch[0] });
    let panelCaption: InkNode | undefined;
    const capIdx = sm[0].indexOf("\\caption");
    if (capIdx >= 0) {
      const capArg = latexSourceArgument(state.source, subFrom + capIdx + "\\caption".length);
      if (capArg && capArg.end <= subTo) {
        panelCaption = cell(
          state,
          state.source.slice(capArg.from, capArg.to),
          capArg.from,
          true,
          false,
          true,
        );
        treeItems.push(panelCaption);
      }
    }
    const widthRaw = sm[1]?.trim();
    const width =
      widthRaw && /^(\d*(?:\.\d+)?)\\(?:textwidth|linewidth|columnwidth)$/u.test(widthRaw)
        ? Math.round(Number(/^(\d*(?:\.\d+)?)/u.exec(widthRaw)![1] || "1") * 100) + "%"
        : undefined;
    panels.push({
      id: panelId,
      ...(width ? { width } : {}),
      ...(panelCaption ? { caption: panelCaption } : {}),
      label: "(" + String.fromCharCode(97 + panels.length) + ")",
    });
  }
  if (!panels.length) {
    const tikzRe = /\\begin\{tikzpicture\}[\s\S]*?\\end\{tikzpicture\}/gu;
    let tm: RegExpExecArray | null;
    while ((tm = tikzRe.exec(state.source)) !== null) {
      const panelId = `p${panels.length}`;
      state.panelArtworks.set(panelId, { kind: "tikz", code: tm[0] });
      panels.push({ id: panelId });
    }
  }
  if (!panels.length) return null;
  // Locate outer figure \caption{...} outside any subfigure block.
  let outerCaption: InkNode | undefined;
  const capRe = /\\caption\b/gu;
  let cm: RegExpExecArray | null;
  while ((cm = capRe.exec(state.source)) !== null) {
    if (subRanges.some((r) => cm!.index >= r.from && cm!.index < r.to)) continue;
    let after = cm.index + cm[0].length;
    if (state.source[after] === "[") {
      const opt = latexSourceArgument(state.source, after, "[", "]");
      if (opt) after = opt.end;
    }
    const capArg = latexSourceArgument(state.source, after);
    if (capArg) {
      outerCaption = cell(
        state,
        state.source.slice(capArg.from, capArg.to),
        capArg.from,
        true,
        false,
        true,
      );
      treeItems.push(outerCaption);
      break;
    }
  }
  state.figureLayout = {
    panels,
    ...(outerCaption ? { caption: outerCaption } : {}),
  };
  state.rich = true;
  return { kind: "row", items: treeItems };
}

// A read-only cell may have no editable field. Keep the exact outer
// range for structural copy separately from the narrower write owners.
interface RawGrid {
  from: number;
  to: number;
  long: boolean;
}
const rawCellsByView = new WeakMap<InkCell, { from: number; to: number; grid: RawGrid }>();
export function rawCellRange(cell: InkCell) {
  return rawCellsByView.get(cell);
}

export function tablePresentation(
  state: BlockState,
  style: ReturnType<typeof latexVisualTablePresentation>,
) {
  return {
    width: style.width,
    columnWidths: style.columnWidths,
    naturalColumns: style.columnKinds.map((kind) => kind === "natural"),
    tabColSep: style.tabColSep,
    arrayStretch: style.arrayStretch,
    extraRowHeight: style.extraRowHeight,
    trimLeft: style.trimLeft,
    trimRight: style.trimRight,
    captionAfter: style.captionAfter,
    fontScale: style.points
      ? style.points / state.context.fontSizePt
      : (state.context.fontScales[style.size] ?? 1),
  };
}

// Recognize literal quarter-turn labels, optionally preceded by a raised
// circular color key. Leave arbitrary graphics and commands opaque.
export function verticalCellLabel(
  state: BlockState,
  source: unknown,
): Pick<InkCell, "verticalLabel"> {
  if (typeof source !== "string") return {};
  const trimmed = source.trim();
  const turn = /^\\rotatebox\s*\{\s*(-?90|270)\s*\}/u.exec(trimmed);
  if (!turn) return {};
  const body = latexSourceArgument(trimmed, turn[0].length);
  if (!body || body.end !== trimmed.length) return {};
  let text = body.value.trim();
  const dot =
    /^\\raisebox\s*\{[^{}]+\}\s*\{\s*\\tikz\s*\\fill\s*\[([\w-]+)\]\s*\(0,\s*0\)\s*circle\s*\([^()]+\)\s*;\s*\}/u.exec(
      text,
    );
  if (dot) text = text.slice(dot[0].length).trim();
  if (!text || /[\\{}$%&#^_~]/u.test(text)) return {};
  return {
    verticalLabel: {
      text,
      upward: turn[1] === "90",
      ...(dot ? { dotColor: state.context.colors[dot[1]!] ?? "currentColor" } : {}),
    },
  };
}

export function readRawTabular(state: BlockState, src = state.source, base = 0) {
  const restore = state.mark();
  const result = readGrid(state, src, base);
  if (!result) restore();
  return result;
}

function readGrid(
  state: BlockState,
  src = state.source,
  base = 0,
): { tree: InkNode; table: NonNullable<InkBlock["table"]> } | null {
  const masked = maskLatexSource(src, { literals: true });
  const envMatch = /\\begin\{(tabularx|tabular|longtable)\}/u.exec(masked);
  if (!envMatch) return null;
  const env = envMatch[1]!;
  const closeTag = `\\end{${env}}`;
  const closeAt = masked.lastIndexOf(closeTag);
  if (closeAt < envMatch.index) return null;
  let cursor = envMatch.index + envMatch[0].length;
  let width: string | null = null;
  while (cursor < closeAt && /\s/u.test(src[cursor]!)) cursor++;
  if (env === "tabularx") {
    const wArg = latexSourceArgument(src, cursor);
    if (!wArg || wArg.end > closeAt) return null;
    width = wArg.value;
    cursor = wArg.end;
    while (cursor < closeAt && /\s/u.test(src[cursor]!)) cursor++;
  }
  if (src[cursor] === "[") {
    const opt = latexSourceArgument(src, cursor, "[", "]");
    if (opt && opt.end <= closeAt) {
      cursor = opt.end;
      while (cursor < closeAt && /\s/u.test(src[cursor]!)) cursor++;
    }
  }
  const specArg = latexSourceArgument(src, cursor);
  if (!specArg || specArg.end > closeAt) return null;
  const colAligns: ("left" | "center" | "right")[] = [];
  const specStr = specArg.value;
  const hasVerticalBars = specStr.includes("|");
  for (let si = 0; si < specStr.length; si++) {
    const c = specStr[si]!;
    if (c === "c") colAligns.push("center");
    else if (c === "r") colAligns.push("right");
    else if (c === "l" || c === "X" || c === "Y" || c === "p" || c === "m" || c === "b") {
      colAligns.push("left");
      if (c === "p" || c === "m" || c === "b") {
        const nested = latexSourceArgument(specStr, si + 1);
        if (nested) si = nested.end - 1;
      }
    } else if (c === "@" || c === "!") {
      const nested = latexSourceArgument(specStr, si + 1);
      if (nested) si = nested.end - 1;
    }
  }
  const prefix = src.slice(0, envMatch.index);
  const types = prefix.includes("\\newcolumntype")
    ? new Map([...(state.context.setup?.tableColumnTypes ?? []), ...latexTableColumnTypes(prefix)])
    : state.context.setup?.tableColumnTypes;
  const style = latexVisualTablePresentation(src, state.context.preamble, types, {
    width,
    columnSpec: specStr,
    openingFrom: envMatch.index,
    endingTo: closeAt + closeTag.length,
    to: closeAt,
  });
  if (style.columnAlignments.length) {
    colAligns.length = 0;
    colAligns.push(...style.columnAlignments);
  }
  if (!colAligns.length) return null;

  // Resolve neighboring grids separately. Text between their matching
  // end and begin tags belongs to neither table, even in a single float.
  const bodies = [];
  if (/\\begin\{(?:tabularx?|longtable)\}/u.test(masked.slice(specArg.end))) {
    let at = envMatch.index;
    while (at < src.length) {
      const shape = latexTableSourceShape(src.slice(at), state.context.setup?.tableColumnTypes);
      if (!shape || !["tabular", "tabularx", "longtable"].includes(shape.environment)) break;
      bodies.push({
        from: at + shape.from,
        to: at + shape.to,
        grid: { from: at + shape.openingFrom, to: at + shape.endingTo, long: shape.long },
        columns: shape.columns.map((c) => c.alignment),
      });
      at += shape.endingTo;
    }
  }
  if (!bodies.length)
    bodies.push({
      from: specArg.end,
      to: closeAt,
      columns: colAligns,
      grid: { from: envMatch.index, to: closeAt + closeTag.length, long: env === "longtable" },
    });
  const frame = tableFrame(
    src,
    bodies.map((body) => body.grid),
  );
  if (!frame) return null;
  const cap = frame.caption?.arg;
  const caption = cap ? cell(state, cap.value, base + cap.from, true, false, true) : undefined;

  // Mask repeated heads and footers before splitting. Using the same-length
  // view for trimming keeps each cell anchored to its original physical bytes.
  const rawRows = [];
  for (const { from, to, columns, grid } of bodies) {
    const parts = grid.long ? longTableSections(src, from, to) : null;
    if (grid.long && !parts) return null;
    const body = parts ? longTableVisibleBody(src, from, to, parts) : src.slice(from, to);
    if (body === null) return null;
    for (const row of latexTableSplit(body, "row", from)) {
      const line = body.slice(row.from - from, row.to - from);
      rawRows.push({ ...row, line, columns, grid });
    }
  }

  const rows: InkNode[][] = [];
  const cells: InkCell[][] = [];
  const rules: ("none" | "thin" | "thick")[] = [];
  const covered = new Map<number, number>();
  const gridOffsets = new Map<RawGrid, number>();
  let gridStart = -1;
  let sawHeaderRule = false;
  for (const rawRow of rawRows) {
    if (gridStart !== rawRow.grid.from) {
      covered.clear();
      gridStart = rawRow.grid.from;
      gridOffsets.set(rawRow.grid, rows.length);
    }
    let rFrom = rawRow.from;
    const rTo = rawRow.to;
    // Consume prefixes in the visible projection. A rule before a masked
    // repeated header and the first body cell can share a physical row.
    while (rFrom < rTo) {
      const prefix = latexTableRowPrefix(rawRow.line, rFrom - rawRow.from);
      if (!prefix) return null;
      rFrom = rawRow.from + prefix.end;
      const rule = prefix.rules.find((r) => r.kind === "full")?.rule;
      if (rule) {
        rules[rows.length] = rule === "toprule" || rule === "bottomrule" ? "thick" : "thin";
        if (rows.length === 1) sawHeaderRule = true;
      }
      const slice = src.slice(rFrom, rTo);
      if (slice.startsWith("\\caption")) {
        let after = rFrom + "\\caption".length;
        if (src[after] === "[") {
          const opt = latexSourceArgument(src, after, "[", "]");
          if (opt && opt.end <= rTo) after = opt.end;
        }
        const capArg = latexSourceArgument(src, after);
        if (capArg && capArg.end <= rTo) {
          rFrom = capArg.end;
          continue;
        }
      }
      const lbl = /^\\label\{[^{}]*\}/u.exec(slice);
      if (lbl) {
        rFrom += lbl[0].length;
        continue;
      }
      break;
    }
    if (rFrom >= rTo) continue;

    const rawCells = latexTableSplit(src.slice(rFrom, rTo), "&", rFrom);
    const rIndex = rows.length;
    const rowNodes: InkNode[] = [];
    const rowDetails: InkCell[] = [];
    let colCursor = 0;
    for (const rc of rawCells) {
      let cf = rc.from;
      let ct = rc.to;
      while (cf < ct && /\s/u.test(src[cf]!)) cf++;
      while (ct > cf && /\s/u.test(src[ct - 1]!)) ct--;
      let colSpan = 1;
      let rowSpan = 1;
      let align = rawRow.columns[colCursor] ?? "left";
      const mcMatch = /^\\multicolumn\{(\d+)\}/u.exec(src.slice(cf, ct));
      if (mcMatch) {
        const specA = latexSourceArgument(src, cf + mcMatch[0].length);
        const bodyA = specA && latexSourceArgument(src, specA.end);
        if (specA && bodyA && bodyA.end <= ct) {
          colSpan = Math.max(1, Number(mcMatch[1]));
          if (specA.value.includes("c")) align = "center";
          else if (specA.value.includes("r")) align = "right";
          else if (specA.value.includes("l")) align = "left";
          cf = bodyA.from;
          ct = bodyA.to;
          while (cf < ct && /\s/u.test(src[cf]!)) cf++;
          while (ct > cf && /\s/u.test(src[ct - 1]!)) ct--;
        }
      }
      if ((covered.get(colCursor) ?? 0) > rIndex && !src.slice(cf, ct).trim()) {
        colCursor += colSpan;
        continue;
      }
      // Unwrap optional outer size command around \multirow (e.g. \footnotesize{\multirow{1.2}{1.3cm}{...}})
      const sizeWrap =
        /^\\(?:tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge)(?![A-Za-z@])/u.exec(
          src.slice(cf, ct),
        );
      if (sizeWrap) {
        const sizeArg = latexSourceArgument(src, cf + sizeWrap[0].length);
        if (
          sizeArg &&
          sizeArg.end <= ct &&
          !src.slice(sizeArg.end, ct).trim() &&
          /^\s*\\multirow(?![A-Za-z@])/u.test(src.slice(sizeArg.from, sizeArg.to))
        ) {
          cf = sizeArg.from;
          ct = sizeArg.to;
          while (cf < ct && /\s/u.test(src[cf]!)) cf++;
          while (ct > cf && /\s/u.test(src[ct - 1]!)) ct--;
        }
      }
      // Unwrap \multirow[vpos]{rows}[struts]{width}[move]{body} so cells edit and render natively
      const mrMatch = /^\\multirow(?![A-Za-z@])/u.exec(src.slice(cf, ct));
      if (mrMatch) {
        let p = cf + mrMatch[0].length;
        const vpos = latexSourceArgument(src, p, "[", "]");
        if (vpos && vpos.end <= ct) p = vpos.end;
        const rowsA = latexSourceArgument(src, p);
        if (rowsA && rowsA.end <= ct) {
          p = rowsA.end;
          const struts = latexSourceArgument(src, p, "[", "]");
          if (struts && struts.end <= ct) p = struts.end;
          const widthA = latexSourceArgument(src, p);
          if (widthA && widthA.end <= ct) {
            p = widthA.end;
            const move = latexSourceArgument(src, p, "[", "]");
            if (move && move.end <= ct) p = move.end;
            const bodyA = latexSourceArgument(src, p);
            if (bodyA && bodyA.end <= ct && !src.slice(bodyA.end, ct).trim()) {
              const span = Number(rowsA.value);
              if (Number.isInteger(span) && span > 1 && span <= rawRows.length - rIndex) {
                rowSpan = span;
                for (
                  let column = colCursor;
                  column < Math.min(colCursor + colSpan, rawCells.length);
                  column++
                )
                  covered.set(column, rIndex + span);
              }
              cf = bodyA.from;
              ct = bodyA.to;
              while (cf < ct && /\s/u.test(src[cf]!)) cf++;
              while (ct > cf && /\s/u.test(src[ct - 1]!)) ct--;
            }
          }
        }
      }
      const start = state.fields.length;
      const prior = state.invalid;
      let content: InkNode | null = null;
      if (cf <= ct) {
        const restore = state.mark();
        state.invalid = false;
        const typed = withTypedSpaces(state, { from: base + cf, to: base + ct });
        cf = typed.from - base;
        ct = typed.to - base;
        content = cell(state, src.slice(cf, ct), base + cf, true, false, true, true);
        if (state.invalid) {
          content = null;
          restore();
        } else if (base === 0) {
          for (let j = start; j < state.fields.length; j++) {
            state.owners[j] = { row: rIndex, column: colCursor, loc: { from: cf, to: ct } };
            state.fields[j] = { ...state.fields[j]!, cell: { row: rIndex, column: colCursor } };
          }
        }
      }
      state.invalid = prior;
      const detail: InkCell = {
        column: colCursor,
        colSpan,
        rowSpan,
        alignment: align,
        locked: !content,
        ...(!content ? verticalCellLabel(state, src.slice(cf, ct)) : {}),
      };
      if (base === 0) rawCellsByView.set(detail, { from: rc.from, to: rc.to, grid: rawRow.grid });
      rowDetails.push(detail);
      rowNodes.push(content ?? { kind: "row", items: [] });
      colCursor += colSpan;
    }
    if (rowNodes.length || colCursor) {
      cells.push(rowDetails);
      rows.push(rowNodes);
    }
  }
  if (!rows.length) return null;
  const annotations = new Map<number, InkNode[]>();
  for (const [index, parts] of frame.annotations) {
    const row = index === bodies.length ? rows.length : gridOffsets.get(bodies[index]!.grid);
    if (row === undefined || annotations.has(row)) return null;
    annotations.set(
      row,
      parts.map((part) => tableAnnotation(state, src, base, part)),
    );
  }
  const spacing: ReturnType<typeof tableRowRules>["spacing"] = [];
  const grids = [...gridOffsets];
  for (const [i, [grid, offset]] of grids.entries()) {
    const raw = src.slice(grid.from, grid.to);
    if (!grid.long && !/\\(?:cmidrule|cline|addlinespace)\b/u.test(raw)) continue;
    const end = grids[i + 1]?.[1] ?? rows.length;
    const data = tableRowRules(raw, end - offset, state.context.setup?.tableColumnTypes);
    const foot = data.rules[end - offset];
    if (foot) rules[end] ??= foot === "toprule" || foot === "bottomrule" ? "thick" : "thin";
    data.spacing.forEach((value, i) => {
      spacing[offset + i] = value;
    });
  }
  const builtTable: NonNullable<InkBlock["table"]> = {
    cells,
    ...(annotations.size ? { annotations } : {}),
    ...(frame.caption?.star ? { unnumbered: true } : {}),
    ...(spacing.length ? { spacing } : {}),
    header: sawHeaderRule,
    ...(bodies.length === 1
      ? {
          presentation: tablePresentation(state, {
            ...style,
            captionAfter: !!cap && cap.from >= bodies[0]!.grid.to,
          }),
        }
      : {}),
    ...(caption ? { caption } : {}),
    ...(rules.length ? { rules } : {}),
    ...(!hasVerticalBars ? { borderless: true } : {}),
  };
  state.rich = true;
  return { tree: { kind: "grid", env: "table", rows }, table: builtTable };
}
