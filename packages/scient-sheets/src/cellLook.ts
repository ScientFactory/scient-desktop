import { custom, formatKind, type FormatKind, type NumberFormat } from "./formats.ts";
import type { CellPoint } from "./refs.ts";
import type { Region } from "./region.ts";
import type { Captured } from "./session.ts";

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

/** What of a cell's look `LookChange` can change, each as something to compare. */
const traits = {
  bold: ({ font }) => font.bold ?? false,
  italic: ({ font }) => font.italic ?? false,
  underline: ({ font }) => (font.underline ? (font.underline_style ?? true) : false),
  textColor: ({ font }) => colorOf(font.color),
  fillColor: ({ fill }) =>
    fill === "None" ? null : "Solid" in fill ? colorOf(fill.Solid) : JSON.stringify(fill),
  align: ({ alignment }) => (alignment.h === "General" ? null : (alignment.h ?? null)),
  numberFormat: ({ numberFormat }) => JSON.stringify(numberFormat ?? { kind: "builtin", id: 0 }),
} satisfies Record<string, (look: Captured) => string | boolean | null>;
export type Trait = keyof typeof traits;
const isTrait = (name: string): name is Trait => name in traits;

/** The hex of a color, null for none, or what else the file says, which cannot be set. */
function colorOf(color: Captured["font"]["color"]): string | null {
  if (!color) return null;
  return typeof color === "object" && "Rgb" in color
    ? color.Rgb.toLowerCase()
    : JSON.stringify(color);
}

export const sameTrait = (a: Captured, b: Captured, trait: Trait) =>
  traits[trait](a) === traits[trait](b);
export const traitsOf = (change: LookChange): Trait[] => Object.keys(change).filter(isTrait);

/** Whether a cell looks as this change makes it. */
export function hasLook(look: Captured, change: LookChange): boolean {
  const { bold, italic, underline, textColor, fillColor, align, numberFormat } = change;
  const is = (trait: Trait, wanted: string | boolean | null | undefined) =>
    wanted === undefined || traits[trait](look) === wanted;
  return (
    is("bold", bold) &&
    is("italic", italic) &&
    is("underline", underline) &&
    is("textColor", textColor && textColor.toLowerCase()) &&
    is("fillColor", fillColor && fillColor.toLowerCase()) &&
    (align === undefined || alignments.get(traits.align(look)) === align) &&
    is("numberFormat", numberFormat && JSON.stringify(numberFormat))
  );
}

/** What to change to get from one look to another. Undefined where that takes more than `LookChange` can. */
export function changeBetween(
  was: Captured,
  is: Captured,
): Omit<LookChange, "decimals"> | undefined {
  if (restOf(was) !== restOf(is)) return undefined;
  const differs = (trait: Trait) => !sameTrait(was, is, trait);
  const underline = traits.underline(is);
  const [textColor, fillColor] = [traits.textColor(is), traits.fillColor(is)];
  const align = alignments.get(traits.align(is));
  const format = is.numberFormat;
  const settable = (color: string | null) => color === null || /^#[0-9a-f]{6}$/.test(color);
  if (differs("underline") && typeof underline === "string") return undefined;
  if (differs("textColor") && !settable(textColor)) return undefined;
  if (differs("fillColor") && !settable(fillColor)) return undefined;
  if (differs("align") && align === undefined) return undefined;
  if (differs("numberFormat") && format.kind === "builtin" && !named.has(format.id))
    return undefined;
  return {
    ...(differs("bold") ? { bold: traits.bold(is) } : {}),
    ...(differs("italic") ? { italic: traits.italic(is) } : {}),
    ...(differs("underline") ? { underline: underline === true } : {}),
    ...(differs("textColor") ? { textColor } : {}),
    ...(differs("fillColor") ? { fillColor } : {}),
    ...(differs("align") && align !== undefined ? { align } : {}),
    ...(differs("numberFormat") ? { numberFormat: format } : {}),
  };
}
const alignments = new Map<string | null, Align | null>([
  [null, null],
  ["Left", "left"],
  ["Center", "center"],
  ["Right", "right"],
]);

const restOf = (look: Captured) =>
  JSON.stringify({
    ...look,
    font: {
      ...look.font,
      bold: false,
      italic: false,
      underline: false,
      underline_style: undefined,
      color: null,
    },
    fill: null,
    alignment: { ...look.alignment, h: null },
    numberFormat: null,
    quotePrefix: look.quotePrefix ?? false,
  });
