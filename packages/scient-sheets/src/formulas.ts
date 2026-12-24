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
