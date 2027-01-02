import type { LatexTableAction } from "./objects";
import {
  latexSourceArgument as arg,
  latexSourceCommands,
  maskLatexSource,
  patchLatexSource,
  type LatexSourceRange,
  type LatexSourceArgument,
} from "./latexSourceSyntax";
import { latexColorCss } from "./latexColorBoxes";
import { longTableSections } from "./latexLongTable";

export interface LatexTableColumn extends LatexSourceRange {
  alignment: "left" | "center" | "right";
  kind: string;
  width: string;
  left: boolean;
  right: boolean;
  background: string;
  justified: boolean;
  /**
   * The column comes from `*{n}{…}`, a `\newcolumntype` letter or a letter this
   * reader does not know. Its range is that whole token, possibly shared with
   * its siblings, so it cannot be edited alone.
   */
  derived: boolean;
}

/** A `\newcolumntype` definition: its argument count and replacement spec. */
export interface LatexTableColumnType {
  args: number;
  body: string;
}

/** Column letters the document defines with `\newcolumntype` (array package). */
export function latexTableColumnTypes(preamble: string): Map<string, LatexTableColumnType> {
  const types = new Map<string, LatexTableColumnType>();
  for (const command of latexSourceCommands(preamble)) {
    if (command.name !== "newcolumntype") continue;
    const name = arg(preamble, command.to);
    if (!name || !/^[A-Za-z]$/u.test(name.value.trim())) continue;
    const args = tableArguments(preamble, name.end, "om");
    if (!args) continue;
    types.set(name.value.trim(), {
      args: Math.min(9, Number(args.option?.trim()) || 0),
      body: args.values[0]!.value,
    });
  }
  return types;
}

/** m = required group, o = option, * = optional star, t = booktabs trim.
 * Unknown column letters accept up to nine optional brace groups (?). */
function tableArguments(source: string, end: number, pattern: string, limit = source.length) {
  const values: LatexSourceArgument[] = [];
  let option: string | undefined;
  for (const kind of pattern) {
    if (kind === "*") {
      end += /^\s*\*/u.exec(source.slice(end))?.[0].length ?? 0;
      continue;
    }
    const pair = kind === "o" ? "[]" : kind === "t" ? "()" : "{}";
    const value = arg(source, end, pair[0], pair[1]);
    if (!value || value.end > limit) {
      if (kind === "m") return null;
      if (kind === "?") break;
      continue;
    }
    if (kind === "o") option ??= value.value;
    if (kind === "m" || kind === "?") values.push(value);
    end = value.end;
  }
  return { end, values, option };
}

/** Commands with the same argument signature share a declaration. */
function signatures(groups: Record<string, readonly string[]>) {
  const patterns = new Map<string, string>();
  for (const [pattern, names] of Object.entries(groups))
    for (const name of names) patterns.set(name, pattern);
  return patterns;
}

const COLUMN_ARGUMENTS = signatures({
  "": ["l", "c", "r", "X", "d", "L", "C", "R", "J"],
  m: ["p", "m", "b"],
  mm: ["w", "W"],
  mmm: ["D"],
  o: ["S", "s"],
});

interface ColumnOrigin extends LatexSourceRange {
  derived: boolean;
}

/**
 * Expands `*{n}{…}` and defined letters. Each output character records the
 * source range it came from, so columns map back to the written spec.
 */
function expandColumnSpec(
  spec: string,
  types: ReadonlyMap<string, LatexTableColumnType>,
  depth = 0,
): { text: string; origin: ColumnOrigin[] } | null {
  let text = "";
  const origin: ColumnOrigin[] = [];
  const copy = (from: number, to: number) => {
    text += spec.slice(from, to);
    for (let at = from; at < to; at++) origin.push({ from: at, to: at + 1, derived: false });
  };
  for (let at = 0; at < spec.length;) {
    const ch = spec[at]!;
    const type = depth <= 4 ? types.get(ch) : undefined;
    if (ch === "{" || ch === "[") {
      // Letters inside arguments and options are not column types.
      const group = arg(spec, at, ch, ch === "{" ? "}" : "]");
      if (!group) return null;
      copy(at, group.end);
      at = group.end;
    } else if (ch !== "*" && !type) {
      copy(at, at + 1);
      at++;
    } else {
      if (depth > 4) return null;
      const repeat = ch === "*";
      const count = repeat ? 2 : Math.max(0, Math.trunc(type!.args));
      if (count > spec.length - at - 1) return null;
      const pattern = "m".repeat(count);
      const args = tableArguments(spec, at + 1, pattern);
      if (!args) return null;
      const times = repeat ? Number(args.values[0]!.value.trim()) : 1;
      if (!Number.isInteger(times) || times < 0 || times > 50) return null;
      const body = repeat
        ? args.values[1]!.value
        : args.values.reduce(
            (text, value, i) => text.replaceAll("#" + (i + 1), value.value),
            type!.body,
          );
      const expanded = expandColumnSpec(body, types, depth + 1);
      if (!expanded) return null;
      const range = { from: at, to: args.end, derived: true };
      text += expanded.text.repeat(times);
      while (origin.length < text.length) origin.push(range);
      at = args.end;
    }
  }
  return { text, origin };
}

/** Keep column modifiers and separators as source, independently of the grid. */
export function latexTableColumns(
  written: string,
  types: ReadonlyMap<string, LatexTableColumnType> = new Map(),
): LatexTableColumn[] | null {
  const expanded = expandColumnSpec(written, types);
  if (!expanded) return null;
  const spec = expanded.text;
  const columns: LatexTableColumn[] = [];
  let prefix = 0;
  for (let at = 0; at < spec.length;) {
    const ch = spec[at]!;
    if (/\s|\|/u.test(ch)) {
      at++;
      continue;
    }
    if ([">", "<", "@", "!"].includes(ch)) {
      const modifier = arg(spec, at + 1);
      if (!modifier) return null;
      at = modifier.end;
      continue;
    }
    if (!/[A-Za-z]/u.test(ch)) return null;
    const pattern = COLUMN_ARGUMENTS.get(ch);
    const args = tableArguments(spec, at + 1, pattern ?? "?".repeat(9));
    if (!args) return null;
    const { end: to, values } = args;
    const before = spec.slice(prefix, at);
    const left = before.includes("|");
    if (columns.length) columns.at(-1)!.right = left;
    const color = /\\columncolor\s*\{([^{}]+)\}/u.exec(before)?.[1] ?? "";
    const declared = /[wW]/u.test(ch) ? values[0]!.value.trim() : "";
    let alignment: LatexTableColumn["alignment"] = "left";
    if (declared === "c" || /\\centering\b/u.test(before)) alignment = "center";
    else if (declared === "r" || /\\raggedleft\b/u.test(before)) alignment = "right";
    else if (/[cCSsDd]/u.test(ch)) alignment = "center";
    else if (/[rR]/u.test(ch)) alignment = "right";
    const first = expanded.origin[at]!,
      last = expanded.origin[to - 1]!;
    columns.push({
      from: first.from,
      to: last.to,
      kind: pattern === undefined ? "?" : ch,
      width: /[pmbwW]/u.test(ch) ? values.at(-1)!.value : "",
      background: color,
      justified:
        /[XpmbJ]/u.test(ch) &&
        !/\\(?:centering|raggedleft|raggedright|RaggedLeft|RaggedRight)\b/u.test(before),
      alignment,
      left,
      right: false,
      // An unknown letter may stand for several columns: it is not edited alone either.
      derived: first.derived || last.derived || pattern === undefined,
    });
    prefix = to;
    at = to;
  }
  if (columns.length) columns.at(-1)!.right = spec.slice(prefix).includes("|");
  return columns.length ? columns : null;
}

export type LatexTableRule = "hline" | "cline" | "toprule" | "midrule" | "bottomrule";

const SIZES = ["tiny", "scriptsize", "footnotesize", "small", "normalsize"];
const FLOAT_ENVIRONMENTS = ["table", "table*", "sidewaystable", "sidewaystable*"];
const WRAPPER_ENVIRONMENTS = signatures({
  "": [
    ...SIZES,
    "center",
    "centering",
    "indented",
    "flushleft",
    "flushright",
    "landscape",
    "ruledtabular",
    "sc",
    "widetext",
    "singlespace",
  ],
  o: [...FLOAT_ENVIRONMENTS, "threeparttable", "ThreePartTable"],
  omom: ["wraptable"],
  ooom: ["subtable", "minipage"],
  m: ["adjustbox"],
});
// Box commands leave their last argument (the grid) for the wrapper scanner.
const WRAPPER_COMMANDS = signatures({
  "": [
    ...SIZES,
    "centering",
    "raggedright",
    "raggedleft",
    "large",
    "centerline",
    "center",
    "squeezetable",
    "singlespacing",
    "begingroup",
    "endgroup",
    "selectfont",
    "normalfont",
    "bfseries",
    "mdseries",
    "itshape",
    "rmfamily",
    "sffamily",
    "ttfamily",
    "smallskip",
    "medskip",
    "bigskip",
    "noindent",
    "par",
    "hfill",
    "quad",
    "qquad",
    "makegapedcells",
    "justifying",
    "relax",
    "null",
  ],
  "*mm": ["resizebox"],
  ooom: ["parbox"],
  mo: ["scalebox"],
  om: ["rotatebox", "captionsetup", "arrayrulecolor", "color", "setcellgapes"],
  m: ["adjustbox", "sisetup", "linespread", "label", "tabletypesize"],
  mm: ["setlength", "addtolength", "fontsize"],
  "*mmm": ["rowcolors"],
  "*m": ["vspace", "hspace"],
  "*om": ["caption"],
});

/** Lengths a wrapper may set locally without printing anything. */
const TABLE_REGISTERS = new Set(
  [
    "tabcolsep tabulinesep arraycolsep arrayrulewidth doublerulesep extrarowheight",
    "heavyrulewidth lightrulewidth cmidrulewidth aboverulesep belowrulesep",
    "abovetopsep belowbottomsep abovecaptionskip belowcaptionskip",
    "LTpre LTpost LTleft LTright LTcapwidth labelsep",
  ]
    .join(" ")
    .split(" "),
);

export interface LatexTableNote {
  label: string;
  text: string;
}

/** Ranges are relative to the body of a tablenotes environment. */
export function latexTableNoteItems(body: string) {
  const markers = latexSourceCommands(body).filter((cmd) => cmd.name === "item");
  const items = markers.map((marker, i) => {
    const label = arg(body, marker.to, "[", "]");
    const start = label?.end ?? marker.to;
    const raw = body.slice(start, markers[i + 1]?.from ?? body.length);
    const from = start + raw.length - raw.trimStart().length;
    const text = raw.trim();
    return { label: label?.value.trim() ?? "", text, from, to: from + text.length };
  });
  return { before: body.slice(0, markers[0]?.from ?? body.length), items };
}

/**
 * Reads the source around a grid that only places, centers, scales, sizes or
 * spaces it, in any order, and the notes of a `threeparttable`. Returns null
 * when anything else (prose, artwork, unknown commands) sits there.
 */
export function latexTableWrapper(outside: string): { notes: LatexTableNote[] } | null {
  const notes: LatexTableNote[] = [];
  const source = outside.replace(
    /\\begin\{tablenotes\}(?:\[[^\]]*\])?([\s\S]*?)\\end\{tablenotes\}/gu,
    (_match, body: string) => {
      const { before, items } = latexTableNoteItems(body);
      for (const { label, text } of items) notes.push({ label, text });
      return before;
    },
  );
  return latexTableLayoutEnd(source) === source.length ? { notes } : null;
}

const LENGTH = String.raw`-?(?:\d+(?:\.\d*)?|\.\d+)\s*(?:pt|mm|cm|in|em|ex|bp|sp|fill?l?)`;
const ASSIGN_LENGTH = new RegExp(String.raw`^\s*=?\s*${LENGTH}(?![A-Za-z@])`, "u");
const SKIP_LENGTH = new RegExp(
  String.raw`^\s*${LENGTH}(?:\s*(?:plus|minus)\s*${LENGTH})*(?![A-Za-z@])`,
  "u",
);

/** The first byte outside the table's layout, labels and captions. */
export function latexTableLayoutEnd(source: string): number {
  let at = 0;
  while (at < source.length) {
    const end = latexTableLayoutTokenEnd(source, at);
    if (end === at) break;
    at = end;
  }
  return at;
}

/** Consume one known wrapper or spacing token. Unknown input stays with its owner. */
export function latexTableLayoutTokenEnd(source: string, start: number, inFloat = false): number {
  if (/[\s{}~]/u.test(source[start]!)) return start + 1;
  if (source[start] !== "\\") return start;
  if (source.startsWith("\\ ", start)) return start + 2;
  if (
    inFloat &&
    source.startsWith("\\item[]", start) &&
    /\\begin\{indented\}\s*$/u.test(source.slice(0, start))
  )
    return start + 7;
  const end = latexTableRowTerminator(source, start);
  if (end !== null) return end;
  let at = start;
  const command = /^\\([A-Za-z@]+)/u.exec(source.slice(at));
  if (!command) return start;
  const name = command[1]!;
  at += command[0].length;
  let pattern = WRAPPER_COMMANDS.get(name);
  if (name === "begin" || name === "end") {
    const environment = arg(source, at);
    if (!environment) return start;
    const isFigure = inFloat && /^figure\*?$/u.test(environment.value);
    if (!isFigure && !WRAPPER_ENVIRONMENTS.has(environment.value)) return start;
    at = environment.end;
    if (name === "end") return at;
    pattern = isFigure ? "o" : WRAPPER_ENVIRONMENTS.get(environment.value);
  } else if (name === "setlength" || name === "addtolength") {
    // A control sequence can be a single unbraced TeX argument.
    const register = /^\s*\\([A-Za-z@]+)/u.exec(source.slice(at));
    if (register && TABLE_REGISTERS.has(register[1]!)) {
      at += register[0].length;
      pattern = "m";
    }
  } else if (name === "renewcommand" || name === "def") {
    // Only the row height factor or column spacing, e.g. `\renewcommand{\arraystretch}{1.2}` or `\def\arraystretch{1.2}`.
    if (name === "def") {
      // Some numeric tables use ~ as a fixed-width digit spacer.
      const spacer = /^\s*~\s*\{\s*\\hphantom\s*\{\d+\}\s*\}/u.exec(source.slice(at));
      if (spacer) return at + spacer[0].length;
    }
    const target =
      /^\s*\*?\s*(?:\{\s*\\(?:arraystretch|tabcolsep)\s*\}|\\(?:arraystretch|tabcolsep)(?![A-Za-z@]))/u.exec(
        source.slice(at),
      );
    if (!target) return start;
    at += target[0].length;
    pattern = "m";
  } else if (pattern === undefined) {
    // A local assignment to a known table length such as `\tabcolsep=3pt`.
    // Any other command may print something, so the grid is not alone.
    const skip = name === "hskip" || name === "vskip";
    if (!skip && !TABLE_REGISTERS.has(name)) return start;
    const match = (skip ? SKIP_LENGTH : ASSIGN_LENGTH).exec(source.slice(at));
    return match ? at + match[0].length : start;
  }
  return tableArguments(source, at, pattern!)?.end ?? start;
}

/**
 * The `\\end{name}` that closes the environment opened at `from`, counting
 * nested environments of the same name; comments and literal code never count.
 */
function environmentEnd(masked: string, from: number, name: string): LatexSourceRange | null {
  const escaped = name.replace(/[*]/gu, "\\*");
  const pattern = new RegExp(String.raw`\\(begin|end)\s*\{${escaped}\}`, "gu");
  pattern.lastIndex = from;
  let depth = 0;
  for (let match = pattern.exec(masked); match; match = pattern.exec(masked)) {
    depth += match[1] === "begin" ? 1 : -1;
    if (depth === 0) return { from: match.index, to: match.index + match[0].length };
  }
  return null;
}

interface Enclosure {
  /** Where the enclosing element starts: its owning command, `\\begin`, or the brace. */
  from: number;
  open: number;
  kind: "group" | "env";
  name: string;
}

/** The brace groups and environments that contain `at`, outermost first. */
function enclosures(source: string, at: number): Enclosure[] | null {
  const masked = maskLatexSource(source, { literals: true });
  const stack: Enclosure[] = [];
  // The start of the command whose arguments are being read, if any.
  let owner: number | null = null;
  for (let index = 0; index < at; index++) {
    const ch = masked[index]!;
    if (/\s/u.test(ch)) continue;
    if (ch === "\\") {
      const environment = /\\(begin|end)\s*\{([^{}]*)\}/uy;
      environment.lastIndex = index;
      const env = environment.exec(masked);
      if (env) {
        if (env[1] === "begin")
          stack.push({ from: index, open: index, kind: "env", name: env[2]! });
        else {
          const top = stack.pop();
          if (top?.kind !== "env" || top.name !== env[2]) return null;
        }
        owner = null;
        index += env[0].length - 1;
        continue;
      }
      const word = /^\\(?:[A-Za-z@]+\*?|[^])/u.exec(masked.slice(index, index + 64))![0];
      owner = /^\\[A-Za-z@]/u.test(word) ? index : null;
      index += word.length - 1;
    } else if (ch === "[" && owner !== null) {
      const option = arg(masked, index, "[", "]");
      if (option && option.end <= at) index = option.end - 1;
      else owner = null;
    } else if (ch === "{") {
      stack.push({ from: owner ?? index, open: index, kind: "group", name: "" });
      owner = null;
    } else if (ch === "}") {
      const top = stack.pop();
      if (top?.kind !== "group") return null;
      // A following argument belongs to the same command.
      owner = top.from !== top.open ? top.from : null;
    } else owner = null;
  }
  return stack;
}

/**
 * Where a caption goes before or after the table at the caption's own level:
 * outside any box or group that holds the grid, inside the float. Null when
 * that level cannot be found.
 */
export function latexTableCaptionSlot(
  source: string,
  grid: { openingFrom: number; endingTo: number },
  captionAt: number | null,
): { before: number; after: number } | null {
  const around = enclosures(source, grid.openingFrom);
  if (!around) return null;
  let level = 0;
  if (captionAt === null) {
    level =
      around.findLastIndex(
        ({ name }) => name === "wraptable" || FLOAT_ENVIRONMENTS.includes(name),
      ) + 1;
    if (level === 0) return null;
  } else {
    const caption = enclosures(source, captionAt);
    if (!caption || caption.some((entry, i) => entry.open !== around[i]?.open)) return null;
    level = caption.length;
  }
  const child = around[level];
  if (!child) return { before: grid.openingFrom, after: grid.endingTo };
  const end =
    child.kind === "group"
      ? arg(source, child.open)?.end
      : environmentEnd(maskLatexSource(source, { literals: true }), child.open, child.name)?.to;
  return end === undefined ? null : { before: child.from, after: end };
}

function redefinesRowBreak(spec: string) {
  for (let at = spec.indexOf(">"); at >= 0; at = spec.indexOf(">", at + 1)) {
    const modifier = arg(spec, at + 1)?.value ?? "";
    if (
      /\\(?:centering|raggedright|raggedleft|Centering|RaggedRight|RaggedLeft|justifying)(?![A-Za-z@])/u.test(
        modifier,
      ) &&
      !/\\arraybackslash(?![A-Za-z@])/u.test(modifier)
    )
      return true;
  }
  return false;
}

/** Grid environments: whether each takes a width before its column spec. */
const GRID_ENVIRONMENTS = signatures({
  om: ["tabular", "longtable", "supertabular", "mpsupertabular"],
  omom: ["tabular*", "tabularx", "tabulary", "xltabular", "supertabular*", "mpsupertabular*"],
});

/** Cheap filter only. The reader below verifies commands, arguments and matching ends. */
export function hasTableGrid(source: string) {
  for (const match of source.matchAll(/\\begin\s*\{([a-z]+\*?)\}/gu))
    if (GRID_ENVIRONMENTS.has(match[1]!)) return true;
  return false;
}

/** Each outer grid owns exactly one matching environment, even when its
 * column settings rule out structural edits. Null denotes a broken grid.
 * Nested tabulars belong to the cells of their parent. */
export function* latexTableGrids(source: string) {
  const masked = maskLatexSource(source, { literals: true });
  let after = 0;
  for (const command of latexSourceCommands(source)) {
    if (command.from < after || command.name !== "begin") continue;
    const env = arg(source, command.to);
    if (!env) continue;
    const pattern = GRID_ENVIRONMENTS.get(env.value);
    if (!pattern) continue;
    const args = tableArguments(source, env.end, pattern);
    const end = args && environmentEnd(masked, command.from, env.value);
    if (
      !args ||
      !end ||
      end.from < args.end ||
      latexTableHasUnclosedLiteral(source.slice(args.end, end.from))
    ) {
      yield null;
      return;
    }
    after = end.to;
    yield {
      environment: env.value,
      long: env.value === "longtable" || env.value === "xltabular",
      from: args.end,
      to: end.from,
      spec: args.values.at(-1)!,
      width: args.values.at(-2)?.value ?? null,
      openingFrom: command.from,
      endingTo: end.to,
    };
  }
}

export function latexTableSourceShape(
  source: string,
  /** The document's `\newcolumntype` letters, so a defined letter counts its real columns. */
  types: ReadonlyMap<string, LatexTableColumnType> = new Map(),
) {
  const grid = latexTableGrids(source).next().value;
  if (!grid) return null;
  const columns = latexTableColumns(grid.spec.value, types);
  if (!columns) return null;
  // A column can redefine \\ as a line break. Its boundary is then
  // ambiguous to row or column editing even though we can show the table.
  if (
    redefinesRowBreak(grid.spec.value) &&
    latexTableSplit(source.slice(grid.from, grid.to), "row").some((row) =>
      source.startsWith("\\\\", grid.from + row.to),
    )
  )
    return null;
  return { ...grid, columns };
}

// TeX looks across one line end and whole comment lines, never a blank line.
const ROW_TRIVIA = /^(?:[\t ]*\r?\n)?(?:[\t ]*%[^\n]*\n)*[\t ]*/u;

/**
 * The end of the row terminator at `at`: `\\`, `\\*` or `\tabularnewline`, with
 * the star and `[length]` TeX reads after spaces, one line end and comments.
 * The option belongs to the row it ends, never to the next row's first cell.
 */
export function latexTableRowTerminator(source: string, at: number): number | null {
  const token = /^\\(?:\\|tabularnewline(?![A-Za-z@]))/u.exec(source.slice(at, at + 16));
  if (!token) return null;
  let end = at + token[0].length;
  const next = () => end + ROW_TRIVIA.exec(source.slice(end))![0].length;
  let atOption = next();
  if (source[atOption] === "*") {
    end = atOption + 1;
    atOption = next();
  }
  return source[atOption] === "[" ? (arg(source, atOption, "[", "]")?.end ?? end) : end;
}

/**
 * The end of `\verb|…|`, `\Verb|…|` or `\lstinline[…]|…|` at `at`; -1 when its
 * delimiter does not close on the same line, null when `at` starts no literal.
 */
function literalEnd(source: string, at: number): number | null {
  const command = /^\\(verb\*?|Verb\*?|lstinline)(?![A-Za-z@])/u.exec(source.slice(at, at + 12));
  if (!command) return null;
  let start = at + command[0].length;
  if (command[1] === "lstinline") start = arg(source, start, "[", "]")?.end ?? start;
  const open = source[start];
  if (!open || /\s/u.test(open)) return -1;
  const close = open === "{" && command[1] === "lstinline" ? "}" : open;
  for (let index = start + 1; index < source.length; index++) {
    if (source[index] === "\n" || source[index] === "\r") return -1;
    if (source[index] === close) return index + 1;
  }
  return -1;
}

/** Literal code such as `\verb` that does not close on its line: TeX reads it differently. */
export function latexTableHasUnclosedLiteral(source: string): boolean {
  for (let at = source.indexOf("\\"); at >= 0; at = source.indexOf("\\", at + 2)) {
    if (literalEnd(source, at) === -1) return true;
  }
  return false;
}

/** A cell holding literal code shows its source and is never an editable field. */
export function latexTableHasLiteral(source: string): boolean {
  return /\\(?:verb|Verb|lstinline)(?![A-Za-z@])/u.test(source);
}

/**
 * `\multirow[vpos]{rows}[struts]{width}[move]{text}` starting at `at`. A
 * negative row count spans upward from the row that holds the text.
 */
export function latexTableMultirowBody(source: string, at: number) {
  if (!/^\\multirow(?![A-Za-z@])/u.test(source.slice(at, at + 10))) return null;
  const args = tableArguments(source, at + "\\multirow".length, "omomom");
  if (!args) return null;
  const [rows, , body] = args.values;
  const count = Number(rows!.value.trim());
  if (!body || !Number.isFinite(count) || count === 0 || Math.abs(count) > 1000) return null;
  return { rows: count, from: body.from, to: body.to, end: body.end };
}

// Fractional counts position text but do not prove a whole-number cell span.
export function latexTableMultirow(source: string, at: number) {
  const span = latexTableMultirowBody(source, at);
  return span && Number.isInteger(span.rows) ? span : null;
}

const NOALIGN_SPACE = new RegExp(
  String.raw`^\s*(?:(?:\\(?:smallskip|medskip|bigskip|relax)(?![A-Za-z@])|\\vskip\s*${LENGTH}(?:\s*(?:plus|minus)\s*${LENGTH})*|\\vspace\*?\s*\{\s*${LENGTH}\s*\})\s*)*$`,
  "u",
);

export type LatexTableRowRule =
  | { kind: "full"; rule: LatexTableRule; width?: string }
  | { kind: "partial"; rule: LatexTableRule; first: number; last: number; width?: string }
  | { kind: "columns"; rule: LatexTableRule; covered: boolean[] }
  | { kind: "rowcolor" | "arrayrulecolor"; color: string };

/** Which columns an `\hhline` draws over: `-` and `=` draw, `~` skips, the rest sit between columns. */
function hhlineColumns(spec: string) {
  let expanded = spec.replace(/\s+/gu, "");
  for (let pass = 0; expanded.includes("*") && pass < 8; pass++)
    expanded = expanded.replace(/\*\{(\d+)\}\{([^{}*]*)\}/gu, (_, n: string, body: string) =>
      body.repeat(Math.min(Number(n), 64)),
    );
  if (!/^[-=~|:#tb]*$/u.test(expanded)) return null;
  return [...expanded].filter((char) => "-=~".includes(char)).map((char) => char !== "~");
}

const ROW_PREFIX = signatures({
  "": ["hline", "morecmidrules"],
  o: ["toprule", "midrule", "bottomrule", "addlinespace"],
  m: ["cline", "hhline", "noalign"],
  otm: ["cmidrule"],
  mmm: ["specialrule"],
  om: ["arrayrulecolor"],
  omoo: ["rowcolor"],
});

/**
 * Rules, spacing and row colors TeX reads before a row's first cell. Their
 * source stays as written; `rules` only describes how the row is drawn.
 */
export function latexTableRowPrefix(
  source: string,
  from: number,
  to = source.length,
): { end: number; rules: LatexTableRowRule[] } | null {
  const rules: LatexTableRowRule[] = [];
  let at = from;
  for (;;) {
    at += /^(?:\s|%[^\r\n]*(?:\r?\n|$))*/u.exec(source.slice(at, to))![0].length;
    const token = /^\\([A-Za-z@]+)/u.exec(source.slice(at, to));
    const name = token?.[1];
    const pattern = name && ROW_PREFIX.get(name);
    if (!name || pattern === undefined) return { end: at, rules };
    const args = tableArguments(source, at + name.length + 1, pattern, to);
    if (!args) return null;
    at = args.end;
    const value = args.values[0]?.value ?? "";
    const width = args.option === undefined ? {} : { width: args.option };
    if (name === "hline" || name === "toprule" || name === "midrule" || name === "bottomrule")
      rules.push({ kind: "full", rule: name, ...width });
    else if (name === "cline" || name === "cmidrule") {
      const columns = /^\s*(\d+)\s*-\s*(\d+)\s*$/u.exec(value);
      if (!columns) return null;
      rules.push({
        kind: "partial",
        rule: "cline",
        first: Number(columns[1]) - 1,
        last: Number(columns[2]) - 1,
        ...width,
      });
    } else if (name === "specialrule") rules.push({ kind: "full", rule: "midrule", width: value });
    else if (name === "hhline") {
      const covered = hhlineColumns(value);
      if (!covered) return null;
      rules.push({ kind: "columns", rule: "hline", covered });
    } else if (name === "noalign" && !NOALIGN_SPACE.test(maskLatexSource(value))) return null;
    else if (name === "rowcolor" || name === "arrayrulecolor")
      rules.push({ kind: name, color: value });
  }
}

export interface LatexTableSlice extends LatexSourceRange {
  /** The end of the separator or row terminator (with its option), or `to` for the last slice. */
  next: number;
}

/**
 * Splits table source at top-level cell separators or row terminators. `\&` is
 * text; groups, maths, nested environments, comments and literal code such as
 * `\verb|A&B|` never split.
 */
export function latexTableSplit(
  source: string,
  separator: "&" | "row",
  offset = 0,
): LatexTableSlice[] {
  const ranges: LatexTableSlice[] = [];
  let start = 0,
    depth = 0,
    env = 0;
  let math: string | null = null;
  const top = () => !depth && !env && math === null;
  for (let at = 0; at < source.length; at++) {
    const ch = source[at];
    if (ch === "%") {
      const end = source.indexOf("\n", at);
      if (end < 0) break;
      at = end;
    } else if (ch === "$") math = math === "$" ? null : (math ?? "$");
    else if (ch === "{") depth++;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    else if (ch === "&" && separator === "&" && top()) {
      ranges.push({ from: start + offset, to: at + offset, next: at + 1 + offset });
      start = at + 1;
    } else if (ch === "\\") {
      const literal = literalEnd(source, at);
      if (literal !== null) {
        const line = source.slice(at).search(/[\r\n]/u);
        at = (literal >= 0 ? literal : line < 0 ? source.length : at + line) - 1;
        continue;
      }
      const terminator = separator === "row" && top() ? latexTableRowTerminator(source, at) : null;
      if (terminator !== null) {
        ranges.push({ from: start + offset, to: at + offset, next: terminator + offset });
        at = terminator - 1;
        start = terminator;
        continue;
      }
      if (source.startsWith("\\(", at) || source.startsWith("\\)", at))
        math = source[at + 1] === "(" ? "paren" : null;
      const token = /^\\(begin|end)\{/u.exec(source.slice(at, at + 7));
      if (token && !depth) env = Math.max(0, env + (token[1] === "begin" ? 1 : -1));
      const word = /^\\[A-Za-z@]+/u.exec(source.slice(at, at + 64));
      at += word ? word[0].length - 1 : 1;
    }
  }
  ranges.push({ from: start + offset, to: source.length + offset, next: source.length + offset });
  return ranges;
}

/**
 * A cell's text without the spaces and comments around it. Comments are found
 * the way TeX reads them: `\\%` is text, and `%` inside `\\verb` is code.
 */
function cellCore(source: string, cell: LatexSourceRange): LatexSourceRange {
  const body = source.slice(cell.from, cell.to);
  const tokens = /%[^\n]*|\\[^]?|\S/gu;
  let first: number | null = null,
    last = cell.from;
  for (let match = tokens.exec(body); match; match = tokens.exec(body)) {
    if (match[0].startsWith("%")) continue;
    const at = cell.from + match.index;
    first ??= at;
    if (match[0].startsWith("\\")) {
      const end = literalEnd(source, at);
      if (end && end > 0) tokens.lastIndex = end - cell.from;
    }
    last = Math.min(cell.from + tokens.lastIndex, cell.to);
  }
  return first === null ? { from: cell.from, to: cell.from } : { from: first, to: last };
}

/** Re-read after structural edits, independently of the ranges used to write them. */
function readGrid(source: string) {
  const shape = latexTableSourceShape(source);
  const grid = shape && tableRows(source, shape);
  return grid ? gridText(source, grid.rows) : null;
}

function gridText(source: string, rows: TableRow[]) {
  return rows.map((row) => ({
    cells: row.cells.map((cell) => {
      const { from, to } = cellCore(source, cell);
      return source.slice(from, to);
    }),
    end: source.slice(row.to, row.next),
  }));
}

/** Cells whose source Visual shows rather than edits: literal code and comments. */
function defaultLocked(cell: string) {
  if (latexTableHasLiteral(cell)) return true;
  // Each escape consumes the following character, including another backslash.
  return /%/u.test(cell.replace(/\\[^]/gu, ""));
}

export interface LatexTableBounds {
  firstRow: number;
  lastRow: number;
  firstColumn: number;
  lastColumn: number;
}
export type { LatexTableAction } from "./objects";

type Shape = NonNullable<ReturnType<typeof latexTableSourceShape>>;
interface TableRow extends LatexTableSlice {
  contentFrom: number;
  band: number;
  bandEnd: number;
  cells: LatexTableSlice[];
}

function tableRows(source: string, shape: Shape) {
  const parts = shape.long ? longTableSections(source, shape.from, shape.to) : null;
  if (shape.long && !parts) return null;
  const first = parts?.sections.get("firsthead") ?? parts?.sections.get("head");
  const bands = first ? [first, { from: parts!.bodyFrom, to: shape.to }] : [shape];
  const rows: TableRow[] = [];
  for (const [band, { from, to }] of bands.entries()) {
    for (const range of latexTableSplit(source.slice(from, to), "row", from)) {
      const prefix = latexTableRowPrefix(source, range.from, range.to);
      if (!prefix) return null;
      const start = prefix.end;
      // A longtable caption owns its own alignment row.
      if (source.startsWith("\\caption", start)) continue;
      const body = source.slice(start, range.to);
      if (range.to === to && !body.trim()) continue;
      rows.push({
        ...range,
        contentFrom: start,
        band,
        bandEnd: to,
        cells: latexTableSplit(body, "&", start),
      });
    }
  }
  return { parts, rows };
}

/** Resolve command availability and the physical row boundaries together. */
export function latexTableEditGrid(
  source: string,
  types?: ReadonlyMap<string, LatexTableColumnType>,
) {
  const shape = latexTableSourceShape(source, types);
  if (!shape) return null;
  const grid = tableRows(source, shape);
  return grid && { rows: grid.rows, structural: structuralGrid(source, shape, grid.rows) };
}

function structuralGrid(source: string, shape: Shape, rows: TableRow[]) {
  if (
    /\\(?:multirow|multicolumn|rowcolor|endfirsthead|endhead|endfoot|endlastfoot)\b/u.test(
      source.slice(shape.from, shape.to),
    )
  )
    return false;
  for (const row of rows) {
    if (row.cells.length !== shape.columns.length) return false;
    for (const { from, to } of row.cells)
      if (/^\s*\\(?:input|include)\b/u.test(source.slice(from, to))) return false;
  }
  return rows.length > 0;
}

/** Resolve each written cell once, retaining the outer range and its editable body. */
function tableCell(source: string, cell: LatexSourceRange, row: number, column: number) {
  let from = cell.from + /^\s*/u.exec(source.slice(cell.from, cell.to))![0].length;
  let to = cell.to - /\s*$/u.exec(source.slice(from, cell.to))![0].length;
  let colSpan = 1;
  if (source.startsWith("\\multicolumn", from)) {
    const args = tableArguments(source, from + "\\multicolumn".length, "mmm");
    if (!args || args.end !== to || !/^\s*\d+\s*$/u.test(args.values[0]!.value)) return null;
    colSpan = Number(args.values[0]!.value);
    const body = args.values[2]!;
    from = body.from + /^\s*/u.exec(body.value)![0].length;
    to = body.to - /\s*$/u.exec(body.value)![0].length;
  }
  const span = latexTableMultirow(source, from);
  // Upward spans are visible but cannot be regrouped.
  if (span && (span.end !== to || span.rows < 0)) return null;
  return { ...cell, row, column, colSpan, rowSpan: span?.rows ?? 1, body: span ?? { from, to } };
}

/** Owned-range operations retain every unrelated cell, caption, option and comment. */
export function editLatexTable(
  source: string,
  bounds: LatexTableBounds,
  action: LatexTableAction,
  /** Cells Visual shows as source: formatting and merging never rewrite them. */
  options: {
    locked?: (cell: string, row: number, column: number) => boolean;
    types?: ReadonlyMap<string, LatexTableColumnType>;
  } = {},
): { source: string } | { error: string } {
  const shape = latexTableSourceShape(source, options.types);
  const fail = (error: string) => ({ error });
  if (!shape) return fail("This column specification needs a Source edit.");
  const { columns } = shape;
  const { firstRow, lastRow, firstColumn, lastColumn } = bounds;
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lineAfter = (at: number) => /^[\t ]*(?:%[^\r\n]*)?(\r?\n)/u.exec(source.slice(at));
  const text = ({ from, to }: LatexSourceRange) => source.slice(from, to);
  const patches: (LatexSourceRange & { value: string })[] = [];
  const replace = ({ from, to }: LatexSourceRange, value: string) =>
    patches.push({ from, to, value });
  const insert = (at: number, value: string) => replace({ from: at, to: at }, value);
  const swap = (a: LatexSourceRange, b: LatexSourceRange) => {
    replace(a, text(b));
    replace(b, text(a));
  };
  if (action.kind === "rule-color") {
    if (action.color && !latexColorCss(action.color))
      return fail("Choose a document color or a color mixture.");
    for (const command of latexSourceCommands(source))
      if (
        command.name === "arrayrulecolor" &&
        command.from >= shape.from &&
        command.from < shape.to
      ) {
        const color = arg(source, command.to);
        if (!color) return fail("This rule color has custom arguments. Edit it in Source.");
        patches.push({ from: command.from, to: color.end, value: "" });
      }
    if (action.color) {
      const parts = shape.long ? longTableSections(source, shape.from, shape.to) : null;
      const bands = parts?.sections.size ? parts.sections.values() : [shape];
      const starts = new Set<number>();
      for (const band of bands) {
        const caption = latexSourceCommands(text(band)).find(
          (c) => c.name === "caption" && c.depth === 0,
        );
        const title = caption && tableArguments(source, band.from + caption.to, "om");
        const separator = title ? source.indexOf("\\\\", title.end) : -1;
        const end = separator < 0 ? null : latexTableRowTerminator(source, separator);
        starts.add(end !== null && end <= band.to ? end : band.from);
      }
      for (const at of starts) insert(at, `\n\\arrayrulecolor{${action.color}}\n`);
    }
    const next = patchLatexSource(source, patches);
    return next === null ? fail("The table color ranges overlap.") : { source: next };
  }
  if (action.kind === "placement") {
    if (!/^[htbpH!]+$/u.test(action.value)) return fail("Choose a valid float placement.");
    const opening = /(\\begin\{table\*?\})(?:\[[^\]]*\])?/u;
    if (!opening.test(source)) return fail("This table is not a float.");
    return { source: source.replace(opening, `$1[${action.value}]`) };
  }
  if (action.kind === "caption-position") {
    if (shape.long) return fail("Multipage captions belong to the first header.");
    const top = latexSourceCommands(source).filter((c) => c.depth === 0);
    const caption = top.find((c) => c.name === "caption");
    if (!caption) return fail("Add a caption on the page first.");
    const title = tableArguments(source, caption.to, "om");
    if (!title) return fail("This caption needs a Source edit.");
    let to = title.end;
    // The label travels with the caption that sets its number, across comments too.
    const labelCommand = /^(?:\s|%[^\r\n]*)*\\label/u.exec(source.slice(to));
    if (labelCommand) to = arg(source, to + labelCommand[0].length)?.end ?? to;
    const slot = latexTableCaptionSlot(source, shape, caption.from);
    if (
      !slot ||
      top.some(
        (c) => c.name === "label" && c.from >= to && (c.from < shape.from || c.from >= shape.to),
      )
    )
      return fail("This caption needs a Source edit.");
    const at = action.position === "above" ? slot.before : slot.after;
    const next = patchLatexSource(source, [
      { from: caption.from, to, value: "" },
      { from: at, to: at, value: `${eol}${source.slice(caption.from, to)}${eol}` },
    ]);
    return next === null ? fail("The caption overlaps the table.") : { source: next };
  }
  if (action.kind === "column") {
    const column = columns[firstColumn];
    if (!column) return fail("Choose a column first.");
    if (column.derived || !/^[lcrXpmb]$/u.test(column.kind))
      return fail("This column's type is defined in the document. Change it in Source.");
    if (action.wrapping === "flexible" && shape.environment !== "tabularx")
      return fail("Flexible columns need a Fit page table.");
    if (
      action.wrapping === "fixed" &&
      (!(parseFloat(action.width) > 0) ||
        !/^(?:\d+(?:\.\d+)?|\.\d+)(?:mm|cm|in|pt|em|\\linewidth)$/u.test(action.width.trim()))
    )
      return fail("Use a positive width such as 30mm or 0.3\\linewidth.");
    const [letter, prefix] =
      action.alignment === "center"
        ? ["c", "\\centering"]
        : action.alignment === "right"
          ? ["r", "\\raggedleft"]
          : ["l", "\\raggedright"];
    const value =
      action.wrapping === "natural"
        ? letter
        : `>{${prefix}\\arraybackslash}${action.wrapping === "flexible" ? "X" : `p{${action.width.trim()}}`}`;
    // Remove only our known alignment modifier; retain colors and custom modifiers.
    let from = shape.spec.from + column.from;
    const before = source.slice(shape.spec.from, from);
    const alignment = />\{\\(?:centering|raggedleft|raggedright)\\arraybackslash\}\s*$/u.exec(
      before,
    );
    if (alignment) from -= alignment[0].length;
    return { source: source.slice(0, from) + value + source.slice(shape.spec.from + column.to) };
  }
  const grid = tableRows(source, shape);
  if (!grid?.rows.length) return fail("This table's row source could not be resolved.");
  const { rows, parts } = grid;
  if (action.kind === "repeat-header" || action.kind === "continuation") {
    if (!parts) return fail("Convert the table to multipage before adding repeated bands.");
    if (action.kind === "continuation") {
      if (/[\\{}%#$&_^~]/u.test(action.text)) return fail("Use plain continuation text.");
      const foot = parts.sections.get("foot");
      const value = action.text
        ? `\n\\multicolumn{${columns.length}}{r}{${action.text}}\\\\\n`
        : "\n";
      if (foot) return { source: source.slice(0, foot.from) + value + source.slice(foot.to) };
      const last = parts.sections.get("lastfoot");
      const at = last?.from ?? parts.bodyFrom;
      return { source: source.slice(0, at) + value + "\\endfoot\n" + source.slice(at) };
    }
    if (
      !Number.isInteger(action.rows) ||
      action.rows < 1 ||
      action.rows > Math.min(rows.length, 10)
    )
      return fail("Choose an existing header row count between one and ten.");
    const last = rows[action.rows - 1]!;
    const head = parts.sections.get("head");
    if (parts.sections.size) {
      if (!parts.sections.has("firsthead") || !head)
        return fail(
          "This imported table has custom bands. Edit their contents directly or in Source.",
        );
      if (last.band !== 0) return fail("Choose rows from the first header only.");
    }
    if (last.next === last.to) return fail("The header needs a terminating row break.");
    if (head) {
      // Copy the whole row ending and retain the spacing before the marker.
      const value = source.slice(rows[0]!.from, last.next) + /\s*$/u.exec(text(head))![0];
      return { source: source.slice(0, head.from) + value + source.slice(head.to) };
    }
    const lineEnd = lineAfter(last.next);
    const newline = lineEnd?.[1] ?? eol;
    const header = source.slice(rows[0]!.from, last.next).replace(/^\s+/u, "");
    const bands = `\\endfirsthead${newline}${header}${newline}\\endhead${newline}`;
    const at = last.next + (lineEnd?.[0].length ?? 0);
    return { source: source.slice(0, at) + (lineEnd ? "" : newline) + bands + source.slice(at) };
  }
  if (
    firstRow < 0 ||
    lastRow < firstRow ||
    lastRow >= rows.length ||
    firstColumn < 0 ||
    lastColumn < firstColumn ||
    lastColumn >= columns.length
  )
    return fail("Select cells inside this table.");
  const unsupported =
    "This table has unsupported row structure. Keep its exact structure in Source.";
  type Cell = NonNullable<ReturnType<typeof tableCell>>;
  const cells: Cell[] = [];
  for (const [r, row] of rows.entries()) {
    let column = 0;
    for (const range of row.cells) {
      const cell = tableCell(source, range, r, column);
      if (!cell) return fail(unsupported);
      column += cell.colSpan;
      cells.push(cell);
    }
    if (column !== columns.length) return fail(unsupported);
  }
  const inRows = (r: number) => r >= firstRow && r <= lastRow;
  const intersects = (cell: Cell) =>
    cell.column <= lastColumn && cell.column + cell.colSpan > firstColumn;
  const locked = (cell: Cell) =>
    defaultLocked(text(cell)) || options.locked?.(text(cell), cell.row, cell.column) === true;
  if (action.kind === "row" || action.kind === "column-structure") {
    if (!structuralGrid(source, shape, rows))
      return fail("Split spans or edit custom table bands before reordering its grid.");
    const { operation } = action;
    const byRow = action.kind === "row";
    const index = byRow ? firstRow : firstColumn;
    const other = index + (operation === "previous" ? -1 : operation === "next" ? 1 : 0);
    const adding = operation.startsWith("insert");
    const before = operation === "insert-before";
    // Predict the resulting row texts and endings alongside each source rewrite.
    const expected = gridText(source, rows);
    // Comments in spacing stay in their slots. The caller still sees the entire cell.
    const blocked = (r: number, c: number) => {
      const cell = rows[r]?.cells[c];
      return (
        cell &&
        (defaultLocked(expected[r]!.cells[c]!) || options.locked?.(text(cell), r, c) === true)
      );
    };
    if (
      !adding &&
      (byRow
        ? [index, other].some((r) => rows[r]?.cells.some((_, c) => blocked(r, c)))
        : rows.some((_, r) => blocked(r, index) || blocked(r, other)))
    )
      return fail("Cells shown as source cannot be moved or deleted. Change them in Source.");
    if (byRow) {
      const row = rows[index]!;
      const lineStart = source.lastIndexOf("\n", row.contentFrom - 1) + 1;
      const ownLine = /^[\t ]*$/u.test(source.slice(lineStart, row.contentFrom));
      const indent = ownLine ? source.slice(lineStart, row.contentFrom) : "";
      const terminated = row.next > row.to;
      // The rest of the terminator's line: spaces, a comment and the line end.
      const lineEnd = terminated ? lineAfter(row.next) : null;
      if (adding) {
        const bare = " & ".repeat(columns.length - 1);
        const empty = bare + "\\\\";
        const added = { cells: columns.map(() => ""), end: "\\\\" };
        if (before) insert(row.contentFrom, empty + eol + indent);
        else if (lineEnd) insert(row.next + lineEnd[0].length, indent + empty + eol);
        else if (terminated) insert(row.next, eol + indent + empty);
        else {
          // A single empty column needs a break to hold the row.
          const at = row.contentFrom + source.slice(row.contentFrom, row.to).trimEnd().length;
          if (columns.length > 1) added.end = "";
          expected[index]!.end = "\\\\";
          insert(at, "\\\\" + eol + indent + bare + added.end);
        }
        expected.splice(before ? index : index + 1, 0, added);
      } else if (operation === "delete") {
        if (rows.length <= 1) return fail("Keep at least one row.");
        const whole = ownLine && lineEnd && /^[\t ]*\r?\n$/u.test(lineEnd[0]);
        replace(
          {
            from: whole ? lineStart : row.contentFrom,
            to: whole ? row.next + lineEnd[0].length : row.next,
          },
          "",
        );
        expected.splice(index, 1);
      } else {
        const target = rows[other];
        if (!target || target.band !== row.band)
          return fail("This row cannot move beyond its table band.");
        const comment = (own: TableRow) =>
          own.next > own.to ? (/^[\t ]*%[^\r\n]*/u.exec(source.slice(own.next))?.[0] ?? "") : "";
        const withBreaks = terminated && target.next > target.to;
        if (!withBreaks && (comment(row) || comment(target))) return fail(unsupported);
        const extent = (own: TableRow) => ({
          from: own.contentFrom,
          to: withBreaks ? own.next + comment(own).length : own.to,
        });
        swap(extent(row), extent(target));
        const a = expected[index]!,
          b = expected[other]!;
        if (withBreaks) [expected[index], expected[other]] = [b, a];
        else [a.cells, b.cells] = [b.cells, a.cells];
      }
    } else {
      if (columns.some((column) => column.derived))
        return fail(
          "This column specification has custom modifiers. Its content and widths remain editable.",
        );
      // A column's `>{…}` and `<{…}` decorations belong to it; `@{…}`, `!{…}` and
      // rules stay between columns.
      const spec = shape.spec.value;
      const extent = (index: number) => {
        const own = columns[index]!;
        let from = own.from;
        for (let at = columns[index - 1]?.to ?? 0, start: number | null = null; at < own.from;) {
          if (/[\s|]/u.test(spec[at]!)) at++;
          else {
            if (spec[at] === ">") start ??= at;
            else start = null;
            at = arg(spec, at + 1)?.end ?? own.from;
          }
          if (at >= own.from && start !== null) from = start;
        }
        let to = own.to;
        for (;;) {
          const gap = /^\s*/u.exec(spec.slice(to))![0].length;
          const after = spec[to + gap] === "<" ? arg(spec, to + gap + 1) : null;
          if (!after) break;
          to = after.end;
        }
        return { from: shape.spec.from + from, to: shape.spec.from + to };
      };
      const column = extent(index);
      if (adding) insert(before ? column.from : column.to, "l");
      else if (operation === "delete") {
        if (columns.length <= 1) return fail("Keep at least one column.");
        replace(column, "");
      } else {
        if (!columns[other]) return fail("This column is already at the table edge.");
        swap(column, extent(other));
      }
      for (const [r, row] of rows.entries()) {
        const own = row.cells[index]!;
        const cell = cellCore(source, own);
        const values = expected[r]!.cells;
        if (adding) {
          insert(before ? cell.from : cell.to, before ? "& " : " & ");
          values.splice(before ? index : index + 1, 0, "");
        } else if (operation === "delete") {
          // Take one separator with its adjacent spaces, leaving neighbouring comments.
          if (index > 0 && source[own.from - 1] === "&")
            cell.from = own.from - 1 - /[ \t]*$/u.exec(source.slice(0, own.from - 1))![0].length;
          else if (source[own.to] === "&")
            cell.to = own.to + 1 + /^[ \t]*/u.exec(source.slice(own.to + 1))![0].length;
          replace(cell, "");
          values.splice(index, 1);
        } else {
          swap(cell, cellCore(source, row.cells[other]!));
          [values[index], values[other]] = [values[other]!, values[index]!];
        }
      }
      if (/\\(?:cline|cmidrule|hhline)\b/u.test(source.slice(shape.from, shape.to)))
        return fail("Remove partial rules before changing the column order or count.");
    }
    const next = patchLatexSource(source, patches);
    if (next === null) return fail("The selected ranges overlap.");
    // A bracket or star exposed by the move can become part of the preceding row break.
    // Both grids must still parse without custom column definitions.
    if (
      (options.types?.size && !latexTableSourceShape(source)) ||
      JSON.stringify(readGrid(next)) !== JSON.stringify(expected)
    )
      return fail("LaTeX would read the table differently after this change. Edit it in Source.");
    return { source: next };
  }
  if (action.kind === "background" || action.kind === "foreground" || action.kind === "stripes") {
    const stripe = action.kind === "stripes";
    if (
      (stripe ? [action.first, action.second] : [action.color]).some(
        (color) => color && !latexColorCss(color),
      )
    )
      return fail("Choose a document color or a mixture such as blue!10.");
    if (
      stripe &&
      (!Number.isInteger(action.startRow) || action.startRow < 0 || action.startRow >= rows.length)
    )
      return fail("Choose a starting row inside the table.");
    if (stripe && cells.some((cell) => cell.rowSpan > 1))
      return fail("Set colors on merged rows individually.");
    for (const cell of cells) {
      const r = cell.row;
      if (stripe) {
        if (r < action.startRow) continue;
      } else {
        if ((action.scope === "row" || action.scope === "cell") && !inRows(r)) continue;
        if ((action.scope === "column" || action.scope === "cell") && !intersects(cell)) continue;
      }
      const color = stripe
        ? (r - action.startRow) % 2 === 0
          ? action.first
          : action.second
        : action.color;
      let body = text(cell.body);
      if (locked(cell))
        return fail("Cells shown as source keep their formatting. Change them in Source.");
      const prefix = /^\s*/u.exec(body)![0],
        suffix = /\s*$/u.exec(body)![0];
      body = body.trim();
      if (action.kind === "background" || stripe) {
        body = body.replace(/^\\cellcolor\{[^{}]*\}\s*/u, "");
        if (color) body = `\\cellcolor{${color}}${body}`;
      } else {
        const background = /^\\cellcolor\{[^{}]*\}\s*/u.exec(body)?.[0] ?? "";
        body = body.slice(background.length);
        const colorCommand = /^\\textcolor\{[^{}]*\}/u.exec(body);
        const text = colorCommand && arg(body, colorCommand[0].length);
        if (text?.end === body.length) body = text.value;
        if (color) body = `\\textcolor{${color}}{${body}}`;
        body = background + body;
      }
      replace(cell.body, prefix + body + suffix);
    }
  } else if (action.kind === "rule") {
    const row = action.edge === "above" ? firstRow : lastRow + 1;
    const last = rows[lastRow]!;
    const nextRow = rows[row];
    const atBandEnd = action.edge === "below" && (!nextRow || nextRow.band !== last.band);
    const terminated = last.next > last.to;
    const from = atBandEnd ? last.next : nextRow!.from;
    const to = atBandEnd ? last.bandEnd : nextRow!.contentFrom;
    const old = source.slice(from, to);
    // Rules whose columns or geometry this control does not rewrite stay in Source.
    if (/\\(?:cmidrule|hhline|specialrule|morecmidrules)\b/u.test(old))
      return fail("This rule has custom columns or widths. Change it in Source.");
    const coverage = Array.from({ length: columns.length }, () => false);
    for (const match of old.matchAll(
      /\\(hline|toprule|midrule|bottomrule)\b|\\cline\{(\d+)-(\d+)\}/gu,
    )) {
      const start = match[1] ? 0 : Number(match[2]) - 1,
        end = match[1] ? columns.length : Number(match[3]);
      for (let c = start; c < end; c++) coverage[c] = true;
    }
    if (action.enabled && coverage.slice(firstColumn, lastColumn + 1).every(Boolean))
      return { source };
    for (let c = firstColumn; c <= lastColumn; c++) coverage[c] = action.enabled;
    const clean = old.replace(
      /(?:\\hline\b|\\(?:toprule|midrule|bottomrule)\b(?:\s*\[[^\]]*\])?|\\cline\{\d+-\d+\})[\t ]*(?:\r?\n)?/gu,
      "",
    );
    let rules = "";
    for (let c = 0; c < coverage.length; c++)
      if (coverage[c]) {
        const first = c;
        while (coverage[c + 1]) c++;
        rules += `\\cline{${first + 1}-${c + 1}}`;
      }
    const value =
      (atBandEnd && !terminated && rules ? "\\\\" : "") + clean + rules + (rules ? "\n" : "");
    patches.push({ from, to, value });
  } else if (action.kind === "merge") {
    if (rows[firstRow]!.band !== rows[lastRow]!.band)
      return fail("A merged cell must stay within one table band.");
    const overlapping = cells.filter(intersects);
    if (overlapping.some((cell) => inRows(cell.row) && cell.colSpan > 1))
      return fail("Split existing column spans before merging this selection.");
    if (
      overlapping.some(
        (cell) => cell.rowSpan > 1 && cell.row <= lastRow && cell.row + cell.rowSpan > firstRow,
      )
    )
      return fail("Split existing row spans before merging this selection.");
    if (firstColumn === lastColumn && firstRow === lastRow)
      return fail("Select two or more adjacent cells first.");
    const selected = cells.filter(
      (cell) => inRows(cell.row) && cell.column >= firstColumn && cell.column <= lastColumn,
    );
    if (selected.some(locked))
      return fail("Cells shown as source cannot be merged. Change them in Source.");
    const contents = selected.map((cell) => text(cell).trim()).filter(Boolean);
    if (contents.some((text) => /\\(?:multirow|multicolumn)\b/u.test(text)))
      return fail("Split existing spans before merging again.");
    const backgrounds = new Set(
      contents.map((text) => /^\\cellcolor\{([^{}]+)\}/u.exec(text)?.[1] ?? ""),
    );
    if (backgrounds.size > 1)
      return fail("Set the same background on the selected cells before merging them.");
    const background = [...backgrounds][0];
    let body =
      (background ? `\\cellcolor{${background}}` : "") +
      contents.map((text) => text.replace(/^\\cellcolor\{[^{}]+\}/u, "")).join(" ");
    const height = lastRow - firstRow + 1;
    if (height > 1) body = `\\multirow{${height}}{*}{${body}}`;
    const left = columns[firstColumn]!.left ? "|" : "",
      right = columns[lastColumn]!.right ? "|" : "";
    const width = lastColumn - firstColumn + 1;
    if (width > 1) body = `\\multicolumn{${width}}{${left}c${right}}{${body}}`;
    // Each selected row contributes one contiguous range, including its separators.
    const ranges = new Map<number, LatexSourceRange>();
    for (const { row, from, to } of selected)
      ranges.set(row, { from: ranges.get(row)?.from ?? from, to });
    for (const [r, range] of ranges) {
      replace(range, r === firstRow ? body : " & ".repeat(width - 1));
      if (r === firstRow) continue;
      const row = rows[r]!;
      const rules = source.slice(row.from, row.contentFrom);
      if (/\\(?:hline|midrule|cline)\b/u.test(rules)) {
        const outside =
          (firstColumn ? `\\cline{1-${firstColumn}}` : "") +
          (lastColumn < columns.length - 1 ? `\\cline{${lastColumn + 2}-${columns.length}}` : "");
        patches.push({
          from: row.from,
          to: row.contentFrom,
          value: rules.replace(/\\(?:hline|midrule)\b|\\cline\{\d+-\d+\}/gu, "") + outside,
        });
      }
    }
  } else if (action.kind === "split") {
    const cell = cells.find(
      (cell) =>
        cell.row === firstRow &&
        cell.column <= firstColumn &&
        cell.column + cell.colSpan > firstColumn,
    );
    if (!cell || (cell.colSpan === 1 && cell.rowSpan === 1))
      return fail("Choose a merged cell to split.");
    replace(cell, text(cell.body) + " & ".repeat(cell.colSpan - 1));
  } else if (action.kind === "multipage") {
    if (shape.environment !== "tabular")
      return fail(
        "Convert a Fit content table to multipage first; flexible columns need fixed widths.",
      );
    let next = source
      .slice(shape.openingFrom, shape.endingTo)
      .replace(/\\begin\{tabular\}/u, "\\begin{longtable}")
      .replace(/\\end\{tabular\}$/u, "\\end{longtable}");
    const outside = source.slice(0, shape.openingFrom) + source.slice(shape.endingTo);
    const caption =
      /\\caption(?:\[[^\]]*\])?\{[^{}]*\}(?:\s*\\label\{[^{}]*\})?/u.exec(outside)?.[0] ?? "";
    if (
      outside
        .replace(/\\begin\{table\}(?:\[[^\]]*\])?|\\end\{table\}|\\centering/gu, "")
        .replace(caption, "")
        .trim()
    )
      return fail("This float contains additional source. Keep its structure in Source.");
    if (caption) {
      const converted = latexTableSourceShape(next)!;
      next = next.slice(0, converted.from) + `\n${caption}\\\\\n` + next.slice(converted.from);
    }
    return { source: next };
  }
  const next = patchLatexSource(source, patches);
  if (next === null) return fail("The selected ranges overlap.");
  return { source: next };
}
