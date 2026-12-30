import type { Found, ReadingChoice, ReadingContext } from "./choices.ts";
import { custom, formatKind, general, type NumberFormat } from "./formats.ts";
import type { Decimal, Region } from "./region.ts";

interface Decimals {
  readonly value: number;
  readonly whole: string;
  readonly fraction: string;
  readonly exponent: string | undefined;
  readonly grouped: boolean;
}

/** Reads a number written with this decimal sign and these thousands separators, or nothing. */
export function parseNumber(
  typed: string,
  decimal: Decimal,
  region: Pick<Region, "groups" | "groupSize">,
): Decimals | undefined {
  const match = /^([+\-\u2212]?)([\d.,'\u2019\s]*?)(?:([eE])([+-]?\d+))?$/.exec(typed);
  if (!match) return undefined;
  const [, sign = "", body = "", , exponent] = match;
  const at = body.lastIndexOf(decimal);
  if (at !== body.indexOf(decimal)) return undefined;
  const left = at < 0 ? body : body.slice(0, at);
  const fraction = at < 0 ? "" : body.slice(at + 1);
  if (!/^\d*$/.test(fraction) || (left === "" && fraction === "")) return undefined;
  let whole = left;
  const separator = /[^\d]/.exec(left)?.[0];
  if (separator !== undefined) {
    if (separator === decimal || !region.groups.includes(separator)) return undefined;
    const [head = "", ...tail] = left.split(separator);
    const last = tail.pop() ?? "";
    // No thousands start with a zero, so 0.123 is a decimal number everywhere.
    if (!/^\d{3}$/.test(last) || !/^[1-9]\d{0,2}$/.test(head)) return undefined;
    const inGroupsOf = (size: number) =>
      head.length <= size && tail.every((part) => /^\d+$/.test(part) && part.length === size);
    // India writes 12,34,567, and gets data with 1,234,567.
    if (!inGroupsOf(region.groupSize) && !inGroupsOf(3)) return undefined;
    whole = head + tail.join("") + last;
  }
  const negative = sign === "-" || sign === "\u2212";
  const value = Number(
    `${negative ? "-" : ""}${whole || "0"}.${fraction || "0"}${exponent ? `e${exponent}` : ""}`,
  );
  return {
    value: Object.is(value, -0) ? 0 : value,
    whole,
    fraction,
    exponent,
    grouped: separator !== undefined,
  };
}

const oppositeOf = (decimal: Decimal): Decimal => (decimal === "." ? "," : ".");

export function readNumber(typed: string, context: ReadingContext): Found | undefined {
  const { region } = context;
  const currency = /^([+\-\u2212]?)([$€£¥₪])\s?(\d.*)$/.exec(typed);
  const currencyAfter = /^([+\-\u2212]?\d.*?)(\s?)([$€£¥₪])$/.exec(typed);
  if (currency || currencyAfter) {
    const amount = currency ? `${currency[1]}${currency[3]}` : (currencyAfter?.[1] ?? "");
    if (/[%$€£¥₪]/.test(amount)) return undefined;
    const read = readNumber(amount, { ...context, format: general, identifiers: false });
    const [first] = read?.choices ?? [];
    if (!read || read.stay || first?.value.kind !== "number") return undefined;
    const { choices, doubt } = read;
    const money = (one: ReadingChoice): ReadingChoice => {
      const decimal = one.way === "." || one.way === "," ? one.way : context.decimal;
      const places = parseAny(amount, { ...context, ...(decimal && { decimal }) })?.fraction.length;
      const digits = `#,##0${places ? `.${"0".repeat(places)}` : ""}`;
      const pattern = currency
        ? `"${currency[2]}"${digits}`
        : `${digits}${currencyAfter?.[2] ? " " : ""}"${currencyAfter?.[3]}"`;
      return { ...one, format: custom(pattern), label: choices.length > 1 ? one.label : typed };
    };
    return { choices: choices.map(money), ...(doubt === undefined ? {} : { doubt }) };
  }

  const percent = /^(.*\d)\s?%$/.exec(typed);
  if (percent) {
    const amount = percent[1] ?? "";
    const parsed = parseAny(amount, context);
    if (!parsed || parsed.exponent !== undefined) return undefined;
    if (/^0\d/.test(parsed.whole)) return undefined;
    const choice = (one: Decimals): ReadingChoice => {
      const places = one.fraction.length;
      return {
        as: "number",
        value: { kind: "number", value: shifted(one, -2) },
        ...(formatKind(context.format ?? general) === "percent"
          ? {}
          : { format: custom(`0${places ? `.${"0".repeat(places)}` : ""}%`) }),
        label: typed,
      };
    };
    const way = oppositeOf(region.decimal);
    const other =
      parsed.grouped && context.decimal === undefined
        ? parseNumber(amount, way, { groups: [], groupSize: 3 })
        : undefined;
    // 1.234% has the same two readings as 1.234.
    if (other)
      return {
        doubt: true,
        choices: [
          { ...choice(parsed), way: region.decimal, label: `${plain(parsed.value)}%` },
          { ...choice(other), way, label: `${plain(other.value)}%` },
        ],
      };
    return { choices: [choice(parsed)], doubt: inexact(parsed) };
  }

  // Digits, an E and digits, with no point or sign, is a clone or sample ID far more often than a number.
  if (/^[+-]?\d+e\d+$/i.test(typed)) {
    const value = Number(typed);
    return { stay: true, choices: Number.isFinite(value) ? [scientific(typed, value)] : [] };
  }
  // A phone number, not a sum of money.
  if (/^\+\d{7,}$/.test(typed)) return { stay: true, choices: plainChoices(typed, context) };

  // An exponent with a point or sign can only be a number, in any region.
  if (/e/i.test(typed)) {
    const grouped = parseNumber(typed, region.decimal, region);
    // Its one point or comma is the decimal sign: hardly anyone means 1234e-3 by 1.234e-3.
    const way = oppositeOf(region.decimal);
    const other = parseNumber(typed, way, { groups: [], groupSize: 3 });
    const parsed = other && /[.,]/.test(typed) ? other : grouped;
    if (!parsed) return undefined;
    if (/^0\d/.test(parsed.whole) || !fits(parsed)) return { stay: true, choices: [] };
    const choice = scientific(typed, parsed.value);
    if (!grouped || grouped.value === parsed.value || context.decimal === way)
      return { choices: [choice], doubt: inexact(parsed) };
    const choices = [
      { ...choice, way },
      { ...scientific(typed, grouped.value), way: region.decimal },
    ];
    return context.decimal === "mixed" ? { stay: true, choices } : { doubt: true, choices };
  }

  const regional = parseNumber(typed, region.decimal, region);
  const other = parseNumber(typed, oppositeOf(region.decimal), {
    groups: [region.decimal],
    groupSize: 3,
  });
  if (!regional && !other) return undefined;
  const written = regional ?? other;
  if (!written) return undefined;

  if (/^0\d/.test(written.whole)) return { stay: true, choices: plainChoices(typed, context) };
  if (written.whole.length > 15) return { stay: true, choices: plainChoices(typed, context) };
  if (written.whole === typed && context.identifiers)
    return { stay: true, choices: plainChoices(typed, context) };

  const known = context.decimal;
  if (known !== undefined && /[.,]/.test(typed)) {
    if (known === "mixed")
      return { stay: true, choices: distinct({ regional, other }, typed, context) };
    const parsed = parseNumber(typed, known, {
      groups: known === region.decimal ? region.groups : [region.decimal],
      groupSize: known === region.decimal ? region.groupSize : 3,
    });
    // The column's own data settled which sign is the decimal one, so there is nothing to ask.
    return parsed
      ? { choices: numberChoices(parsed, typed, context), doubt: inexact(parsed) }
      : { stay: true, choices: distinct({ regional, other }, typed, context) };
  }
  // 12.5 where people write 12,5: it may be a number, a date or a code, so it stays as typed.
  if (!regional) return { stay: true, choices: distinct({ other }, typed, context) };
  // "5." is how a list starts as often as it is a number.
  if (typed.endsWith(region.decimal)) return { stay: true, choices: plainChoices(typed, context) };
  if (regional.grouped && other && other.value !== regional.value)
    return { doubt: true, choices: distinct({ regional, other }, typed, context) };
  const choices = numberChoices(regional, typed, context);
  return { choices, ...(inexact(regional) || choices.length > 1 ? { doubt: true } : {}) };
}

function parseAny(typed: string, context: ReadingContext): Decimals | undefined {
  const { region } = context;
  if (context.decimal === "mixed") return undefined;
  const decimal = context.decimal ?? region.decimal;
  return parseNumber(
    typed,
    decimal,
    decimal === region.decimal ? region : { groups: [region.decimal], groupSize: 3 },
  );
}

function plainChoices(typed: string, context: ReadingContext): readonly ReadingChoice[] {
  const parsed = parseNumber(typed, context.region.decimal, context.region);
  if (!parsed || !Number.isFinite(parsed.value)) return [];
  // The label shows what the number would become, so the loss is seen before it is chosen.
  return [
    {
      as: "number",
      value: { kind: "number", value: parsed.value },
      format: general,
      label: plain(parsed.value),
      loses: /^\+|^0\d/.test(typed) || inexact(parsed),
    },
  ];
}

function distinct(
  {
    regional,
    other,
  }: { readonly regional?: Decimals | undefined; readonly other?: Decimals | undefined },
  typed: string,
  context: ReadingContext,
): readonly ReadingChoice[] {
  const { decimal } = context.region;
  const read = (one: Decimals | undefined, way: Decimal): readonly ReadingChoice[] =>
    one
      ? numberChoices(one, typed, context)
          .slice(0, 1)
          .map((choice) => ({ ...choice, way }))
      : [];
  return [
    ...read(regional, decimal),
    ...(other?.value === regional?.value ? [] : read(other, oppositeOf(decimal))),
  ];
}

function numberChoices(
  parsed: Decimals,
  typed: string,
  context: ReadingContext,
): readonly ReadingChoice[] {
  const current = context.format ?? general;
  const kind = formatKind(current);
  const label = `${typed.replace(/^\+/, "").startsWith("-") || typed.startsWith("\u2212") ? "-" : ""}${parsed.whole || "0"}${parsed.fraction ? `.${parsed.fraction}` : ""}`;
  if (kind === "percent") {
    const points = { way: "points", value: shifted(parsed, -2), label: `${label}%` } as const;
    const fraction = {
      way: "fractions",
      value: parsed.value,
      label: `${plain(shifted(parsed, 2))}%`,
    } as const;
    const isPoints =
      context.percent === undefined ? Math.abs(parsed.value) >= 1 : context.percent === "points";
    return (isPoints ? [points, fraction] : [fraction, points]).map((one) => ({
      as: "number",
      way: one.way,
      value: { kind: "number", value: one.value },
      label: one.label,
    }));
  }
  const keep = kind === "number";
  return [
    {
      as: "number",
      value: { kind: "number", value: parsed.value },
      ...(keep ? {} : { format: numberFormat(parsed) }),
      label,
    },
  ];
}

/** A format that shows the number the way it was typed. */
function numberFormat(parsed: Decimals): NumberFormat {
  const zeros = parsed.fraction.endsWith("0") ? parsed.fraction.length : 0;
  if (parsed.grouped)
    return custom(`#,##0${parsed.fraction ? `.${"0".repeat(parsed.fraction.length)}` : ""}`);
  if (zeros && zeros <= 15) return custom(`0.${"0".repeat(zeros)}`);
  // General turns twelve digits and more into 9.78E+12.
  if (parsed.whole.length > 11 && !parsed.fraction) return { kind: "builtin", id: 1 };
  return general;
}

function scientific(typed: string, value: number): ReadingChoice {
  const digits = (/^[^eE]*/.exec(typed)?.[0] ?? "").replace(/\D/g, "").replace(/^0+/, "");
  const places = Math.min(Math.max(digits.length - 1, 0), 14);
  return {
    as: "number",
    value: { kind: "number", value },
    format: custom(`0${places ? `.${"0".repeat(places)}` : ""}E+00`),
    label: value.toExponential(places).replace("e", "E"),
  };
}

function shifted(parsed: Decimals, by: number): number {
  const sign = parsed.value < 0 ? "-" : "";
  return Number(`${sign}${parsed.whole || "0"}.${parsed.fraction || "0"}e${by}`);
}

function fits(parsed: Decimals): boolean {
  if (!Number.isFinite(parsed.value)) return false;
  return parsed.value !== 0 || /^0*$/.test(parsed.whole + parsed.fraction);
}

/** Whether a stored number would hold other digits than the ones typed. */
function inexact(parsed: Decimals): boolean {
  const digits = (parsed.whole + parsed.fraction).replace(/^0+/, "").replace(/0+$/, "");
  if (digits.length <= 15) return false;
  const stored = parsed.value.toExponential().split("e")[0]?.replace(/\D/g, "").replace(/0+$/, "");
  return stored !== digits;
}

export function plain(value: number): string {
  return String(value).replace("e", "E");
}
