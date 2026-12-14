import {
  latexSourceArgument as arg,
  latexSourceCommands,
  maskLatexSource,
  patchLatexSource,
  type LatexSourceRange,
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
    const count = arg(preamble, name.end, "[", "]");
    const body = arg(preamble, count?.end ?? name.end);
    if (!body) continue;
    types.set(name.value.trim(), {
      args: Math.min(9, Number(count?.value.trim() || "0") || 0),
      body: body.value,
    });
  }
  return types;
}

const BUILTIN_COLUMNS: Record<string, { args: string; alignment: LatexTableColumn["alignment"] }> =
  {
    l: { args: "", alignment: "left" },
    c: { args: "", alignment: "center" },
    r: { args: "", alignment: "right" },
    X: { args: "", alignment: "left" },
    p: { args: "m", alignment: "left" },
    m: { args: "m", alignment: "left" },
    b: { args: "m", alignment: "left" },
    w: { args: "mm", alignment: "left" },
    W: { args: "mm", alignment: "left" },
    // siunitx numbers and units, dcolumn and revtex decimal columns: aligned on
    // the decimal marker, shown centered.
    S: { args: "o", alignment: "center" },
    s: { args: "o", alignment: "center" },
    D: { args: "mmm", alignment: "center" },
    d: { args: "", alignment: "center" },
    // tabulary paragraph columns.
    L: { args: "", alignment: "left" },
    C: { args: "", alignment: "center" },
    R: { args: "", alignment: "right" },
    J: { args: "", alignment: "left" },
  };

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
    if (ch === "{" || ch === "[") {
      // Arguments and options are copied as written: their letters are not columns.
      const group = arg(spec, at, ch, ch === "{" ? "}" : "]");
      if (!group) return null;
      copy(at, group.end);
      at = group.end;
    } else if (ch === "*") {
      const count = arg(spec, at + 1);
      const inner = count && arg(spec, count.end);
      const times = count ? Number(count.value.trim()) : NaN;
      if (!inner || !Number.isInteger(times) || times < 0 || times > 50 || depth > 4) return null;
      const expanded = expandColumnSpec(inner.value, types, depth + 1);
      if (!expanded) return null;
      const range = { from: at, to: inner.end, derived: true };
      for (let index = 0; index < times; index++) {
        text += expanded.text;
        for (let k = 0; k < expanded.text.length; k++) origin.push(range);
      }
      at = inner.end;
    } else if (types.has(ch) && depth <= 4) {
      const type = types.get(ch)!;
      let end = at + 1;
      let body = type.body;
      for (let index = 1; index <= type.args; index++) {
        const value = arg(spec, end);
        if (!value) return null;
        body = body.replaceAll(`#${index}`, value.value);
        end = value.end;
      }
      const expanded = expandColumnSpec(body, types, depth + 1);
      if (!expanded) return null;
      text += expanded.text;
      for (let k = 0; k < expanded.text.length; k++)
        origin.push({ from: at, to: end, derived: true });
      at = end;
    } else {
      copy(at, at + 1);
      at++;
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
  const positions: LatexSourceRange[] = [];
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
    const builtin = BUILTIN_COLUMNS[ch];
    const values: string[] = [];
    let to = at + 1;
    // An unknown letter is one column; it takes the brace groups written after it.
    for (const kind of builtin?.args ?? "m".repeat(9)) {
      const value = kind === "o" ? arg(spec, to, "[", "]") : arg(spec, to);
      if (!value) {
        if (kind === "m" && builtin) return null;
        if (kind === "m") break;
        continue;
      }
      values.push(value.value);
      to = value.end;
    }
    const from = at;
    const before = spec.slice(prefix, at);
    const color = /\\columncolor\s*\{([^{}]+)\}/u.exec(before)?.[1] ?? "";
    const declared = /[wW]/u.test(ch) ? values[0]?.trim() : "";
    const first = expanded.origin[from]!,
      last = expanded.origin[to - 1]!;
    columns.push({
      from: first.from,
      to: last.to,
      kind: builtin ? ch : "?",
      width: /[pmb]/u.test(ch) ? (values[0] ?? "") : /[wW]/u.test(ch) ? (values[1] ?? "") : "",
      background: color,
      justified:
        /[XpmbJ]/u.test(ch) &&
        !/\\(?:centering|raggedleft|raggedright|RaggedLeft|RaggedRight)\b/u.test(before),
      alignment:
        declared === "c" || /\\centering\b/u.test(before)
          ? "center"
          : declared === "r" || /\\raggedleft\b/u.test(before)
            ? "right"
            : declared === "l"
              ? "left"
              : (builtin?.alignment ?? "left"),
      left: before.includes("|"),
      right: false,
      // An unknown letter may stand for several columns: it is not edited alone either.
      derived: first.derived || last.derived || !builtin,
    });
    positions.push({ from, to });
    prefix = to;
    at = to;
  }
  columns.forEach((column, index) => {
    column.right = spec
      .slice(positions[index]!.to, positions[index + 1]?.from ?? spec.length)
      .includes("|");
  });
  return columns.length ? columns : null;
}

export type LatexTableRule = "hline" | "cline" | "toprule" | "midrule" | "bottomrule";

/** TeX's default rule widths; booktabs also leaves space on both sides of its rules. */
const CSS_RULE_WIDTH: Record<string, string> = {
  pt: "96px / 72.27",
  bp: "96px / 72",
  mm: "1mm",
  cm: "1cm",
  in: "1in",
  em: "1em",
  ex: "1ex",
};

export function latexTableRulePresentation(rule?: LatexTableRule, written?: string) {
  const booktabs = rule === "toprule" || rule === "midrule" || rule === "bottomrule";
  const points = rule === "toprule" || rule === "bottomrule" ? 0.8 : rule === "midrule" ? 0.5 : 0.4;
  const length = written && /^\s*(\d*\.?\d+)\s*(pt|bp|mm|cm|in|em|ex)\s*$/u.exec(written);
  return {
    width: length
      ? `calc(${length[1]} * ${CSS_RULE_WIDTH[length[2]!]})`
      : `calc(${points} * 96px / 72.27)`,
    before: booktabs ? "0.4ex" : undefined,
    after: booktabs ? "0.65ex" : undefined,
  };
}

/** Environments that place, center, scale or annotate one table grid. Arguments: o = [..], m = {..}. */
const WRAPPER_ENVIRONMENTS = new Map([
  ["table", "o"],
  ["table*", "o"],
  ["sidewaystable", "o"],
  ["sidewaystable*", "o"],
  ["wraptable", "omom"],
  ["center", ""],
  ["flushleft", ""],
  ["flushright", ""],
  ["threeparttable", "o"],
  ["adjustbox", "m"],
  ["landscape", ""],
  ["ruledtabular", ""],
  ["tiny", ""],
  ["scriptsize", ""],
  ["footnotesize", ""],
  ["small", ""],
  ["normalsize", ""],
]);
/** Box commands keep their last argument (the grid) out of this list; declarations take all of theirs. */
const WRAPPER_COMMANDS = new Map([
  ["resizebox", "*mm"],
  ["scalebox", "mo"],
  ["rotatebox", "om"],
  ["adjustbox", "m"],
  ["setlength", "mm"],
  ["addtolength", "mm"],
  ["captionsetup", "om"],
  ["sisetup", "m"],
  ["rowcolors", "*mmm"],
  ["arrayrulecolor", "om"],
  ["vspace", "*m"],
  ["caption", "*om"],
  ["label", "m"],
  ...[
    "centering",
    "raggedright",
    "raggedleft",
    "tiny",
    "scriptsize",
    "footnotesize",
    "small",
    "normalsize",
    "large",
    "smallskip",
    "medskip",
    "bigskip",
    "noindent",
    "par",
    "hfill",
    "relax",
    "null",
  ].map((name) => [name, ""] as const),
]);

/** Lengths a wrapper may set locally without printing anything. */
const TABLE_REGISTERS = new Set([
  "tabcolsep",
  "arraycolsep",
  "arrayrulewidth",
  "doublerulesep",
  "extrarowheight",
  "heavyrulewidth",
  "lightrulewidth",
  "cmidrulewidth",
  "aboverulesep",
  "belowrulesep",
  "abovetopsep",
  "belowbottomsep",
  "abovecaptionskip",
  "belowcaptionskip",
  "LTpre",
  "LTpost",
  "LTleft",
  "LTright",
  "LTcapwidth",
]);

export interface LatexTableNote {
  label: string;
  text: string;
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
      const [before, ...items] = body.split(/\\item(?![A-Za-z@])/u);
      for (const item of items) {
        const label = arg(item, 0, "[", "]");
        notes.push({ label: label?.value.trim() ?? "", text: item.slice(label?.end ?? 0).trim() });
      }
      return before ?? "";
    },
  );
  let at = 0;
  const take = (pattern: string) => {
    for (const kind of pattern) {
      if (kind === "*") {
        const star = /^\s*\*/u.exec(source.slice(at));
        if (star) at += star[0].length;
        continue;
      }
      const value = kind === "o" ? arg(source, at, "[", "]") : arg(source, at);
      if (kind === "m" && !value) return false;
      if (value) at = value.end;
    }
    return true;
  };
  while (at < source.length) {
    if (/[\s{}]/u.test(source[at]!)) {
      at++;
      continue;
    }
    const command = /^\\([A-Za-z@]+)/u.exec(source.slice(at));
    if (!command) return null;
    const name = command[1]!;
    at += command[0].length;
    if (name === "begin" || name === "end") {
      const environment = arg(source, at);
      const pattern = environment && WRAPPER_ENVIRONMENTS.get(environment.value);
      if (pattern === undefined || pattern === null) return null;
      at = environment!.end;
      if (name === "begin" && !take(pattern)) return null;
    } else if (name === "renewcommand" || name === "def") {
      // Only the row height factor: `\renewcommand{\arraystretch}{1.2}` or `\def\arraystretch{1.2}`.
      const target = /^\s*\*?\s*(?:\{\s*\\arraystretch\s*\}|\\arraystretch(?![A-Za-z@]))/u.exec(
        source.slice(at),
      );
      if (!target) return null;
      at += target[0].length;
      if (!take("m")) return null;
    } else if (WRAPPER_COMMANDS.has(name)) {
      if (!take(WRAPPER_COMMANDS.get(name)!)) return null;
    } else {
      // A local assignment to a known table length such as `\tabcolsep=3pt`.
      // Any other command may print something, so the grid is not alone.
      const assignment = /^\s*=\s*-?(?:\d+(?:\.\d*)?|\.\d+)\s*(?:pt|mm|cm|in|em|ex|bp|sp)?/u.exec(
        source.slice(at),
      );
      if (!assignment || !TABLE_REGISTERS.has(name)) return null;
      at += assignment[0].length;
    }
  }
  return { notes };
}

/**
 * The `\\end{name}` that closes the environment opened at `from`, counting
 * nested environments of the same name; comments and literal code never count.
 */
function environmentEnd(source: string, from: number, name: string): LatexSourceRange | null {
  const masked = maskLatexSource(source, { literals: true });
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

const FLOAT_ENVIRONMENTS = new Set([
  "table",
  "table*",
  "sidewaystable",
  "sidewaystable*",
  "wraptable",
]);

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
      around.findLastIndex((entry) => entry.kind === "env" && FLOAT_ENVIRONMENTS.has(entry.name)) +
      1;
    if (level === 0) return null;
  } else {
    const caption = enclosures(source, captionAt);
    if (!caption) return null;
    while (level < caption.length && caption[level]!.open === around[level]?.open) level++;
    if (level !== caption.length) return null;
  }
  const child = around[level];
  if (!child) return { before: grid.openingFrom, after: grid.endingTo };
  const end =
    child.kind === "group"
      ? arg(source, child.open)?.end
      : environmentEnd(source, child.open, child.name)?.to;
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
const GRID_ENVIRONMENTS = new Map([
  ["tabular", false],
  ["tabular*", true],
  ["tabularx", true],
  ["tabulary", true],
  ["longtable", false],
  ["xltabular", true],
  ["supertabular", false],
  ["supertabular*", true],
  ["mpsupertabular", false],
  ["mpsupertabular*", true],
]);

export function latexTableSourceShape(
  source: string,
  /** The document's `\newcolumntype` letters, so a defined letter counts its real columns. */
  types: ReadonlyMap<string, LatexTableColumnType> = new Map(),
) {
  for (const command of latexSourceCommands(source)) {
    if (command.name !== "begin") continue;
    const env = arg(source, command.to);
    if (!env || !GRID_ENVIRONMENTS.has(env.value)) continue;
    let at = env.end;
    let tableWidth: string | null = null;
    const option = () => {
      const value = arg(source, at, "[", "]");
      if (value) at = value.end;
    };
    option();
    if (GRID_ENVIRONMENTS.get(env.value)) {
      const width = arg(source, at);
      if (!width) return null;
      tableWidth = width.value;
      at = width.end;
      option();
    }
    const spec = arg(source, at);
    // The matching end, not the last one: a second grid beside this one is not its body.
    const end = environmentEnd(source, command.from, env.value)?.from ?? -1;
    if (!spec || end < spec.end || latexTableHasUnclosedLiteral(source.slice(spec.end, end)))
      return null;
    const columns = latexTableColumns(spec.value, types);
    if (!columns) return null;
    // `>{\raggedright}` without `\arraybackslash` makes `\\` a line break inside
    // that column's cells, so `\\` no longer tells where a row ends.
    if (
      redefinesRowBreak(spec.value) &&
      latexTableSplit(source.slice(spec.end, end), "row").some((row) =>
        source.startsWith("\\\\", spec.end + row.to),
      )
    )
      return null;
    return {
      environment: env.value,
      /** Page-breaking grids with first/repeated header and footer bands. */
      long: env.value === "longtable" || env.value === "xltabular",
      from: spec.end,
      to: end,
      spec,
      columns,
      width: tableWidth,
      openingFrom: command.from,
      endingTo: end + `\\end{${env.value}}`.length,
    };
  }
  return null;
}

/**
 * Where TeX's look-ahead after a row break lands: past spaces, one line end and
 * whole comment lines, but never across a blank line. Null when nothing follows.
 */
function rowBreakLookahead(source: string, at: number): number | null {
  let lineStart = false;
  for (;;) {
    at += /^[\t ]*/u.exec(source.slice(at))![0].length;
    if (source[at] === "%") {
      const newline = source.indexOf("\n", at);
      if (newline < 0) return null;
      at = newline + 1;
      lineStart = true;
    } else if (source[at] === "\n" || source.startsWith("\r\n", at)) {
      // An empty line is a paragraph break: TeX stops looking there.
      if (lineStart) return null;
      at += source[at] === "\n" ? 1 : 2;
      lineStart = true;
    } else return at < source.length ? at : null;
  }
}

/**
 * The end of the row terminator at `at`: `\\`, `\\*` or `\tabularnewline`, with
 * the star and `[length]` TeX reads after spaces, one line end and comments.
 * The option belongs to the row it ends, never to the next row's first cell.
 */
export function latexTableRowTerminator(source: string, at: number): number | null {
  let end: number;
  if (source.startsWith("\\\\", at)) end = at + 2;
  else if (/^\\tabularnewline(?![A-Za-z@])/u.test(source.slice(at, at + 16)))
    end = at + "\\tabularnewline".length;
  else return null;
  let next = rowBreakLookahead(source, end);
  if (next !== null && source[next] === "*") {
    end = next + 1;
    next = rowBreakLookahead(source, end);
  }
  if (next !== null && source[next] === "[") {
    const option = arg(source, next, "[", "]");
    if (option) end = option.end;
  }
  return end;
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
export function latexTableMultirow(source: string, at: number) {
  if (!/^\\multirow(?![A-Za-z@])/u.test(source.slice(at, at + 10))) return null;
  let end = at + "\\multirow".length;
  const option = () => {
    const value = arg(source, end, "[", "]");
    if (value) end = value.end;
  };
  const required = () => {
    const value = arg(source, end);
    if (value) end = value.end;
    return value;
  };
  option();
  const rows = required();
  option();
  const width = rows && required();
  option();
  const body = width && arg(source, end);
  const count = Number(rows?.value.trim());
  if (!body || !Number.isInteger(count) || count === 0 || Math.abs(count) > 1000) return null;
  return { rows: count, from: body.from, to: body.to, end: body.end };
}

const LENGTH = String.raw`-?(?:\d+(?:\.\d*)?|\.\d+)\s*(?:pt|mm|cm|in|em|ex|bp|sp|fill?l?)`;
const NOALIGN_SPACE = new RegExp(
  String.raw`^\s*(?:(?:\\(?:smallskip|medskip|bigskip|relax)(?![A-Za-z@])|\\vskip\s*${LENGTH}(?:\s*(?:plus|minus)\s*${LENGTH})*|\\vspace\*?\s*\{\s*${LENGTH}\s*\})\s*)*$`,
  "u",
);

function latexWithoutLineComments(source: string) {
  return maskLatexSource(source);
}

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

const ROW_PREFIX_COMMAND =
  /^\\(hline|toprule|midrule|bottomrule|cline|cmidrule|addlinespace|specialrule|hhline|morecmidrules|rowcolor|arrayrulecolor|noalign)(?![A-Za-z@])/u;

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
  const optional = (open: string, close: string) => {
    const value = arg(source, at, open, close);
    if (!value || value.end > to) return null;
    at = value.end;
    return value;
  };
  const required = () => optional("{", "}");
  for (;;) {
    at += /^(?:\s|%[^\r\n]*(?:\r?\n|$))*/u.exec(source.slice(at, to))![0].length;
    const token = ROW_PREFIX_COMMAND.exec(source.slice(at, to));
    if (!token) return { end: at, rules };
    at += token[0].length;
    const name = token[1]!;
    if (name === "hline" || name === "toprule" || name === "midrule" || name === "bottomrule") {
      const width = name === "hline" ? null : optional("[", "]");
      rules.push({ kind: "full", rule: name, ...(width ? { width: width.value } : {}) });
    } else if (name === "cline" || name === "cmidrule") {
      let width = null;
      if (name === "cmidrule") {
        width = optional("[", "]");
        optional("(", ")");
      }
      const range = required();
      const columns = range && /^\s*(\d+)\s*-\s*(\d+)\s*$/u.exec(range.value);
      if (!columns) return null;
      rules.push({
        kind: "partial",
        rule: "cline",
        first: Number(columns[1]) - 1,
        last: Number(columns[2]) - 1,
        ...(width ? { width: width.value } : {}),
      });
    } else if (name === "addlinespace") optional("[", "]");
    else if (name === "specialrule") {
      const width = required();
      if (!width || !required() || !required()) return null;
      rules.push({ kind: "full", rule: "midrule", width: width.value });
    } else if (name === "hhline" || name === "noalign") {
      const value = required();
      if (!value) return null;
      // Only vertical space is known not to print: a box or text is a row of its own.
      if (name === "noalign" && !NOALIGN_SPACE.test(latexWithoutLineComments(value.value)))
        return null;
      if (name === "hhline") {
        const covered = hhlineColumns(value.value);
        if (!covered) return null;
        rules.push({ kind: "columns", rule: "hline", covered });
      }
    } else if (name === "rowcolor" || name === "arrayrulecolor") {
      optional("[", "]");
      const color = required();
      if (!color) return null;
      if (name === "rowcolor") {
        optional("[", "]");
        optional("[", "]");
      }
      rules.push({ kind: name, color: color.value });
    }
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

function skipRowPrefix(source: string, range: LatexSourceRange) {
  return latexTableRowPrefix(source, range.from, range.to)?.end ?? null;
}

/**
 * A cell's text without the spaces and comments around it. Comments are found
 * the way TeX reads them: `\\%` is text, and `%` inside `\\verb` is code.
 */
function cellCore(source: string, cell: LatexSourceRange): LatexSourceRange {
  let first: number | null = null,
    last = cell.from;
  for (let at = cell.from; at < cell.to; at++) {
    const ch = source[at]!;
    if (ch === "%") {
      const newline = source.indexOf("\n", at);
      if (newline < 0 || newline >= cell.to) break;
      at = newline;
      continue;
    }
    if (/\s/u.test(ch)) continue;
    let end = at + 1;
    if (ch === "\\") {
      const literal = literalEnd(source, at);
      const word = /^\\(?:[A-Za-z@]+|[^])/u.exec(source.slice(at, at + 64));
      end = literal !== null && literal > 0 ? literal : at + (word?.[0].length ?? 1);
    }
    first ??= at;
    last = Math.min(end, cell.to);
    at = end - 1;
  }
  return first === null ? { from: cell.from, to: cell.from } : { from: first, to: last };
}

/** Each row's cell texts and row ending, as TeX reads the table. */
function readGrid(source: string) {
  const shape = latexTableSourceShape(source);
  const rows = shape && tableRows(source, shape);
  return rows
    ? rows.map((row) => ({
        cells: row.cells.map((cell) => {
          const core = cellCore(source, cell);
          return source.slice(core.from, core.to);
        }),
        end: source.slice(row.to, row.next),
      }))
    : null;
}

/** Cells whose source Visual shows rather than edits: literal code and comments. */
function defaultLocked(cell: string) {
  return latexTableHasLiteral(cell) || hasComment(cell);
}

function hasComment(source: string) {
  for (let at = 0; at < source.length; at++) {
    if (source[at] === "%") return true;
    if (source[at] !== "\\") continue;
    const literal = literalEnd(source, at);
    at = literal !== null && literal > 0 ? literal - 1 : at + 1;
  }
  return false;
}

export interface LatexTableBounds {
  firstRow: number;
  lastRow: number;
  firstColumn: number;
  lastColumn: number;
}
export type LatexTableAction =
  | { kind: "background" | "foreground"; scope: "cell" | "row" | "column" | "table"; color: string }
  | { kind: "stripes"; first: string; second: string; startRow: number }
  | { kind: "rule-color"; color: string }
  | {
      kind: "column";
      alignment: "left" | "center" | "right";
      width: string;
      wrapping: "natural" | "fixed" | "flexible";
    }
  | { kind: "rule"; edge: "above" | "below"; enabled: boolean }
  | { kind: "merge" | "split" }
  | { kind: "caption-position"; position: "above" | "below" }
  | { kind: "placement"; value: string }
  | { kind: "multipage" }
  | {
      kind: "row" | "column-structure";
      operation: "insert-before" | "insert-after" | "delete" | "previous" | "next";
    }
  | { kind: "repeat-header"; rows: number }
  | { kind: "continuation"; text: string };

function tableRows(source: string, shape: NonNullable<ReturnType<typeof latexTableSourceShape>>) {
  const parts = shape.long ? longTableSections(source, shape.from, shape.to) : null;
  if (shape.long && !parts) return null;
  const first = parts?.sections.get("firsthead") ?? parts?.sections.get("head");
  const bands = first
    ? [first, { from: parts!.bodyFrom, to: shape.to }]
    : [{ from: shape.from, to: shape.to }];
  let unreadable = false;
  const rows = bands.flatMap((band, bandIndex) =>
    latexTableSplit(source.slice(band.from, band.to), "row", band.from).flatMap((range) => {
      const from = skipRowPrefix(source, range);
      // A row whose prefix cannot be read is not dropped: the grid is unknown.
      if (from === null) {
        unreadable = true;
        return [];
      }
      // A longtable caption owns a whole alignment row, independently of data cells.
      if (source.startsWith("\\caption", from)) return [];
      return source.slice(from, range.to).trim() || range.to < band.to
        ? [
            {
              ...range,
              contentFrom: from,
              band: bandIndex,
              cells: latexTableSplit(source.slice(from, range.to), "&", from),
            },
          ]
        : [];
    }),
  );
  return unreadable ? null : rows;
}

/** Structural controls use the same source grid as styling; colors do not make a table immutable. */
export function latexTableStructureEditable(
  source: string,
  types?: ReadonlyMap<string, LatexTableColumnType>,
) {
  const shape = latexTableSourceShape(source, types);
  if (
    !shape ||
    /\\(?:multirow|multicolumn|rowcolor|endfirsthead|endhead|endfoot|endlastfoot)\b/u.test(
      source.slice(shape.from, shape.to),
    )
  )
    return false;
  const rows = tableRows(source, shape);
  return Boolean(
    rows?.length &&
    rows.every(
      (row) =>
        row.cells.length === shape.columns.length &&
        row.cells.every(
          (cell) => !/^\s*\\(?:input|include)\b/u.test(source.slice(cell.from, cell.to)),
        ),
    ),
  );
}

type StructureAction = Extract<LatexTableAction, { kind: "row" | "column-structure" }>;

/** The grid a row or column operation must leave: every other cell and row ending unchanged. */
function expectedGrid(
  grid: NonNullable<ReturnType<typeof readGrid>>,
  action: StructureAction,
  row: number,
  column: number,
  width: number,
) {
  const rows = grid.map((entry) => ({ cells: [...entry.cells], end: entry.end }));
  const swap = <T>(list: T[], a: number, b: number) => {
    [list[a], list[b]] = [list[b]!, list[a]!];
  };
  const other = action.operation === "previous" ? -1 : 1;
  if (action.kind === "row") {
    if (action.operation === "delete") rows.splice(row, 1);
    else if (action.operation === "previous" || action.operation === "next") {
      const a = rows[row]!,
        b = rows[row + other]!;
      // Rows that both end in a break move with it; otherwise only the cells move.
      if (a.end && b.end) swap(rows, row, row + other);
      else [a.cells, b.cells] = [b.cells, a.cells];
    } else {
      const empty = { cells: Array.from({ length: width }, () => ""), end: "\\\\" };
      const at = action.operation === "insert-before" ? row : row + 1;
      // A new row after an unterminated last row ends that row instead. In one column the
      // new row keeps its break, the only byte that holds it.
      if (at === rows.length && !rows[row]!.end) {
        rows[row]!.end = "\\\\";
        if (width > 1) empty.end = "";
      }
      rows.splice(at, 0, empty);
    }
    return rows;
  }
  for (const entry of rows) {
    if (action.operation === "delete") entry.cells.splice(column, 1);
    else if (action.operation === "previous" || action.operation === "next")
      swap(entry.cells, column, column + other);
    else entry.cells.splice(action.operation === "insert-before" ? column : column + 1, 0, "");
  }
  return rows;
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
  if (action.kind === "rule-color") {
    if (action.color && !latexColorCss(action.color))
      return fail("Choose a document color or a color mixture.");
    const patches: (LatexSourceRange & { value: string })[] = [];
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
    const parts = shape.long ? longTableSections(source, shape.from, shape.to) : null;
    const bands = parts?.sections.size
      ? [...parts.sections.values()]
      : [{ from: shape.from, to: shape.to }];
    const starts = new Set(
      bands.map((band) => {
        const caption = latexSourceCommands(source.slice(band.from, band.to)).find(
          (command) => command.name === "caption" && command.depth === 0,
        );
        if (!caption) return band.from;
        const at = band.from + caption.to;
        const option = arg(source, at, "[", "]");
        const title = arg(source, option?.end ?? at);
        const separator = title ? source.indexOf("\\\\", title.end) : -1;
        const end = separator < 0 ? null : latexTableRowTerminator(source, separator);
        return end !== null && end <= band.to ? end : band.from;
      }),
    );
    if (action.color)
      for (const at of starts)
        patches.push({ from: at, to: at, value: `\n\\arrayrulecolor{${action.color}}\n` });
    const next = patchLatexSource(source, patches);
    return next === null ? fail("The table color ranges overlap.") : { source: next };
  }
  if (action.kind === "placement") {
    if (!/^[htbpH!]+$/u.test(action.value)) return fail("Choose a valid float placement.");
    const opening = /\\begin\{table\*?\}(?:\[[^\]]*\])?/u.exec(source);
    if (!opening) return fail("This table is not a float.");
    return {
      source:
        source.slice(0, opening.index) +
        opening[0].replace(/(?:\[[^\]]*\])?$/u, `[${action.value}]`) +
        source.slice(opening.index + opening[0].length),
    };
  }
  if (action.kind === "caption-position") {
    if (shape.long) return fail("Multipage captions belong to the first header.");
    const caption = latexSourceCommands(source).find((c) => c.name === "caption" && c.depth === 0);
    if (!caption) return fail("Add a caption on the page first.");
    const short = arg(source, caption.to, "[", "]");
    const title = arg(source, short?.end ?? caption.to);
    if (!title) return fail("This caption needs a Source edit.");
    let to = title.end;
    // The label travels with the caption that sets its number, across comments too.
    const labelCommand = /^(?:\s|%[^\r\n]*)*\\label/u.exec(source.slice(to));
    if (labelCommand) to = arg(source, to + labelCommand[0].length)?.end ?? to;
    if (
      latexSourceCommands(source).some(
        (command) =>
          command.name === "label" &&
          command.depth === 0 &&
          command.from >= to &&
          (command.from < shape.from || command.from >= shape.to),
      )
    )
      return fail("This caption needs a Source edit.");
    // Outside any box or group holding the grid: a caption cannot sit in a box.
    const slot = latexTableCaptionSlot(source, shape, caption.from);
    if (!slot) return fail("This caption needs a Source edit.");
    const at = action.position === "above" ? slot.before : slot.after;
    const eol = source.includes("\r\n") ? "\r\n" : "\n";
    const next = patchLatexSource(source, [
      { from: caption.from, to, value: "" },
      { from: at, to: at, value: `${eol}${source.slice(caption.from, to)}${eol}` },
    ]);
    return next === null ? fail("The caption overlaps the table.") : { source: next };
  }
  if (action.kind === "column") {
    const column = columns[bounds.firstColumn];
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
    const letter = action.alignment === "center" ? "c" : action.alignment === "right" ? "r" : "l";
    const prefix =
      action.alignment === "center"
        ? "\\centering"
        : action.alignment === "right"
          ? "\\raggedleft"
          : "\\raggedright";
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
  const rows = tableRows(source, shape);
  if (!rows?.length) return fail("This table's row source could not be resolved.");
  if (action.kind === "repeat-header" || action.kind === "continuation") {
    if (!shape.long) return fail("Convert the table to multipage before adding repeated bands.");
    const parts = longTableSections(source, shape.from, shape.to)!;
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
    if (parts.sections.size) {
      const first = parts.sections.get("firsthead"),
        head = parts.sections.get("head");
      if (!first || !head)
        return fail(
          "This imported table has custom bands. Edit their contents directly or in Source.",
        );
      const selected = rows.slice(0, action.rows);
      if (selected.some((row) => row.band !== 0))
        return fail("Choose rows from the first header only.");
      const last = selected.at(-1)!;
      if (last.next === last.to) return fail("The header needs a terminating row break.");
      // The whole row ending (\\, \tabularnewline, a star or spacing) is copied;
      // the line break before the band marker stays as written.
      const boundary = /\s*$/u.exec(source.slice(head.from, head.to))![0];
      const value = source.slice(selected[0]!.from, last.next) + boundary;
      return { source: source.slice(0, head.from) + value + source.slice(head.to) };
    }
    const last = rows[action.rows - 1]!;
    if (last.next === last.to) return fail("The header needs a terminating row break.");
    // The bands go on their own lines after the header's line, in the table's
    // line ending; the line break before the first row is not copied.
    const lineEnd = /^[\t ]*(?:%[^\r\n]*)?(\r?\n)/u.exec(source.slice(last.next));
    const eol = lineEnd?.[1] ?? (source.includes("\r\n") ? "\r\n" : "\n");
    const header = source.slice(rows[0]!.from, last.next).replace(/^\s+/u, "");
    const bands = `\\endfirsthead${eol}${header}${eol}\\endhead`;
    if (!lineEnd)
      return {
        source: source.slice(0, last.next) + eol + bands + eol + source.slice(last.next),
      };
    const at = last.next + lineEnd[0].length;
    return { source: source.slice(0, at) + bands + eol + source.slice(at) };
  }
  if (
    bounds.firstRow < 0 ||
    bounds.lastRow < bounds.firstRow ||
    bounds.lastRow >= rows.length ||
    bounds.firstColumn < 0 ||
    bounds.lastColumn < bounds.firstColumn ||
    bounds.lastColumn >= columns.length
  )
    return fail("Select cells inside this table.");
  const grid = rows.map((row) => {
    let column = 0;
    const cells = row.cells.map((cell) => {
      let from = cell.from + /^\s*/u.exec(source.slice(cell.from, cell.to))![0].length;
      let to = cell.to - /\s*$/u.exec(source.slice(from, cell.to))![0].length;
      const start = from;
      let colSpan = 1,
        rowSpan = 1;
      if (source.startsWith("\\multicolumn", from)) {
        const count = arg(source, from + "\\multicolumn".length);
        const format = count && arg(source, count.end);
        const body = format && arg(source, format.end);
        if (!count || !body || body.end !== to || !/^\s*\d+\s*$/u.test(count.value)) return null;
        colSpan = Number(count.value);
        from = body.from + /^\s*/u.exec(body.value)![0].length;
        to = body.to - /\s*$/u.exec(body.value)![0].length;
      }
      const multirow = latexTableMultirow(source, from);
      if (multirow) {
        // An upward span is kept as written; its rows cannot be regrouped here.
        if (multirow.end !== to || multirow.rows < 0) return null;
        rowSpan = multirow.rows;
        from = multirow.from;
        to = multirow.to;
      }
      const result = { ...cell, bodyFrom: from, bodyTo: to, start, column, colSpan, rowSpan };
      column += colSpan;
      return result;
    });
    return column === columns.length && cells.every((cell) => cell !== null) ? cells : null;
  });
  if (!rows.length || grid.some((row) => row === null))
    return fail("This table has unsupported row structure. Keep its exact structure in Source.");
  const patches: (LatexSourceRange & { value: string })[] = [];
  if (action.kind === "row" || action.kind === "column-structure") {
    if (!latexTableStructureEditable(source, options.types))
      return fail("Split spans or edit custom table bands before reordering its grid.");
    // Deleting or moving a row or column never removes or relocates a cell shown as source.
    const step = action.operation === "previous" ? -1 : action.operation === "next" ? 1 : 0;
    const touched = action.operation.startsWith("insert")
      ? []
      : action.kind === "row"
        ? [bounds.firstRow, bounds.firstRow + step].flatMap(
            (r) => rows[r]?.cells.map((_, c) => [r, c] as const) ?? [],
          )
        : rows.flatMap((_, r) =>
            [bounds.firstColumn, bounds.firstColumn + step].map((c) => [r, c] as const),
          );
    if (
      touched.some(([r, c]) => {
        const cell = rows[r]?.cells[c];
        if (!cell) return false;
        // A comment in the spacing around the cell text stays in its slot.
        const core = cellCore(source, cell);
        const text = source.slice(cell.from, cell.to);
        return (
          defaultLocked(source.slice(core.from, core.to)) || options.locked?.(text, r, c) === true
        );
      })
    )
      return fail("Cells shown as source cannot be moved or deleted. Change them in Source.");
    if (action.kind === "row") {
      const index = bounds.firstRow,
        row = rows[index]!;
      const eol = source.includes("\r\n") ? "\r\n" : "\n";
      const lineStart = source.lastIndexOf("\n", row.contentFrom - 1) + 1;
      const ownLine = /^[\t ]*$/u.test(source.slice(lineStart, row.contentFrom));
      const indent = ownLine ? source.slice(lineStart, row.contentFrom) : "";
      const terminated = row.next > row.to;
      // The rest of the terminator's line: spaces, a comment and the line end.
      const lineEnd = terminated
        ? /^[\t ]*(?:%[^\r\n]*)?\r?\n/u.exec(source.slice(row.next))
        : null;
      if (action.operation.startsWith("insert")) {
        const empty = `${" & ".repeat(columns.length - 1)}\\\\`;
        if (action.operation === "insert-before")
          patches.push({
            from: row.contentFrom,
            to: row.contentFrom,
            value: `${empty}${eol}${indent}`,
          });
        else if (lineEnd) {
          // A new row starts on its own line; the row break, its spacing option
          // and its comment stay with the row they end.
          const at = row.next + lineEnd[0].length;
          patches.push({ from: at, to: at, value: `${indent}${empty}${eol}` });
        } else if (terminated)
          patches.push({ from: row.next, to: row.next, value: `${eol}${indent}${empty}` });
        else {
          const at = row.contentFrom + source.slice(row.contentFrom, row.to).trimEnd().length;
          // A last row may end without a break; the new one does too, unless it has one column:
          // then its break is the only byte that holds the row.
          const added = columns.length > 1 ? empty.slice(0, -2) : empty;
          patches.push({ from: at, to: at, value: `\\\\${eol}${indent}${added}` });
        }
      } else if (action.operation === "delete") {
        if (rows.length <= 1) return fail("Keep at least one row.");
        const whole = ownLine && lineEnd && /^[\t ]*\r?\n$/u.test(lineEnd[0]);
        patches.push({
          from: whole ? lineStart : row.contentFrom,
          to: whole ? row.next + lineEnd[0].length : row.next,
          value: "",
        });
      } else {
        const other = rows[index + (action.operation === "previous" ? -1 : 1)];
        if (!other || other.band !== row.band)
          return fail("This row cannot move beyond its table band.");
        // A row owns its break, the break's spacing and a comment after it: they move with it.
        const comment = (own: typeof row) =>
          own.next > own.to ? (/^[\t ]*%[^\r\n]*/u.exec(source.slice(own.next))?.[0] ?? "") : "";
        const withBreaks = row.next > row.to && other.next > other.to;
        if (!withBreaks && (comment(row) || comment(other)))
          return fail(
            "This table has unsupported row structure. Keep its exact structure in Source.",
          );
        const end = (own: typeof row) => (withBreaks ? own.next + comment(own).length : own.to);
        patches.push(
          {
            from: row.contentFrom,
            to: end(row),
            value: source.slice(other.contentFrom, end(other)),
          },
          {
            from: other.contentFrom,
            to: end(other),
            value: source.slice(row.contentFrom, end(row)),
          },
        );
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
        return { from, to };
      };
      const index = bounds.firstColumn,
        column = { ...columns[index]!, ...extent(index) };
      // A cell's text without its spacing and comments: those stay in their slot.
      const core = (cell: LatexSourceRange) => cellCore(source, cell);
      if (action.operation.startsWith("insert")) {
        const before = action.operation === "insert-before";
        const at = shape.spec.from + (before ? column.from : column.to);
        patches.push({ from: at, to: at, value: "l" });
        for (const row of rows) {
          // The new separator goes next to the cell text, not into its spacing or comment.
          const cell = core(row.cells[index]!);
          patches.push(
            before
              ? { from: cell.from, to: cell.from, value: "& " }
              : { from: cell.to, to: cell.to, value: " & " },
          );
        }
      } else if (action.operation === "delete") {
        if (columns.length <= 1) return fail("Keep at least one column.");
        patches.push({
          from: shape.spec.from + column.from,
          to: shape.spec.from + column.to,
          value: "",
        });
        // Remove the cell with one of its separators and the spaces beside it,
        // leaving the neighbouring cells and their comments as written.
        for (const row of rows) {
          const own = row.cells[index];
          if (!own) continue;
          const cell = core(own);
          if (index > 0 && source[own.from - 1] === "&") {
            const from = own.from - 1 - /[ \t]*$/u.exec(source.slice(0, own.from - 1))![0].length;
            patches.push({ from, to: cell.to, value: "" });
          } else if (source[own.to] === "&") {
            const to = own.to + 1 + /^[ \t]*/u.exec(source.slice(own.to + 1))![0].length;
            patches.push({ from: cell.from, to, value: "" });
          } else patches.push({ ...cell, value: "" });
        }
      } else {
        const other = index + (action.operation === "previous" ? -1 : 1);
        if (!columns[other]) return fail("This column is already at the table edge.");
        const target = extent(other);
        patches.push(
          {
            from: shape.spec.from + column.from,
            to: shape.spec.from + column.to,
            value: shape.spec.value.slice(target.from, target.to),
          },
          {
            from: shape.spec.from + target.from,
            to: shape.spec.from + target.to,
            value: shape.spec.value.slice(column.from, column.to),
          },
        );
        for (const row of rows) {
          const a = core(row.cells[index]!),
            b = core(row.cells[other]!);
          patches.push(
            { ...a, value: source.slice(b.from, b.to) },
            { ...b, value: source.slice(a.from, a.to) },
          );
        }
      }
      if (/\\(?:cline|cmidrule|hhline)\b/u.test(source.slice(shape.from, shape.to)))
        return fail("Remove partial rules before changing the column order or count.");
    }
  } else if (
    action.kind === "background" ||
    action.kind === "foreground" ||
    action.kind === "stripes"
  ) {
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
    if (stripe && grid.some((row) => row!.some((cell) => cell && cell.rowSpan > 1)))
      return fail("Set colors on merged rows individually.");
    const locked = (cell: string, row: number, column: number) =>
      defaultLocked(cell) || options.locked?.(cell, row, column) === true;
    for (const [r, cells] of grid.entries())
      for (const cell of cells!) {
        if (!cell) continue;
        const inRows = r >= bounds.firstRow && r <= bounds.lastRow;
        const inColumns =
          cell.column <= bounds.lastColumn && cell.column + cell.colSpan - 1 >= bounds.firstColumn;
        if (
          stripe
            ? r < action.startRow
            : !(
                action.scope === "table" ||
                (action.scope === "row"
                  ? inRows
                  : action.scope === "column"
                    ? inColumns
                    : inRows && inColumns)
              )
        )
          continue;
        const color = stripe
          ? (r - action.startRow) % 2 === 0
            ? action.first
            : action.second
          : action.color;
        let body = source.slice(cell.bodyFrom, cell.bodyTo);
        if (locked(source.slice(cell.from, cell.to), r, cell.column))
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
        patches.push({ from: cell.bodyFrom, to: cell.bodyTo, value: prefix + body + suffix });
      }
  } else if (action.kind === "rule") {
    const row = action.edge === "above" ? bounds.firstRow : bounds.lastRow + 1;
    const last = rows[bounds.lastRow]!;
    const nextRow = rows[row];
    const atBandEnd = action.edge === "below" && (!nextRow || nextRow.band !== last.band);
    const terminated = last.next > last.to;
    const from = atBandEnd ? last.next : nextRow!.from;
    const bands = shape.long ? longTableSections(source, shape.from, shape.to) : null;
    const to = atBandEnd
      ? last.band === 0
        ? ((bands?.sections.get("firsthead") ?? bands?.sections.get("head"))?.to ?? shape.to)
        : shape.to
      : nextRow!.contentFrom;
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
    if (action.enabled && coverage.slice(bounds.firstColumn, bounds.lastColumn + 1).every(Boolean))
      return { source };
    for (let c = bounds.firstColumn; c <= bounds.lastColumn; c++) coverage[c] = action.enabled;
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
    if (rows[bounds.firstRow]!.band !== rows[bounds.lastRow]!.band)
      return fail("A merged cell must stay within one table band.");
    if (
      grid
        .slice(bounds.firstRow, bounds.lastRow + 1)
        .some((row) =>
          row!.some(
            (cell) =>
              cell &&
              cell.colSpan > 1 &&
              cell.column <= bounds.lastColumn &&
              cell.column + cell.colSpan > bounds.firstColumn,
          ),
        )
    )
      return fail("Split existing column spans before merging this selection.");
    if (
      grid.some(
        (row, index) =>
          index <= bounds.lastRow &&
          row!.some(
            (cell) =>
              cell &&
              cell.rowSpan > 1 &&
              index + cell.rowSpan > bounds.firstRow &&
              cell.column <= bounds.lastColumn &&
              cell.column + cell.colSpan > bounds.firstColumn,
          ),
      )
    )
      return fail("Split existing row spans before merging this selection.");
    if (bounds.firstColumn === bounds.lastColumn && bounds.firstRow === bounds.lastRow)
      return fail("Select two or more adjacent cells first.");
    const cells = grid[bounds.firstRow]!.filter(
      (cell) => cell && cell.column >= bounds.firstColumn && cell.column <= bounds.lastColumn,
    );
    const first = cells[0]!,
      last = cells.at(-1)!;
    const selected = grid
      .slice(bounds.firstRow, bounds.lastRow + 1)
      .flatMap((row) =>
        row!.filter(
          (cell) => cell && cell.column >= bounds.firstColumn && cell.column <= bounds.lastColumn,
        ),
      );
    for (let r = bounds.firstRow; r <= bounds.lastRow; r++)
      for (const cell of grid[r]!)
        if (
          cell &&
          cell.column >= bounds.firstColumn &&
          cell.column <= bounds.lastColumn &&
          (defaultLocked(source.slice(cell.from, cell.to)) ||
            options.locked?.(source.slice(cell.from, cell.to), r, cell.column))
        )
          return fail("Cells shown as source cannot be merged. Change them in Source.");
    const contents = selected
      .map((cell) => source.slice(cell!.from, cell!.to).trim())
      .filter(Boolean);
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
    const height = bounds.lastRow - bounds.firstRow + 1;
    if (height > 1) body = `\\multirow{${height}}{*}{${body}}`;
    const left = columns[bounds.firstColumn]!.left ? "|" : "",
      right = columns[bounds.lastColumn]!.right ? "|" : "";
    const width = bounds.lastColumn - bounds.firstColumn + 1;
    patches.push({
      from: first.from,
      to: last.to,
      value: width > 1 ? `\\multicolumn{${width}}{${left}c${right}}{${body}}` : body,
    });
    for (let r = bounds.firstRow + 1; r <= bounds.lastRow; r++) {
      const rowCells = grid[r]!.filter(
        (cell) => cell && cell.column >= bounds.firstColumn && cell.column <= bounds.lastColumn,
      );
      patches.push({
        from: rowCells[0]!.from,
        to: rowCells.at(-1)!.to,
        value: " & ".repeat(width - 1),
      });
      const row = rows[r]!;
      const rules = source.slice(row.from, row.contentFrom);
      if (/\\(?:hline|midrule|cline)\b/u.test(rules)) {
        const outside =
          (bounds.firstColumn ? `\\cline{1-${bounds.firstColumn}}` : "") +
          (bounds.lastColumn < columns.length - 1
            ? `\\cline{${bounds.lastColumn + 2}-${columns.length}}`
            : "");
        patches.push({
          from: row.from,
          to: row.contentFrom,
          value: rules.replace(/\\(?:hline|midrule)\b|\\cline\{\d+-\d+\}/gu, "") + outside,
        });
      }
    }
  } else if (action.kind === "split") {
    const cell = grid[bounds.firstRow]?.find(
      (cell) =>
        cell &&
        cell.column <= bounds.firstColumn &&
        cell.column + cell.colSpan > bounds.firstColumn,
    );
    if (!cell || (cell.colSpan === 1 && cell.rowSpan === 1))
      return fail("Choose a merged cell to split.");
    patches.push({
      from: cell.from,
      to: cell.to,
      value: source.slice(cell.bodyFrom, cell.bodyTo) + " & ".repeat(cell.colSpan - 1),
    });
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
  if (action.kind === "row" || action.kind === "column-structure") {
    // A moved cell starting with `[` or `*` after a row break, or any other
    // change in how TeX splits the grid, would change the table's meaning.
    const before = readGrid(source);
    const expected =
      before && expectedGrid(before, action, bounds.firstRow, bounds.firstColumn, columns.length);
    if (!expected || JSON.stringify(readGrid(next)) !== JSON.stringify(expected))
      return fail("LaTeX would read the table differently after this change. Edit it in Source.");
  }
  return { source: next };
}
