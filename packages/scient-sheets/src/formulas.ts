import { type CellBox, columnName, parseBox } from "./refs.ts";

// Functions whose result fills several cells, and those that take whole ranges into account themselves.
const spilling = new Set(
  (
    "SEQUENCE UNIQUE SORT SORTBY FILTER RANDARRAY TRANSPOSE VSTACK HSTACK TOCOL TOROW WRAPROWS WRAPCOLS TAKE DROP " +
    "CHOOSECOLS CHOOSEROWS EXPAND TEXTSPLIT MMULT MINVERSE MUNIT FREQUENCY LINEST LOGEST TREND GROWTH MODE.MULT " +
    "BYROW BYCOL MAP SCAN MAKEARRAY"
  ).split(" "),
);
const arrayAware = new Set(["SUMPRODUCT", "MMULT", "LOOKUP", "AGGREGATE"]);

type Token =
  | { readonly kind: "open"; readonly name: string }
  | { readonly kind: "close" | "comma" | "operator" | "range" | "other" };

const lexer =
  /"(?:[^"]|"")*"|\{[^}]*\}|((?:'(?:[^']|'')*'|[\p{L}\p{N}_.]+)!)?(\$?[A-Z]{1,3}\$?\d+:\$?[A-Z]{1,3}\$?\d+|\$?[A-Z]{1,3}:\$?[A-Z]{1,3}|\$?\d+:\$?\d+)(?![\p{L}\p{N}_(.])|([\p{L}_][\p{L}\p{N}_.]*)?\(|\)|,|<=|>=|<>|[-+*/^&=<>]|[^\s]/giu;

/**
 * Whether Excel would need this formula marked as an array for it to give what the engine shows. The engine cannot
 * write that mark yet, and without it Excel quietly works out a single cell instead.
 */
export function needsArrayMark(formula: string): boolean {
  const tokens = [...formula.matchAll(lexer)].map((match): Token => {
    const [all, , range, name] = match;
    if (range) return { kind: "range" };
    if (all.endsWith("(") && !all.startsWith('"'))
      return { kind: "open", name: (name ?? "").toUpperCase().replace(/^_XLFN\.(_XLWS\.)?/, "") };
    if (all === ")") return { kind: "close" };
    if (all === ",") return { kind: "comma" };
    return { kind: /^(?:[-+*/^&=<>]|<=|>=|<>)$/.test(all) ? "operator" : "other" };
  });
  const [first] = tokens;
  if (first?.kind === "open" && spilling.has(first.name)) return true;
  const inside: string[] = [];
  for (const [index, token] of tokens.entries()) {
    if (token.kind === "open") inside.push(token.name);
    else if (token.kind === "close") inside.pop();
    else if (token.kind === "range") {
      if (inside.some((name) => arrayAware.has(name))) continue;
      const around = [tokens[index - 1], tokens[index + 1]];
      if (inside.length === 0 || around.some((one) => one?.kind === "operator")) return true;
    }
  }
  return false;
}

const volatile = /\b(?:NOW|TODAY|RAND|RANDBETWEEN|RANDARRAY|OFFSET|INDIRECT|CELL|INFO)\s*\(/i;
const reference =
  /(?:(?:'((?:[^']|'')+)'|([\p{L}\p{N}_.]+))!)?(?<![\p{L}\p{N}_.$])(\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?|\$?[A-Z]{1,3}:\$?[A-Z]{1,3}|\$?\d+:\$?\d+)(?![\p{L}\p{N}_(.!])/giu;

export interface FormulaUses {
  readonly cells: readonly { readonly sheet: string | undefined; readonly box: CellBox }[];
  /** It also depends on something that cannot be read from its text: the time, chance, a name or a table. */
  readonly more: boolean;
}

/** The cells a formula takes its result from. `moved` shifts what a shared formula's first cell says to another. */
export function formulaUses(
  formula: string,
  moved: { readonly rows: number; readonly columns: number } = { rows: 0, columns: 0 },
): FormulaUses {
  const code = formula.replace(/"(?:[^"]|"")*"/g, '""');
  const cells = [...code.matchAll(reference)].flatMap(([, quoted, plain, range = ""]) => {
    const shifted = range.replace(/(\$?)([A-Z]+)?(\$?)(\d+)?/gi, (all, _a, column, _b, row) => {
      if (all === "") return all;
      const fixedColumn = column !== undefined && all.startsWith("$");
      const fixedRow = row !== undefined && all.endsWith(`$${row}`);
      const at = parseBox(`${column ?? "A"}${row ?? 1}:${column ?? "A"}${row ?? 1}`);
      if (!at) return all;
      const col = at.left + (fixedColumn ? 0 : moved.columns);
      const line = at.top + (fixedRow ? 0 : moved.rows);
      return `${column === undefined ? "" : columnName(col)}${row === undefined ? "" : line + 1}`;
    });
    const box = parseBox(shifted);
    return box ? [{ sheet: quoted?.replaceAll("''", "'") ?? plain, box }] : [];
  });
  const rest = code
    .replace(reference, " ")
    .replace(/[\p{L}_][\p{L}\p{N}_.]*\s*\(/gu, " ")
    .replace(/\b(?:TRUE|FALSE)\b|\b\d+(?:\.\d+)?E[+-]?\d+\b|#[A-Z/0!?]+/gi, " ");
  return { cells, more: volatile.test(code) || /[\p{L}_[]/u.test(rest) };
}
