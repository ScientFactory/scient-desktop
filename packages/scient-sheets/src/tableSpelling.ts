import { boundNames } from "./calls.ts";
import type { Table } from "./names.ts";

const inBrackets = "(?:'.|[^\\[\\]'])*";
/** Text, the name of a sheet, or what can be a table with the part asked for. */
const token = new RegExp(
  `"(?:[^"]|"")*"|'(?:[^']|'')*'|(?<![\\p{L}\\p{N}_.\\\\$])([\\p{L}_\\\\][\\p{L}\\p{N}_.\\\\]*)(?:\\[((?:'.|[^\\[\\]']|\\[${inBrackets}\\])*)\\]|(?![\\p{L}\\p{N}_.\\\\]|\\s*[($!:[]))`,
  "gu",
);
const item = new RegExp(`^\\s*\\[\\s*(#[a-z ]+?)\\s*\\]\\s*(?:,|$)`, "i");
const columns = new RegExp(`^\\s*\\[(${inBrackets})\\]\\s*(?::\\s*\\[(${inBrackets})\\]\\s*)?$`);
/** Excel takes these parts of a table, and only these two together. */
const parts = ["#All", "#Data", "#Headers", "#Totals", "#This Row"];
const together = ["#Headers,#Data", "#Data,#Totals"];

/**
 * A typed formula with its tables as a file has them: T[[#This Row],[Dose]] for T[@Dose], T[] for T. Excel throws
 * away what it does not know there, or calls the file damaged. Gives nothing where it would.
 */
export function withTablesSpelled(
  formula: string,
  tables: ReadonlyMap<string, Table>,
): string | undefined {
  let known = true;
  const bound = boundNames(formula);
  const spelled = formula.replace(
    token,
    (all: string, name: string | undefined, part: string | undefined, at: number) => {
      if (name === undefined) return all;
      const table = tables.get(name.toLowerCase());
      const before = formula.slice(0, at).trimEnd().at(-1);
      if (part === undefined)
        return table &&
          !bound.has(name.toLowerCase()) &&
          before !== "!" &&
          before !== ":" &&
          before !== "["
          ? `${all}[]`
          : all;
      const inside = table && before !== "!" ? spelledPart(part, table) : undefined;
      if (inside === undefined) known = false;
      return `${name}[${inside}]`;
    },
  );
  return known ? spelled : undefined;
}

function spelledPart(part: string, table: Table): string | undefined {
  const text = part.trim();
  const has = (column: string) =>
    table.columns.includes(column.replace(/'(.)/gs, "$1").toLowerCase());
  // Of "Dose" and "Dose " it is not sure which one Excel takes.
  const loose = part.replace(/^\s*@/, "");
  const nested = loose.replace(/'./gs, "").includes("[");
  if (!nested && loose !== loose.trim() && has(loose) && has(loose.trim())) return undefined;
  if (text === "") return "";
  if (text === "@") return "#This Row";
  if (text.startsWith("@")) {
    const rest = text.slice(1).trim();
    return spelledPart(`[#This Row],${rest.startsWith("[") ? rest : `[${rest}]`}`, table);
  }
  if (!text.startsWith("["))
    return text.startsWith("#")
      ? parts.find((one) => one.toLowerCase() === text.toLowerCase())
      : has(text)
        ? text
        : has(part)
          ? part
          : undefined;
  const items: string[] = [];
  let rest = text;
  for (let found = item.exec(rest); found; found = item.exec(rest)) {
    const one = parts.find((known) => known.toLowerCase() === found?.[1]?.toLowerCase());
    if (one === undefined) return undefined;
    items.push(one);
    rest = rest.slice(found[0].length);
  }
  if (items.length > 1 && !together.includes(items.join(","))) return undefined;
  if (rest.trim() === "") return /,\s*$/.test(text) ? undefined : text;
  const [, first, last] = columns.exec(rest) ?? [];
  return first !== undefined && has(first) && (last === undefined || has(last)) ? text : undefined;
}
