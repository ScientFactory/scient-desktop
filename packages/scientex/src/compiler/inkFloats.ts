import {
  latexTableColumnTypes,
  type LatexTableColumnType,
  latexTableMultirowBody,
  latexTableRowPrefix,
  latexTableGrids,
  latexTableColumns,
  latexTableSplit,
} from "../latexTableAuthoring";
import { latexVisualTablePresentation, tableRowRules } from "./tables";
import { tableAnnotation, tableFrame } from "./inkTableFrame";
import { longTableSections, longTableVisibleBody } from "../latexLongTable";
import { latexSourceArgument, latexWithoutComments } from "../latexSourceSyntax";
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
  firstRow: number;
  rowCount: number;
  types: ReadonlyMap<string, LatexTableColumnType> | undefined;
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

type RowRule = "none" | "thin" | "thick";

// Work in the same-length visible projection so repeated headers and footers
// stay in Source and every cell still addresses its original bytes.
function tableRowRanges(
  src: string,
  { from, to, long }: Pick<RawGrid, "from" | "to" | "long">,
  rules: RowRule[],
  firstRow: number,
) {
  const parts = long ? longTableSections(src, from, to) : null;
  if (long && !parts) return null;
  const body = parts ? longTableVisibleBody(src, from, to, parts) : src.slice(from, to);
  if (body === null) return null;
  const ranges = [];
  for (const row of latexTableSplit(body, "row")) {
    let at = row.from;
    let caption = false;
    while (at < row.to) {
      const prefix = latexTableRowPrefix(body, at, row.to);
      if (!prefix) return null;
      at = prefix.end;
      const rule = prefix.rules.find((r) => r.kind === "full")?.rule;
      if (rule)
        rules[firstRow + ranges.length] =
          rule === "toprule" || rule === "bottomrule" ? "thick" : "thin";
      if (body.startsWith("\\caption", at)) {
        const start = at + "\\caption".length;
        const opt = latexSourceArgument(body, start, "[", "]");
        const arg = latexSourceArgument(body, opt?.end ?? start);
        if (arg && arg.end <= row.to) {
          at = arg.end;
          caption = true;
          continue;
        }
      }
      const label = /^\\label\{[^{}]*\}/u.exec(body.slice(at, row.to));
      if (!label) break;
      at += label[0].length;
    }
    // A written row break can delimit a completely empty one-column row.
    // Keep it in the same coordinate system as the structural editor.
    if (at < row.to || (!caption && row.next > row.to))
      ranges.push({ from: from + at, to: from + row.to });
  }
  return ranges;
}

function readGrid(
  state: BlockState,
  src = state.source,
  base = 0,
): { tree: InkNode; table: NonNullable<InkBlock["table"]> } | null {
  const bodies = [];
  const rules: RowRule[] = [];
  let firstRow = 0;
  let hasVerticalBars = false;
  let types = state.context.setup?.tableColumnTypes;
  for (const grid of latexTableGrids(src)) {
    if (!grid) return null;
    const prefix = src.slice(bodies.at(-1)?.grid.to ?? 0, grid.openingFrom);
    if (prefix.includes("\\newcolumntype"))
      types = new Map([...(types ?? []), ...latexTableColumnTypes(prefix)]);
    const columns = latexTableColumns(grid.spec.value, types);
    hasVerticalBars ||= grid.spec.value.includes("|");
    const ranges = tableRowRanges(src, grid, rules, firstRow);
    if (!ranges?.length) return null;
    bodies.push({
      to: grid.to,
      grid: {
        from: grid.openingFrom,
        to: grid.endingTo,
        long: grid.long,
        firstRow,
        rowCount: ranges.length,
        types,
      },
      ranges,
      columns: columns?.map((c) => c.alignment) ?? [],
      spec: grid.spec.value,
      width: grid.width,
    });
    firstRow += ranges.length;
  }
  const first = bodies[0];
  if (!first) return null;
  const frame = tableFrame(
    src,
    bodies.map((body) => body.grid),
    state.context,
  );
  if (!frame) return null;
  // Embedded tables have no top-level cell owners. Record their source
  // boundaries so a rich text selection cannot consume an & or a row break.
  if (base !== 0 || frame.annotations.size) state.sourceCells ??= [];
  const cap = frame.caption?.arg;
  const caption = cap ? cell(state, cap.value, base + cap.from, true, false, true) : undefined;

  const rows: InkNode[][] = [];
  const cells: InkCell[][] = [];
  // Register fields in reading order so keyboard navigation reaches an
  // intervening note or caption before the next grid's first cell.
  const annotations = new Map<number, InkNode[]>();
  const readGap = (index: number) => {
    const parts = frame.annotations.get(index);
    if (!parts) return true;
    if (annotations.has(rows.length)) return false;
    annotations.set(
      rows.length,
      parts.map((part) => tableAnnotation(state, src, base, part)),
    );
    return true;
  };
  for (const [index, { grid, columns, ranges }] of bodies.entries()) {
    if (!readGap(index)) return null;
    const covered = new Map<number, number>();
    for (const { from: rFrom, to: rTo } of ranges) {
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
        let align = columns[colCursor] ?? "left";
        const mcMatch = /^\\multicolumn\{(\d+)\}/u.exec(src.slice(cf, ct));
        if (mcMatch) {
          const specA = latexSourceArgument(src, cf + mcMatch[0].length);
          const bodyA = specA && latexSourceArgument(src, specA.end);
          if (specA && bodyA && bodyA.end <= ct) {
            colSpan = Number(mcMatch[1]);
            if (!Number.isSafeInteger(colSpan) || colSpan < 1 || colSpan > 1000) return null;
            if (specA.value.includes("c")) align = "center";
            else if (specA.value.includes("r")) align = "right";
            else if (specA.value.includes("l")) align = "left";
            // The span determines the position of the next column, even when
            // extra content prevents editing just the header's argument.
            if (!latexWithoutComments(src.slice(bodyA.end, ct)).trim()) {
              cf = bodyA.from;
              ct = bodyA.to;
              while (cf < ct && /\s/u.test(src[cf]!)) cf++;
              while (ct > cf && /\s/u.test(src[ct - 1]!)) ct--;
            }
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
        const multirow = latexTableMultirowBody(src, cf);
        if (multirow && multirow.end <= ct && !src.slice(multirow.end, ct).trim()) {
          const span = multirow.rows;
          if (
            Number.isInteger(span) &&
            span > 1 &&
            rIndex + span <= grid.firstRow + grid.rowCount
          ) {
            rowSpan = span;
            for (let column = colCursor; column < colCursor + colSpan; column++)
              covered.set(column, rIndex + span);
          }
          cf = multirow.from;
          ct = multirow.to;
          while (cf < ct && /\s/u.test(src[cf]!)) cf++;
          while (ct > cf && /\s/u.test(src[ct - 1]!)) ct--;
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
        if (base === 0) rawCellsByView.set(detail, { from: rc.from, to: rc.to, grid });
        rowDetails.push(detail);
        rowNodes.push(content ?? { kind: "row", items: [] });
        colCursor += colSpan;
      }
      cells.push(rowDetails);
      rows.push(rowNodes);
    }
  }
  if (!rows.length || !readGap(bodies.length)) return null;
  const spacing: ReturnType<typeof tableRowRules>["spacing"] = [];
  for (const { grid } of bodies) {
    const offset = grid.firstRow;
    const raw = src.slice(grid.from, grid.to);
    if (!grid.long && !/\\(?:cmidrule|cline|addlinespace)\b/u.test(raw)) continue;
    const data = tableRowRules(raw, grid.rowCount, grid.types);
    const foot = data.rules[grid.rowCount];
    if (foot)
      rules[offset + grid.rowCount] ??=
        foot === "toprule" || foot === "bottomrule" ? "thick" : "thin";
    data.spacing.forEach((value, i) => {
      spacing[offset + i] = value;
    });
  }
  const builtTable: NonNullable<InkBlock["table"]> = {
    cells,
    ...(annotations.size ? { annotations } : {}),
    ...(frame.caption?.star ? { unnumbered: true } : {}),
    ...(spacing.length ? { spacing } : {}),
    header: !!rules[1],
    ...(bodies.length === 1
      ? {
          presentation: tablePresentation(state, {
            ...latexVisualTablePresentation(src, state.context.preamble, types, {
              width: first.width,
              columnSpec: first.spec,
              openingFrom: first.grid.from,
              endingTo: first.grid.to,
              to: first.to,
            }),
            captionAfter: !!cap && cap.from >= first.grid.to,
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
