import { formatDateOrder, formatKind, general, type NumberFormat } from "./formats.ts";
import type { CellValue, ReadingContext } from "./choices.ts";
import { parseNumber, readNumber } from "./numbers.ts";
import type { DateOrder, Decimal, Region } from "./region.ts";

/** What a column tells about how to read the next value in it. */
export type ColumnEvidence = Pick<
  ReadingContext,
  "identifiers" | "dateOrder" | "decimal" | "dateFormat" | "times" | "percent"
>;

/** A cell the column already holds. */
export interface ColumnCell {
  readonly value: CellValue;
  readonly format: NumberFormat;
}

/** Reads the cells around the one being filled, nearest first. */
export function existingEvidence(cells: readonly ColumnCell[]): ColumnEvidence {
  let digitsAsText = 0;
  let numbers = 0;
  let dateFormat: NumberFormat | undefined;
  let times: boolean | undefined;
  for (const { value, format } of cells) {
    if (value.kind === "text") {
      if (/^\d+$/.test(value.value)) digitsAsText++;
      continue;
    }
    if (value.kind !== "number") continue;
    const kind = formatKind(format);
    if (kind === "date" || kind === "datetime") dateFormat ??= format;
    else if (kind === "time" || kind === "duration") times = true;
    else numbers++;
  }
  const dateOrder = dateFormat && formatDateOrder(dateFormat);
  return {
    // One number among text digits means the column is mixed, and then nothing is settled.
    ...(digitsAsText > 0 && numbers === 0 ? { identifiers: true } : {}),
    ...(dateFormat ? { dateFormat } : {}),
    ...(dateOrder ? { dateOrder } : {}),
    ...(times ? { times } : {}),
  };
}

const slashed = /^(\d{1,2})([/-])(\d{1,2})\2(\d{4}|\d{2})(?:\D.*)?$/;

/**
 * Reads a pasted or imported column as a whole: what is certain in one of its values settles the doubtful ones.
 * A column that contradicts itself is `mixed`, and its doubtful values stay text.
 */
export function blockEvidence(
  values: readonly string[],
  region: Region,
  format: NumberFormat = general,
): ColumnEvidence {
  let point = 0;
  let comma = 0;
  let dmy = 0;
  let mdy = 0;
  let identifiers = 0;
  let large = 0;
  let times = 0;
  let shortTimes = 0;
  for (const raw of values) {
    const value = raw.trim();
    if (value === "" || !/^[+\-\u2212$€£¥₪\d.,]/.test(value)) continue;
    const date = slashed.exec(value);
    if (date) {
      // 2-5-26 is not read as a date, so it says nothing about how dates are written.
      if (date[2] === "-" && date[4]?.length === 2) continue;
      if (Number(date[1]) > 12 && Number(date[3]) <= 12) dmy++;
      if (Number(date[3]) > 12 && Number(date[1]) <= 12) mdy++;
      continue;
    }
    if (/^0\d+$/.test(value) || /^\d+e\d+$/i.test(value) || /^\d{16,}$/.test(value)) {
      identifiers++;
      continue;
    }
    if (/^\d+:\d{2}$/.test(value)) shortTimes++;
    else if (/^\d+:\d{2}:\d{2}/.test(value)) times++;
    const decimal = decimalSign(value, region);
    // What is no number itself, like $1.234%, says nothing about the others.
    const counts = decimal && readNumber(value, { region, decimal })?.choices.length;
    if (counts && decimal === ".") point++;
    if (counts && decimal === ",") comma++;
    if (Math.abs(Number(value.replace(",", "."))) >= 1) large++;
  }
  const decimal: Decimal | "mixed" | undefined =
    point && comma ? "mixed" : point ? "." : comma ? "," : undefined;
  const dateOrder: DateOrder | "mixed" | undefined =
    dmy && mdy ? "mixed" : dmy ? "dmy" : mdy ? "mdy" : undefined;
  return {
    // Measurements have decimals and identifiers do not, so 1e5 among measurements settles nothing.
    ...(identifiers && !decimal ? { identifiers: true } : {}),
    ...(decimal ? { decimal } : {}),
    ...(dateOrder ? { dateOrder } : {}),
    ...(times && shortTimes ? { times: true } : {}),
    ...(formatKind(format) === "percent" ? { percent: large ? "points" : "fractions" } : {}),
  };
}

/** The decimal sign that goes with how a number is written; nothing for 1,234 or 1.234, which may be thousands. */
function decimalSign(value: string, region: Region): Decimal | undefined {
  const number = value.replace(/^[+\-\u2212]?[$€£¥₪]?\s?/, "").replace(/\s?[%$€£¥₪]$/, "");
  const groups = [
    ...region.groups.filter((group) => group !== "." && group !== ","),
    " ",
    "\u00a0",
  ];
  const asPoint = parseNumber(number, ".", {
    groups: [",", ...groups],
    groupSize: region.groupSize,
  });
  const asComma = parseNumber(number, ",", {
    groups: [".", ...groups],
    groupSize: region.groupSize,
  });
  if (!/[.,]/.test(number)) return undefined;
  // One way to read it settles it, also when its signs only part thousands: 1.234.567 leaves the comma for decimals.
  if (asPoint && !asComma) return ".";
  if (asComma && !asPoint) return ",";
  // 1.234 can be read both ways and settles nothing. With an exponent its sign is the decimal one.
  if (asPoint && asComma && /e/i.test(number)) return number.includes(".") ? "." : ",";
  return undefined;
}

/** Puts what is known about a column together. What the new values prove outweighs what the column suggests. */
export function mergeEvidence(existing: ColumnEvidence, block: ColumnEvidence): ColumnEvidence {
  return { ...existing, ...block };
}
