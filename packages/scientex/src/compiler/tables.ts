import {
  maskLatexSource,
  latexWithoutComments,
  latexPreambleEnd,
  latexSourceArgument,
  latexSourceCommands,
} from "../latexSourceSyntax";
import { closingBrace, requiredArgument, trimSourceRange } from "./syntax";
import {
  latexTableSourceShape,
  latexTableColumnTypes,
  latexTableColumns,
  latexTableWrapper,
  latexTableSplit,
  type LatexTableRule,
  latexTableRowPrefix,
  latexTableMultirow,
  latexTableHasUnclosedLiteral,
  latexTableCaptionSlot,
} from "../latexTableAuthoring";
import { structuredBlockLimit, type LatexVisualSetup } from "./model";
import { type JSONContent } from "../nodes";
import { latexLengthInches } from "../latexVisualLayout";
import {
  commandFullRange,
  type FieldRange,
  editableTableCell,
  TABLE_RULE_PREFIX,
  TABLE_RULE_SUFFIX,
  fieldRange,
} from "./fields";
import { latexColorCss } from "../latexColorBoxes";
import { longTableSections, expandLongTableRows, longTableVisibleBody } from "../latexLongTable";
import { visualSetup } from "./setup";
import { latexTableInlineContent } from "./inline";

/** Unsupported metadata stays visibly exact; it is never stripped into prose. */
export function exactMetadataSource(source: string): string {
  return source;
}

/**
 * The first use of `\\command{` that TeX reads: one in a comment or in
 * literal text (\\verb, verbatim) is not the command, so a commented-out
 * \\caption never stands in for the live one.
 */
function liveCommandMatch(source: string, command: string): RegExpExecArray | null {
  const pattern = new RegExp(`\\\\${command}\\s*\\{`, "u");
  if (!pattern.test(source)) return null;
  return pattern.exec(maskLatexSource(source, { literals: true }));
}

export function commandArgument(source: string, command: string): string | null {
  const match = liveCommandMatch(source, command);
  if (!match) return null;
  const opening = match.index + match[0].lastIndexOf("{");
  const close = closingBrace(source, opening);
  return close === null ? null : source.slice(opening + 1, close);
}

interface TabularBody {
  readonly source: string;
  readonly from: number;
  readonly to: number;
  readonly environment: string;
  readonly openingFrom: number;
  readonly openingTo: number;
  readonly endingFrom: number;
  readonly endingTo: number;
  readonly columnSpec: string;
  readonly width: string | null;
  readonly long: boolean;
}

function tabularBody(
  source: string,
  types?: LatexVisualSetup["tableColumnTypes"],
): TabularBody | null {
  const shape = latexTableSourceShape(source, types);
  if (!shape) return null;
  return {
    source: source.slice(shape.from, shape.to),
    from: shape.from,
    to: shape.to,
    environment: shape.environment,
    openingFrom: shape.openingFrom,
    openingTo: shape.from,
    endingFrom: shape.to,
    endingTo: shape.endingTo,
    columnSpec: shape.spec.value,
    width: shape.width,
    long: shape.long,
  };
}

/** Live caption edits take precedence over the preserved source snapshot. */
export function latexVisualFloatHasCaption(node: JSONContent) {
  return (
    node.attrs?.captionRemoved !== true &&
    (String(node.attrs?.caption ?? "") !== "" ||
      /\\caption\b/u.test(latexWithoutComments(String(node.attrs?.raw ?? ""))))
  );
}

/** Read presentation from the preserved table source; never serialize it as edits. */
export function latexVisualTablePresentation(
  source: string,
  rootSource = "",
  types = latexTableColumnTypes(rootSource.slice(0, latexPreambleEnd(rootSource))),
  grid?: Pick<TabularBody, "openingFrom" | "endingTo" | "columnSpec" | "to" | "width">,
) {
  const body = grid ?? tabularBody(source, types);
  const prefix = body ? source.slice(0, body.openingFrom) : "";
  const declarations = latexWithoutComments(
    rootSource.slice(0, latexPreambleEnd(rootSource)) + "\n" + prefix,
  );
  const arrayStretch = Number(
    [
      ...declarations.matchAll(
        /\\(?:renewcommand\s*\*?\s*\{?\s*\\arraystretch\s*\}?|def\s*\\arraystretch)\s*\{\s*([\d.]+)\s*\}/gu,
      ),
    ].at(-1)?.[1] ?? "1",
  );
  const dimension = (name: string, fallback: string) => {
    const pattern = new RegExp(
      String.raw`\\setlength\s*\{?\s*\\` + name + String.raw`\s*\}?\s*\{\s*([^{}]+)\s*\}`,
      "gu",
    );
    const value = [...declarations.matchAll(pattern)].at(-1)?.[1] ?? fallback;
    const inches = latexLengthInches(value);
    if (inches !== null && inches >= 0 && inches <= 1) return inches + "in";
    return /^(?:\d+(?:\.\d*)?|\.\d+)\s*(?:em|ex)$/u.test(value.trim()) ? value.trim() : fallback;
  };
  const lastSize = [
    ...latexWithoutComments(prefix).matchAll(
      /\\(?:begin\{)?(tiny|scriptsize|footnotesize|small|normalsize)\b|\\fontsize\s*\{\s*([\d.]+)(?:pt)?\s*\}\s*\{[^{}]+\}\s*\\selectfont\b/gu,
    ),
  ].at(-1);
  const declaredSize = lastSize?.[1];
  const points = Number(lastSize?.[2]);
  const size = declaredSize ?? "normalsize";
  const spec = body?.columnSpec ?? "";
  const columns = latexTableColumns(spec, types) ?? [];
  const columnWidths = columns.map((column) =>
    "pmbwW".includes(column.kind) ? latexLengthInches(column.width) : null,
  );
  const columnKinds = columns.map((column) =>
    "pmbwW".includes(column.kind) ? "fixed" : column.kind === "X" ? "flexible" : "natural",
  );
  const caption = commandFullRange(source, "caption")?.argument ?? null;
  const relativeWidth =
    /^((?:\d+(?:\.\d*)?|\.\d+)?)\s*\\(?:textwidth|linewidth|columnwidth)$/u.exec(
      body?.width?.trim() ?? "",
    );
  const absoluteWidth = body?.width ? latexLengthInches(body.width) : null;
  return {
    size,
    explicitSize: declaredSize !== undefined || points > 0,
    ...(points > 0 && points <= 72 ? { points } : {}),
    arrayStretch:
      Number.isFinite(arrayStretch) && arrayStretch > 0 && arrayStretch <= 10 ? arrayStretch : 1,
    tabColSep: dimension("tabcolsep", "6pt"),
    extraRowHeight: dimension("extrarowheight", "0pt"),
    columnWidths,
    columnEdges: columns.map(({ left, right }) => ({ left, right })),
    columnAlignments: columns.map((column) => column.alignment),
    columnKinds,
    columnJustified: columns.map((column) => column.justified),
    captionAfter: caption !== null && body !== null && caption.from > body.to,
    hasCaption: caption !== null,
    hasFloat: /\\begin\{(?:table|sidewaystable|wraptable)\*?\}/u.test(source),
    notes: body
      ? (latexTableWrapper(
          latexWithoutComments(source.slice(0, body.openingFrom) + source.slice(body.endingTo)),
        )?.notes ?? [])
      : [],
    width: relativeWidth
      ? `${Number(relativeWidth[1] || "1") * 100}%`
      : absoluteWidth !== null
        ? `${absoluteWidth}in`
        : undefined,
    trimLeft: /^\s*@\{\}/u.test(spec),
    trimRight: /@\{\}\s*$/u.test(spec),
  };
}

interface TableSourceSlice {
  readonly source: string;
  readonly from: number;
  readonly to: number;
  /** The end of the row terminator (with its option), or `to` for the last slice. */
  readonly next: number;
}

function splitTable(source: string, delimiter: "row" | "cell"): TableSourceSlice[] {
  return latexTableSplit(source, delimiter === "row" ? "row" : "&").map((slice) => ({
    ...slice,
    source: source.slice(slice.from, slice.to),
  }));
}

/** Resolve full-width rules at their actual row, including a trailing rule. */
export function tableRowRules(
  source: string,
  rowCount: number,
  types?: LatexVisualSetup["tableColumnTypes"],
) {
  const body = tabularBody(source, types);
  const spacing: {
    gap?: boolean;
    partial?: { first: number; last: number; left: boolean; right: boolean }[];
  }[] = [];
  if (!body) return { rules: [], spacing };
  // Match the exact rows compiled into cells. Repeated headers, captions and
  // footers in a longtable are not body rows.
  const parts = body.long ? longTableSections(source, body.from, body.to) : null;
  const visible = parts ? longTableVisibleBody(source, body.from, body.to, parts) : body.source;
  if (visible === null) return { rules: [], spacing };
  const fullRule = (row: string) =>
    latexTableRowPrefix(row, 0)?.rules.find((rule) => rule.kind === "full")?.rule;
  const rules = splitTable(visible, "row").map(({ source }, index) => {
    const prefix = latexTableRowPrefix(source, 0);
    if (!prefix) return;
    const raw = latexWithoutComments(source.slice(0, prefix.end));
    const gap = /\\addlinespace\b/u.test(raw);
    const partial = Array.from(
      raw.matchAll(
        /\\(?:cmidrule|cline)\s*(?:\[[^\]]*\]\s*)?(?:\(([lr]*)\)\s*)?\{\s*(\d+)\s*-\s*(\d+)\s*\}/gu,
      ),
      (m) => ({
        first: Number(m[2]) - 1,
        last: Number(m[3]) - 1,
        left: !!m[1]?.includes("l"),
        right: !!m[1]?.includes("r"),
      }),
    );
    if (gap || partial.length) spacing[index] = { gap, partial };
    return prefix.rules.find((rule) => rule.kind === "full")?.rule;
  });
  const foot = parts?.sections.get("lastfoot") ?? parts?.sections.get("foot");
  if (foot) rules[rowCount] ??= fullRule(source.slice(foot.from, foot.to));
  return { rules, spacing };
}

export interface LatexTableCellLayout {
  row: number;
  column: number;
  rowSpan: number;
  colSpan: number;
  alignment: "left" | "center" | "right";
  top: boolean;
  bottom: boolean;
  left: boolean;
  right: boolean;
  background: string | null;
  ruleColor?: string;
  topColor?: string;
  bottomColor?: string;
  topRule?: LatexTableRule;
  bottomRule?: LatexTableRule;
  /** A rule width written in the source, such as `\toprule[2pt]`. */
  topWidth?: string;
  bottomWidth?: string;
  justified?: boolean;
  /** An upward `\multirow{-n}` is written in the span's last row, not its first. */
  sourceRow?: number;
}

export function latexTableSelectionBounds(
  layout: readonly (readonly (LatexTableCellLayout | null)[])[],
  firstRow: number,
  lastRow: number,
  firstColumn: number,
  lastColumn: number,
) {
  const owners = layout.flat().filter((cell): cell is LatexTableCellLayout => cell !== null);
  for (let pass = 0; pass <= owners.length; pass++) {
    let changed = false;
    for (const cell of owners) {
      const bottom = cell.row + cell.rowSpan - 1;
      const right = cell.column + cell.colSpan - 1;
      if (
        cell.row > lastRow ||
        bottom < firstRow ||
        cell.column > lastColumn ||
        right < firstColumn
      )
        continue;
      if (
        cell.row < firstRow ||
        bottom > lastRow ||
        cell.column < firstColumn ||
        right > lastColumn
      )
        changed = true;
      firstRow = Math.min(firstRow, cell.row);
      lastRow = Math.max(lastRow, bottom);
      firstColumn = Math.min(firstColumn, cell.column);
      lastColumn = Math.max(lastColumn, right);
    }
    if (!changed) break;
  }
  return { firstRow, lastRow, firstColumn, lastColumn };
}

/** Literal spans, colors and rules keep their source; only cell bodies are editable. */
function parseSpannedTable(
  body: TabularBody,
  columns: ReturnType<typeof latexTableColumns>,
  { colors: documentColors, tableColumnTypes: types }: LatexVisualSetup,
) {
  if (!columns) return null;
  const width = columns.length;
  const slices = splitTable(body.source, "row");
  const count = slices.filter((slice) => {
    if (slice.to < body.source.length) return true;
    const prefix = latexTableRowPrefix(slice.source, 0);
    return !prefix || slice.source.slice(prefix.end).trim() !== "";
  }).length;
  if (!width || width > 20 || !count || count * width > 20_000) return null;
  const layout: (LatexTableCellLayout | null)[][] = Array.from({ length: count }, () =>
    Array.from({ length: width }, () => null),
  );
  const rows = Array.from({ length: count }, () => Array.from({ length: width }, () => ""));
  const ranges: (FieldRange | null)[][] = rows.map((row) => row.map(() => null));
  const sources: ({
    raw: string;
    bodyOffset?: number;
    display: string;
    from: number;
    to: number;
  } | null)[][] = rows.map((row) => row.map(() => null));
  // A cell the one-line field cannot hold opens locked; its source is never rewritten.
  const locked: (string | null)[][] = rows.map((row) => row.map(() => null));
  const rules = Array.from({ length: count + 1 }, () => Array.from({ length: width }, () => false));
  const ruleKinds = Array.from({ length: count + 1 }, () =>
    Array.from({ length: width }, () => undefined as LatexTableRule | undefined),
  );
  const ruleWidths = Array.from({ length: count + 1 }, () =>
    Array.from({ length: width }, () => undefined as string | undefined),
  );
  const colors: (string | null)[] = Array.from({ length: count }, () => null);
  let ruleColor = "currentColor";
  const ruleColors = Array.from({ length: count + 1 }, () => ruleColor);
  for (const [rowIndex, slice] of slices.entries()) {
    const rowPrefix = latexTableRowPrefix(slice.source, 0);
    if (!rowPrefix) return null;
    const prefix = rowPrefix.end;
    for (const rule of rowPrefix.rules) {
      if (rowIndex > count) return null;
      if (rule.kind === "full" || rule.kind === "partial" || rule.kind === "columns") {
        const covered =
          rule.kind === "full"
            ? Array.from({ length: width }, () => true)
            : rule.kind === "columns"
              ? rule.covered
              : Array.from(
                  { length: width },
                  (_, column) => column >= rule.first && column <= rule.last,
                );
        if (
          rule.kind === "partial" &&
          (rule.first < 0 || rule.last >= width || rule.first > rule.last)
        )
          return null;
        if (covered.length > width) return null;
        for (const [column, drawn] of covered.entries()) {
          if (!drawn) continue;
          rules[rowIndex]![column] = true;
          ruleKinds[rowIndex]![column] = rule.rule;
          ruleWidths[rowIndex]![column] = rule.kind === "columns" ? undefined : rule.width;
        }
      } else if (rule.kind === "arrayrulecolor") {
        const color = latexColorCss(rule.color, documentColors);
        if (!color) return null;
        ruleColor = color;
      } else {
        const color = latexColorCss(rule.color, documentColors);
        if (!color || rowIndex === count || colors[rowIndex]) return null;
        colors[rowIndex] = color;
      }
    }
    ruleColors[rowIndex] = ruleColor;
    if (rowIndex === count) {
      if (slice.source.slice(prefix).trim()) return null;
      continue;
    }
    let column = 0;
    for (const cell of splitTable(slice.source.slice(prefix), "cell")) {
      if (column >= width) return null;
      const raw = cell.source.trim();
      const rawOffset = prefix + cell.from + cell.source.indexOf(raw);
      const occupied = layout[rowIndex]![column];
      if (occupied) {
        // A row under a span holds an empty cell, or an empty `\multicolumn` placeholder.
        const placeholder = /^\\multicolumn\s*\{\s*(\d+)\s*\}/u.exec(raw);
        const format = placeholder && requiredArgument(raw, placeholder[0].length);
        const content = format && requiredArgument(raw, format.next);
        const skip =
          content && !content.source.trim() && !raw.slice(content.next).trim()
            ? Number(placeholder![1])
            : raw
              ? 0
              : 1;
        if (!skip || occupied.row === rowIndex || column + skip > width) return null;
        column += skip;
        continue;
      }
      let from = 0;
      let to = raw.length;
      let colSpan = 1;
      let rowSpan = 1;
      let justified = columns[column]!.justified;
      let alignment =
        columns[column]!.alignment === "center"
          ? "c"
          : columns[column]!.alignment === "right"
            ? "r"
            : "l";
      let left = columns[column]!.left;
      let right = columns[column]!.right;
      if (/^\\multicolumn\b/u.test(raw)) {
        const span = requiredArgument(raw, "\\multicolumn".length);
        const format = span && requiredArgument(raw, span.next);
        const content = format && requiredArgument(raw, format.next);
        // The span's own column format is any single column of the table grammar.
        const own = format ? latexTableColumns(format.source, types) : null;
        if (
          !span ||
          !content ||
          own?.length !== 1 ||
          raw.slice(content.next).trim() ||
          !/^\s*\d+\s*$/u.test(span.source)
        )
          return null;
        colSpan = Number(span.source);
        justified = own[0]!.justified;
        alignment =
          own[0]!.alignment === "center" ? "c" : own[0]!.alignment === "right" ? "r" : "l";
        left = own[0]!.left;
        right = own[0]!.right;
        from = content.from;
        to = content.to;
      }
      let background =
        colors[rowIndex] ??
        (columns[column]!.background
          ? latexColorCss(columns[column]!.background, documentColors)
          : null);
      let upward = false;
      for (let prefixes = 0; prefixes < 3; prefixes++) {
        [from, to] = trimSourceRange(raw, from, to);
        const cellColor = /^\\cellcolor\b/u.exec(raw.slice(from, to));
        if (cellColor) {
          const option = latexSourceArgument(raw, from + cellColor[0].length, "[", "]");
          const color = requiredArgument(raw, option?.end ?? from + cellColor[0].length);
          if (!color || !latexColorCss(color.source, documentColors)) return null;
          background = latexColorCss(color.source, documentColors);
          from = color.next;
          continue;
        }
        const multirow = rowSpan === 1 ? latexTableMultirow(raw, from) : null;
        if (!multirow) break;
        if (raw.slice(multirow.end, to).trim()) return null;
        rowSpan = Math.abs(multirow.rows);
        upward = multirow.rows < 0;
        from = multirow.from;
        to = multirow.to;
      }
      // `\multirow{-n}` writes its text in the last row of the span it draws upward.
      const ownerRow = upward ? rowIndex - rowSpan + 1 : rowIndex;
      if (upward) {
        if (ownerRow < 0) return null;
        for (let r = ownerRow; r < rowIndex; r++)
          for (let c = column; c < column + colSpan; c++) {
            const above = layout[r]![c];
            if (
              !above ||
              above.rowSpan !== 1 ||
              above.column < column ||
              above.column + above.colSpan > column + colSpan ||
              rows[r]![above.column] !== ""
            )
              return null;
            layout[r]![c] = null;
            ranges[r]![above.column] = null;
            locked[r]![above.column] = null;
          }
      }
      if (colSpan < 1 || column + colSpan > width || ownerRow + rowSpan > count) return null;
      const editable =
        editableTableCell(raw.slice(from, to), from, true) ??
        ({ display: raw.slice(from, to).trim(), from, to, locked: true } as const);
      const geometry: LatexTableCellLayout = {
        row: ownerRow,
        column,
        rowSpan,
        colSpan,
        alignment: alignment === "c" ? "center" : alignment === "r" ? "right" : "left",
        top: false,
        bottom: false,
        left,
        right,
        background,
        ruleColor,
        justified,
        ...(upward ? { sourceRow: rowIndex } : {}),
      };
      for (let r = ownerRow; r < ownerRow + rowSpan; r++) {
        for (let c = column; c < column + colSpan; c++) {
          if (layout[r]![c]) return null;
          layout[r]![c] = geometry;
        }
      }
      rows[ownerRow]![column] = editable.display;
      const offset = body.from + slice.from + rawOffset;
      if ("locked" in editable) locked[ownerRow]![column] = editable.display;
      else
        ranges[ownerRow]![column] = {
          from: offset + editable.from,
          to: offset + editable.to,
          original: editable.display,
        };
      sources[ownerRow]![column] = {
        raw,
        ...("locked" in editable ? { bodyOffset: offset + editable.from } : {}),
        display: editable.display,
        from: editable.from,
        to: editable.to,
      };
      column += colSpan;
    }
    // TeX leaves the missing cells of a short row empty. They stay empty here:
    // filling one would need a new separator.
    for (; column < width; column++) {
      if (layout[rowIndex]![column]) continue;
      layout[rowIndex]![column] = {
        row: rowIndex,
        column,
        rowSpan: 1,
        colSpan: 1,
        alignment: columns[column]!.alignment,
        top: false,
        bottom: false,
        left: columns[column]!.left,
        right: columns[column]!.right,
        background: colors[rowIndex] ?? null,
        ruleColor,
        justified: columns[column]!.justified,
      };
      locked[rowIndex]![column] = "";
    }
  }
  for (const [rowIndex, row] of layout.entries()) {
    for (const [column, cell] of row.entries()) {
      if (!cell) return null;
      if (cell.row !== rowIndex || cell.column !== column) continue;
      // The grid cannot draw a rule through part of a merged cell: keep that table as source.
      for (let line = rowIndex; line <= rowIndex + cell.rowSpan; line++) {
        const drawn = rules[line]!.slice(column, column + cell.colSpan);
        const inside = line > rowIndex && line < rowIndex + cell.rowSpan;
        if (inside ? drawn.some(Boolean) : drawn.some(Boolean) && !drawn.every(Boolean))
          return null;
      }
      cell.top = rules[rowIndex]![column]!;
      cell.bottom = rules[rowIndex + cell.rowSpan]![column]!;
      cell.topColor = ruleColors[rowIndex]!;
      cell.bottomColor = ruleColors[rowIndex + cell.rowSpan]!;
      const topRule = ruleKinds[rowIndex]![column];
      const bottomRule = ruleKinds[rowIndex + cell.rowSpan]![column];
      if (topRule) cell.topRule = topRule;
      if (bottomRule) cell.bottomRule = bottomRule;
      const topWidth = ruleWidths[rowIndex]![column];
      const bottomWidth = ruleWidths[rowIndex + cell.rowSpan]![column];
      if (topWidth) cell.topWidth = topWidth;
      if (bottomWidth) cell.bottomWidth = bottomWidth;
    }
  }
  return {
    layout,
    locked: locked.some((row) => row.some((cell) => cell !== null)) ? locked : null,
    parsedRows: rows.map((row, index) => ({
      rows: row,
      ranges: ranges[index]!,
      sources: sources[index]!,
      end: body.from + slices[index]!.next,
      terminated: true,
    })),
  };
}

export const TABLE_STRUCTURE_ATTRIBUTES = [
  "rowIds",
  "columnIds",
  "columnAlignments",
  "tableStyle",
  "tableKind",
  "hasHeader",
] as const;

/** A short fingerprint tying table metadata to the exact source it was read from. */
export function tableSourceDigest(source: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index++) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${source.length}:${(hash >>> 0).toString(36)}`;
}

function parseLongTablePreview(
  source: string,
  body: TabularBody,
  setup: LatexVisualSetup,
): JSONContent | null {
  const originalParts = longTableSections(source, body.from, body.to);
  if (!originalParts) return null;
  const expanded = expandLongTableRows(source, originalParts.bodyFrom, body.to, setup.math.macros);
  if (!expanded) return null;
  const virtualBody = tabularBody(expanded.virtual);
  if (!virtualBody) return null;
  const parts = longTableSections(expanded.virtual, virtualBody.from, virtualBody.to);
  if (!parts) return null;
  const visible = longTableVisibleBody(expanded.virtual, virtualBody.from, virtualBody.to, parts);
  if (visible === null) return null;
  const table = parseTablePreview(expanded.virtual, setup, { ...virtualBody, source: visible });
  if (!table?.attrs?.editable) return null;
  const band = (key: string) => {
    const range = parts.sections.get(key);
    if (!range) return { rows: [], layout: [], rule: false, sizes: [] };
    const raw = expanded.virtual.slice(range.from, range.to);
    const sizes = splitTable(raw, "row").map(
      (row) => /\\(tiny|scriptsize|footnotesize|small|normalsize)\b/u.exec(row.source)?.[1] ?? "",
    );
    const rendered = raw
      .replace(/\\thetable\s*(?:\{\})?/gu, "SCIENTTABLENUMBER")
      .replace(/\\(?:tiny|scriptsize|footnotesize|small|normalsize)\b\s*/gu, "");
    if (
      !splitTable(rendered.replace(/\\arrayrulecolor\{[^{}]+\}/gu, ""), "row").some((row) =>
        row.source.replace(TABLE_RULE_PREFIX, "").replace(TABLE_RULE_SUFFIX, "").trim(),
      )
    )
      return {
        rows: [],
        layout: [],
        rule: /\\(?:toprule|midrule|bottomrule|hline)\b/u.test(raw),
        sizes,
      };
    const preview = parseTablePreview(
      `\\begin{tabular}{${body.columnSpec}}${rendered}\\end{tabular}`,
      setup,
    );
    if (!preview?.attrs?.editable) return null;
    return {
      rows: preview.attrs.rows,
      layout: preview.attrs.sourceMeta?.tableLayout ?? [],
      rule: /\\(?:toprule|midrule|bottomrule|hline)\b/u.test(raw),
      sizes,
    };
  };
  const head = band("head"),
    foot = band("foot"),
    lastFoot = band(parts.sections.has("lastfoot") ? "lastfoot" : "foot");
  if (!head || !foot || !lastFoot) return null;
  table.attrs.raw = source;
  table.attrs.sourceMeta = {
    ...table.attrs.sourceMeta,
    preserveStructure: true,
    longtable: {
      repeatsFirstHead: !parts.sections.has("firsthead"),
      virtualRaw: expanded.virtual,
      expansions: expanded.expansions,
      head,
      foot,
      lastFoot,
      originalAttributes: Object.fromEntries(
        TABLE_STRUCTURE_ATTRIBUTES.map((key) => [key, table.attrs![key]]),
      ),
    },
  };
  return table;
}

/** AASTeX uses named delimiters around ordinary table cells. Keep their
 * offsets in the float, including the braces of each column heading. */
export function parseDeluxeTable(source: string, setup: LatexVisualSetup): JSONContent | null {
  const open =
    /^\\begin\{floattable\}\s*\\begin\{deluxetable\}\{([lcr]{1,20})\}\s*\\tablecaption/u.exec(
      source,
    );
  if (!open || source.length > structuredBlockLimit) return null;
  const title = latexSourceArgument(source, open[0].length);
  if (!title) return null;
  const label = /\\label\{[^{}\\\s]+\}\s*$/u.exec(title.value);
  const caption = editableTableCell(title.value.slice(0, label?.index), title.from);
  const head = /^\s*\\tablehead/u.exec(source.slice(title.end));
  if (!caption || !head) return null;
  const fields = latexSourceArgument(source, title.end + head[0].length);
  if (!fields) return null;
  const start = /^\s*\\startdata(?![A-Za-z@])/u.exec(source.slice(fields.end));
  const end = /\\enddata\s*\\end\{deluxetable\}\s*\\end\{floattable\}$/u.exec(source);
  if (!start || !end || end.index <= fields.end + start[0].length) return null;
  const data = source.slice(fields.end + start[0].length, end.index);
  if (/\\(?:startdata|enddata|tablehead|caption|label|begin|end)\b/u.test(data) || /%/u.test(data))
    return null;
  const headings = splitTable(fields.value, "cell");
  if (headings.length !== open[1]!.length) return null;
  let header = "";
  for (const field of headings) {
    const match = /^(\s*\\colhead\{)([^{}&%\\]+)(\}\s*)$/u.exec(field.source);
    if (!match || !match[2]!.trim()) return null;
    if (header) header += "&";
    header += " ".repeat(match[1]!.length) + match[2] + " ".repeat(match[3]!.length);
  }
  // Substitute spaces for wrapper bytes and a row terminator for the
  // boundary. Every cell in this view still points into the physical source.
  const grid = header + "\\\\".padEnd(start[0].length + 1) + data;
  const table = parseTablePreview(source, setup, {
    environment: "deluxetable",
    columnSpec: open[1]!,
    width: null,
    long: false,
    from: fields.from,
    to: end.index,
    source: grid,
    openingFrom: 0,
    openingTo: fields.from,
    endingFrom: end.index,
    endingTo: source.length,
  });
  const attrs = table?.attrs;
  if (!attrs?.editable || !attrs.sourceMeta || !Array.isArray(attrs.rows) || attrs.rows.length < 2)
    return null;
  attrs.hasHeader = true;
  attrs.caption = caption.display;
  attrs.sourceMeta = {
    ...attrs.sourceMeta,
    preserveStructure: true,
    originalHasHeader: true,
    rawDigest: tableSourceDigest(source),
    originalAttributes: Object.fromEntries(
      TABLE_STRUCTURE_ATTRIBUTES.map((key) => [key, attrs[key]]),
    ),
    captionRange: { from: caption.from, to: caption.to, original: caption.display },
  };
  return table;
}

export function parseTablePreview(
  source: string,
  setup = visualSetup(source),
  preparedBody?: TabularBody,
): JSONContent | null {
  if (
    !preparedBody &&
    !/\\begin\{(?:table\*?|tabular[*xy]?|longtable|xltabular|(?:mp)?supertabular\*?)\}/u.test(
      source,
    )
  )
    return null;
  const body = preparedBody ?? tabularBody(source, setup.tableColumnTypes);
  if (body === null || body.source.length > structuredBlockLimit) return null;
  // An unclosed literal changes how TeX reads the rest of the grid.
  if (latexTableHasUnclosedLiteral(body.source)) return null;
  // A table grid owns the floats, centering, boxes and declarations around it,
  // but not arbitrary prose or artwork: a compositional float renders those.
  const outside = source.slice(0, body.openingFrom) + source.slice(body.endingTo);
  if (!latexTableWrapper(latexWithoutComments(outside))) return null;
  if (body.long && !preparedBody) return parseLongTablePreview(source, body, setup);
  // Partial rules, spacing and colors are read by the source-preserving grid.
  const needsSpans =
    /\\(?:multicolumn|multirow|rowcolor|cellcolor|cline|cmidrule|morecmidrules|addlinespace|specialrule|hhline|noalign|arrayrulecolor)\b|\\(?:toprule|midrule|bottomrule)\s*\[/u.test(
      body.source,
    ) || /\\columncolor\b/u.test(body.columnSpec);
  // Resolve the document's column definitions once for geometry, editing and validation.
  const columns = latexTableColumns(body.columnSpec, setup.tableColumnTypes);
  let spanned = needsSpans ? parseSpannedTable(body, columns, setup) : null;
  if (needsSpans && !spanned) return null;
  const plainRows = spanned
    ? null
    : splitTable(body.source, "row")
        .map((row) => {
          const cells = splitTable(row.source, "cell").map((cell) => {
            const offset = body.from + row.from + cell.from;
            const field = editableTableCell(cell.source, offset, true);
            const clean = cell.source
              .trim()
              .replace(TABLE_RULE_PREFIX, "")
              .replace(TABLE_RULE_SUFFIX, "")
              .trim();
            // Structural rewrites need offsets in the clean cell. Resolve them separately,
            // sharing the inline reading only when both ranges hold identical bytes.
            const core = editableTableCell(
              clean,
              0,
              true,
              field && {
                source: cell.source.slice(field.from - offset, field.to - offset),
                display: field.display,
              },
            );
            return {
              text: field?.display ?? exactMetadataSource(cell.source),
              range: field ? fieldRange(field) : null,
              source: core ? { raw: clean, ...core } : null,
            };
          });
          return {
            rows: cells.map((cell) => cell.text),
            sources: cells.map((cell) => cell.source),
            ranges: cells.map((cell) => cell.range),
            end: body.from + row.next,
            terminated: row.to < body.source.length,
          };
        })
        // Space after the last \\ is no row; a last row written with & is one, empty or not.
        .filter((row) => row.terminated || row.rows.length > 1 || row.rows.some(Boolean));
  // A plain grid with a cell the field cannot hold, or with a short row, opens
  // with only those cells locked.
  // A defined letter can stand for several columns: rows are as wide as the
  // resolved spec, not as each other.
  if (
    plainRows &&
    !plainRows.every(
      (row) =>
        row.rows.length === (columns?.length ?? plainRows[0]!.rows.length) &&
        row.ranges.every((cell) => cell !== null),
    )
  )
    spanned = parseSpannedTable(body, columns, setup);
  const parsedRows = spanned?.parsedRows ?? plainRows!;
  const rows = parsedRows.map((row) => row.rows);
  const width = Math.max(0, ...rows.map((row) => row.length));
  if (rows.length === 0 || width === 0 || width > 20 || rows.length * width > 20_000) return null;
  const editable =
    rows.every((row) => row.length === width) &&
    (spanned !== null || parsedRows.every((row) => row.ranges.every((cell) => cell !== null)));
  const commands = latexSourceCommands(source);
  const captionArgument = commandFullRange(source, "caption", commands)?.argument;
  const captionCell = captionArgument
    ? editableTableCell(captionArgument.source, captionArgument.from)
    : null;
  const labelArgument = commandFullRange(source, "label", commands)?.argument;
  const labelCell =
    labelArgument && safeLatexLabel(labelArgument.source) !== null
      ? { display: labelArgument.source, from: labelArgument.from, to: labelArgument.to }
      : null;
  const hasFloat = /\\begin\{(?:table|sidewaystable|wraptable)\*?\}/u.test(source);
  const hasHeader =
    /\\midrule\b/u.test(body.source) ||
    Boolean(
      rows[0]?.length &&
      rows[0].every((cell) => {
        const content = latexTableInlineContent(cell);
        return (
          content?.length &&
          content.every(
            (part) => part.type === "text" && part.marks?.some((mark) => mark.type === "bold"),
          )
        );
      }),
    );
  const tableStyle = /\\(?:toprule|midrule|bottomrule)\b/u.test(body.source)
    ? "booktabs"
    : /\\hline\b/u.test(body.source) || body.columnSpec.includes("|")
      ? "grid"
      : "plain";
  const tableKind =
    body.environment === "tabularx" || body.environment === "tabulary"
      ? "stretch"
      : body.long
        ? "long"
        : "fixed";
  const structure = {
    rowIds: rows.map((_, index) => `table-row-${index}`),
    columnIds: Array.from({ length: width }, (_, index) => `table-column-${index}`),
    columnAlignments: Array.from(
      { length: width },
      (_, index) => columns?.[index]?.alignment ?? "left",
    ),
    tableStyle,
    tableKind,
    hasHeader,
  };
  return {
    type: "latexRichPreview",
    attrs: {
      kind: "table",
      raw: source,
      caption:
        captionCell?.display ?? exactMetadataSource(commandArgument(source, "caption") ?? ""),
      label: labelCell?.display ?? exactMetadataSource(commandArgument(source, "label") ?? ""),
      rows,
      cellRanges: editable ? parsedRows.map((row) => row.ranges) : null,
      ...structure,
      tableCanonical: false,
      sourceMeta: editable
        ? {
            preserveStructure: spanned !== null,
            ...(spanned
              ? { originalAttributes: structure, rawDigest: tableSourceDigest(source) }
              : {}),
            tableLayout: spanned?.layout ?? null,
            lockedCells: spanned?.locked ?? null,
            // Read with the document's column types: a defined S column checks numbers too.
            columnKinds: columns?.map((column) => column.kind) ?? null,
            originalCells: parsedRows.map((row) => row.sources),
            originalHasHeader: hasHeader,
            captionRange: captionCell ? fieldRange(captionCell) : null,
            insertAt: parsedRows.at(-1)!.end,
            originalRowCount: rows.length,
            bodyFrom: body.from,
            bodyTo: body.to,
            openingFrom: body.openingFrom,
            openingTo: body.openingTo,
            endingFrom: body.endingFrom,
            endingTo: body.endingTo,
            hasFloat,
            // A new caption goes outside any box around the grid, or nowhere.
            outerInsertAt: latexTableCaptionSlot(source, body, null)?.before ?? null,
            labelRange: labelCell ? fieldRange(labelCell) : null,
          }
        : null,
      editable,
      items: null,
    },
  };
}

/** A centered grid is one table, with its declarations, rather than a layout around one. */
export function centeredTablePreview(source: string, setup: LatexVisualSetup): JSONContent | null {
  if (!/^\s*\\begin\{center\}/u.test(source)) return null;
  const table = parseTablePreview(source, setup);
  return table?.attrs?.editable === true ? table : null;
}

export function safeLatexArgument(value: unknown): string | null {
  if (typeof value !== "string" || /[{}%\r\n]/u.test(value)) return null;
  return value.trim();
}

export function safeLatexLabel(value: unknown): string | null {
  const argument = safeLatexArgument(value);
  return argument !== null && !/[\s\\]/u.test(argument) ? argument : null;
}
