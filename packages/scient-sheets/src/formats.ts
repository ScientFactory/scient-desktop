import type { DateOrder } from "./region.ts";

/** A number format as the workbook engine writes it. */
export type NumberFormat =
  | { readonly kind: "builtin"; readonly id: number }
  | { readonly kind: "custom"; readonly pattern: string };

export type FormatKind =
  | "general"
  | "text"
  | "number"
  | "percent"
  | "date"
  | "time"
  | "datetime"
  | "duration";

export const general: NumberFormat = { kind: "builtin", id: 0 };
export const textFormat: NumberFormat = { kind: "builtin", id: 49 };

export function custom(pattern: string): NumberFormat {
  return pattern === "General" ? general : { kind: "custom", pattern };
}

export function sameFormat(a: NumberFormat, b: NumberFormat): boolean {
  return a.kind === "builtin"
    ? b.kind === "builtin" && a.id === b.id
    : b.kind === "custom" && a.pattern === b.pattern;
}

// Built-in formats a file names only by number (ECMA-376 part 1, 18.8.30). 27–36 and 50–58 are East Asian dates.
const builtinDates = new Set([14, 15, 16, 17, 27, 28, 29, 30, 31, 34, 35, 36]);
const builtinTimes = new Set([18, 19, 20, 21, 32, 33, 45, 47]);

export function formatKind(format: NumberFormat): FormatKind {
  if (format.kind === "builtin") {
    if (format.id === 0) return "general";
    if (format.id === 49) return "text";
    if (format.id === 9 || format.id === 10) return "percent";
    if (format.id === 22) return "datetime";
    if (format.id === 46) return "duration";
    if (builtinDates.has(format.id) || (format.id >= 50 && format.id <= 58)) return "date";
    return builtinTimes.has(format.id) ? "time" : "number";
  }
  const pattern = bare(format.pattern);
  if (/^general$/i.test(pattern)) return "general";
  if (pattern === "@") return "text";
  if (/\[(h+|m+|s+)\]/i.test(pattern)) return "duration";
  const codes = pattern.replace(/\[[^\]]*\]/g, "").toLowerCase();
  const date = /[yd]|m{3,}/.test(codes) || /^m+$/.test(codes);
  const time = /[hs]/.test(codes);
  if (date) return time ? "datetime" : "date";
  if (time) return "time";
  return codes.includes("%") ? "percent" : "number";
}

/** The order a column's dates show their day and month in, when the format itself says so. */
export function formatDateOrder(format: NumberFormat): DateOrder | undefined {
  // Built-in 14 and 22 follow each computer's region, so they say nothing.
  if (format.kind === "builtin") return undefined;
  const codes = bare(format.pattern)
    .replace(/\[[^\]]*\]/g, "")
    .toLowerCase();
  const year = codes.indexOf("y");
  const month = codes.indexOf("m");
  const day = codes.indexOf("d");
  if (month < 0 || day < 0) return undefined;
  if (year >= 0 && year < month && year < day) return "ymd";
  return day < month ? "dmy" : "mdy";
}

/** The words, units and currencies a format adds to a number: mg in 0.0 "mg". */
export function formatWords(format: NumberFormat): string {
  if (format.kind === "builtin") return builtinDollars.has(format.id) ? "$" : "";
  const added = format.pattern.matchAll(/"([^"]*)"|\\(.)|\[\$([^\]-]*)[^\]]*\]|[_*].|(\$)/g);
  return [...added]
    .map(([, quoted, escaped, currency, dollar]) => quoted ?? escaped ?? currency ?? dollar ?? "")
    .join("")
    .replace(/[^\p{L}\p{N}\p{Sc}%‰°]/gu, "");
}
const builtinDollars = new Set([5, 6, 7, 8, 42, 44]);

/** Whether it shows numbers as days. Undefined when some would show as something else, words or nothing included. */
export function showsDays(format: NumberFormat): boolean | undefined {
  const day = (one: NumberFormat) => /^date/.test(formatKind(one));
  if (format.kind === "builtin") return day(format);
  // The fourth section, and any other with an @, is for text.
  const sections = sectionsOf(format.pattern)
    .slice(0, 3)
    .filter((one) => !one.includes("@"));
  const days = sections.filter((pattern) => day({ kind: "custom", pattern }));
  return days.length === 0 ? false : days.length === sections.length ? true : undefined;
}

/** A pattern's sections without their quoted, escaped and padding characters. */
function sectionsOf(pattern: string): string[] {
  return pattern
    .replace(/"[^"]*"|\\.|_.|\*./g, "")
    .split(";")
    .map((one) => one.trim());
}
const bare = (pattern: string) => sectionsOf(pattern)[0] ?? "";
