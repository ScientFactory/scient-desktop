import { dateSerial, monthLength, serialDate } from "./dates.ts";
import { formatKind, type NumberFormat } from "./formats.ts";
import type { CellValue } from "./choices.ts";

export interface FillCell {
  readonly value: CellValue;
  readonly format: NumberFormat;
}

/** What one cell of the filled range takes: a copy of a source cell, or the next value of a series. */
export type Filled =
  | { readonly kind: "copy"; readonly from: number }
  | { readonly kind: "next"; readonly from: number; readonly value: CellValue };

export type FillHow = "auto" | "copy" | "series";

/**
 * Continues one row or column of source cells. `auto` continues only a pattern the cells themselves show, two or
 * more equal steps, and copies otherwise, so one BRCA1 never becomes BRCA2.
 * `backwards` fills up or left of the source; the first result is then the one nearest the source.
 */
export function fillLine(
  source: readonly FillCell[],
  count: number,
  options: {
    readonly how?: FillHow;
    readonly backwards?: boolean;
    readonly date1904?: boolean;
  } = {},
): readonly Filled[] {
  const { how = "auto", backwards = false, date1904 = false } = options;
  const line = backwards ? source.toReversed() : source;
  const origin = (index: number) => (backwards ? source.length - 1 - index : index);
  const next = how === "copy" ? undefined : series(line, how === "series", backwards, date1904);
  return Array.from({ length: count }, (_, index) => {
    const from = origin(index % source.length);
    const value = next?.(index + 1);
    return value ? { kind: "next", from, value } : { kind: "copy", from };
  });
}

type Series = (step: number) => CellValue | undefined;

function series(
  line: readonly FillCell[],
  asked: boolean,
  backwards: boolean,
  date1904: boolean,
): Series | undefined {
  if (line.length === 0 || (line.length === 1 && !asked)) return undefined;
  const one = backwards ? -1 : 1;

  const numbers = line.flatMap(({ value }) => (value.kind === "number" ? [value.value] : []));
  if (numbers.length === line.length) {
    const last = numbers.at(-1) ?? 0;
    const dates = line.every(({ format }) => ["date", "datetime"].includes(formatKind(format)));
    if (dates && line.length > 1) {
      const months = monthSeries(numbers, date1904);
      if (months) return months;
    }
    const places = Math.max(...numbers.map(decimals));
    if (places > 15) return undefined;
    const step = line.length === 1 ? one : round(last - (numbers.at(-2) ?? 0), places);
    const even = numbers.every(
      (value, index) => index === 0 || round(value - (numbers[index - 1] ?? 0), places) === step,
    );
    // Two equal numbers are a value to repeat, not a series.
    if (!even || step === 0) return undefined;
    return (index) => ({ kind: "number", value: round(last + step * index, places) });
  }

  const codes = line.map(({ value }) =>
    value.kind === "text" ? /^(.*?)(\d{1,15})$/s.exec(value.value) : null,
  );
  const [first] = codes;
  if (!first || !codes.every((code) => code !== null && code[1] === first[1])) return undefined;
  const digits = codes.map((code) => code?.[2] ?? "");
  const width = Math.max(...digits.map((part) => part.length));
  const padded = digits.some((part) => part.length > 1 && part.startsWith("0"));
  // S01 followed by S2 has no one way to go on.
  if (padded && !digits.every((part) => part.length === width)) return undefined;
  const values = digits.map(Number);
  const last = values.at(-1) ?? 0;
  const step = values.length === 1 ? one : last - (values.at(-2) ?? 0);
  if (step === 0) return undefined;
  if (!values.every((value, index) => index === 0 || value - (values[index - 1] ?? 0) === step))
    return undefined;
  return (index) => {
    const value = last + step * index;
    if (value < 0 || value > 999_999_999_999_999) return undefined;
    return {
      kind: "text",
      value: `${first[1]}${padded ? String(value).padStart(width, "0") : value}`,
    };
  };
}

/** 31 Jan, 28 Feb … or 5 Mar, 5 Apr …: the same day of each month, or the last one. */
function monthSeries(numbers: readonly number[], date1904: boolean): Series | undefined {
  if (!numbers.every(Number.isInteger)) return undefined;
  const dates = numbers.flatMap((value) => serialDate(value, date1904) ?? []);
  if (dates.length !== numbers.length) return undefined;
  const lengths = dates.map(({ year, month }) => monthLength(year, month));
  const day = Math.max(...dates.map((date) => date.day));
  if (!dates.every((date, index) => date.day === Math.min(day, lengths[index] ?? 31)))
    return undefined;
  const months = dates.map(({ year, month }) => year * 12 + month - 1);
  const last = months.at(-1) ?? 0;
  const step = last - (months.at(-2) ?? 0);
  if (step === 0) return undefined;
  if (!months.every((value, index) => index === 0 || value - (months[index - 1] ?? 0) === step))
    return undefined;
  return (index) => {
    const at = last + step * index;
    const year = Math.floor(at / 12);
    const month = (at % 12) + 1;
    const end = monthLength(year, month);
    const value = dateSerial({ year, month, day: Math.min(day, end) }, date1904);
    return value === undefined ? undefined : { kind: "number", value };
  };
}

function decimals(value: number): number {
  const [digits = "", exponent = "0"] = String(value).split("e");
  return Math.max(0, (digits.split(".")[1]?.length ?? 0) - Number(exponent));
}

function round(value: number, places: number): number {
  return Number(value.toFixed(Math.min(places, 15)));
}
