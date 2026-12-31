import { custom, formatKind, type FormatKind, type NumberFormat } from "./formats.ts";
import type { CellPoint } from "./refs.ts";
import type { Region } from "./region.ts";

/** What to change of how cells look. What is left out stays, and null takes back what was set. */
export interface LookChange {
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  /** As #RRGGBB. */
  readonly textColor?: string | null;
  readonly fillColor?: string | null;
  readonly align?: Align | null;
  readonly numberFormat?: NumberFormat;
  /** One decimal more or fewer than each number shows now. */
  readonly decimals?: 1 | -1;
}
/** Gives cells what this one does not have, or takes it from them. */
export interface LookToggle {
  readonly toggle: "bold" | "italic" | "underline";
  readonly as: CellPoint;
}
export type Align = "left" | "center" | "right";

/** How a cell looks, as far as `LookChange` can change it. */
export interface CellLook {
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly textColor: string | undefined;
  readonly fillColor: string | undefined;
  /** Undefined where the value decides: words to the left, numbers to the right. */
  readonly align: Align | undefined;
  readonly number: FormatKind | "scientific";
}

/** What a number format shows, as someone would call it. */
export function numberLook(format: NumberFormat): CellLook["number"] {
  const kind = formatKind(format);
  const pattern = format.kind === "custom" ? format.pattern : written.get(format.id);
  return kind === "number" && /[#0?]E[+-]/i.test(pattern ?? "") ? "scientific" : kind;
}

/** The date format of a region. Excel's own would show the days and months of another computer in its order. */
export function regionalDate(region: Region): string {
  if (region.dateOrder === "ymd") return "yyyy-mm-dd";
  if (region.dateOrder === "mdy") return "mm/dd/yyyy";
  return region.dottedDates ? "dd.mm.yyyy" : "dd/mm/yyyy";
}

/** The part of a change that is about the font, the fill and the alignment, as the engine takes it. */
export function stylePatch(change: LookChange): object | undefined {
  const { bold, italic, underline, textColor, fillColor, align } = change;
  const clear = [
    ...(textColor === null ? ["textColor"] : []),
    ...(fillColor === null ? ["fillColor"] : []),
    ...(align === null ? ["horizontalAlignment"] : []),
  ];
  const patch = {
    ...(bold === undefined ? {} : { bold }),
    ...(italic === undefined ? {} : { italic }),
    ...(underline === undefined ? {} : { underline }),
    ...(textColor ? { textColor } : {}),
    ...(fillColor ? { fillColor } : {}),
    ...(align ? { horizontalAlignment: align } : {}),
    ...(clear.length > 0 ? { clear } : {}),
  };
  return Object.keys(patch).length > 0 ? patch : undefined;
}

// Built-in formats the engine sets by name. Written out as patterns they would be others than Excel's own.
const named = new Map([
  [0, "automatic"],
  [4, "number"],
  [10, "percent"],
  [11, "scientific"],
  [14, "date"],
  [49, "plainText"],
]);
export function formatChange(format: NumberFormat): object {
  if (format.kind === "custom") return { type: "custom", pattern: format.pattern };
  const name = named.get(format.id);
  if (name === undefined) throw new Error(`Number format ${format.id} cannot be set`);
  return { type: name };
}

// What the built-in number formats stand for (ECMA-376 part 1, 18.8.30). The ones for money follow each computer's region.
const written = new Map([
  [0, "General"],
  [1, "0"],
  [2, "0.00"],
  [3, "#,##0"],
  [4, "#,##0.00"],
  [9, "0%"],
  [10, "0.00%"],
  [11, "0.00E+00"],
  [37, "#,##0;(#,##0)"],
  [38, "#,##0;[Red](#,##0)"],
  [39, "#,##0.00;(#,##0.00)"],
  [40, "#,##0.00;[Red](#,##0.00)"],
  [48, "##0.0E+0"],
]);

const mostDecimals = 30;

/**
 * The format with one decimal more or fewer. Undefined where that means nothing, as for dates, words and fractions.
 * `shown` is how many decimals a number has now where its format leaves that open.
 */
export function withDecimals(
  format: NumberFormat,
  by: 1 | -1,
  shown: number,
): NumberFormat | undefined {
  const pattern = format.kind === "custom" ? format.pattern : written.get(format.id);
  if (pattern === undefined) return undefined;
  // Words, colors and padding are blanked out, so that a 0 in them is not taken for the number's.
  const codes = pattern.replace(/"[^"]*"?|\\.|[_*].|\[[^\]]*\]/g, (text) =>
    "\0".repeat(text.length),
  );
  let start = 0;
  const sections = codes.split(";").map((section) => {
    const own = pattern.slice(start, start + section.length);
    start += section.length + 1;
    return sectionWithDecimals(own, section, by, shown);
  });
  const next = sections.join(";");
  return next === pattern ? undefined : custom(next);
}

/** `codes` is the section with everything blanked out that is not about the number. */
function sectionWithDecimals(section: string, codes: string, by: 1 | -1, shown: number): string {
  const put = (at: number, length: number, text: string) =>
    section.slice(0, at) + text + section.slice(at + length);
  const open = /general/i.exec(codes);
  if (open) return put(open.index, open[0].length, places("0", Math.max(0, shown + by)));
  const plain = codes.replace(/E[+-][#0?]+/i, (text) => "\0".repeat(text.length));
  // Dates, times and fractions.
  if (/[a-z/]/i.test(plain)) return section;
  const numbers = [...plain.matchAll(/[#0?][#0?,]*(?:\.[#0?]*)?|\.[#0?]+/g)];
  const [number] = numbers;
  // Digits in several groups are a code such as 000-00-0000, and a lone ?? only pads.
  if (!number || numbers.length > 1 || !/[#0]/.test(number[0])) return section;
  const [, whole = "", scale = "", decimals = ""] = /^(.*?)(,*)(?:\.(.*))?$/.exec(number[0]) ?? [];
  if (by > 0 ? decimals.length >= mostDecimals : decimals.length === 0) return section;
  const kept = by > 0 ? `${decimals}0` : decimals.slice(0, -1);
  const digits = kept === "" ? whole || "0" : `${whole}.${kept}`;
  return put(number.index, number[0].length, digits + scale);
}

const places = (number: string, count: number) =>
  count === 0 ? number : `${number}.${"0".repeat(Math.min(count, mostDecimals))}`;
