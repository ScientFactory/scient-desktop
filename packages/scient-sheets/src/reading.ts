import type { Reading, ReadingChoice, ReadingContext } from "./choices.ts";
import { formatKind } from "./formats.ts";
import { readNumber } from "./numbers.ts";
import { readDate, readTime } from "./times.ts";

const ignorable = /[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069\ufeff]/g;
const quotedOrIgnorable = new RegExp(`("[^"]*"|'[^']*')|${ignorable.source}`, "g");
const errors = new Set(["#N/A", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#NULL!"]);

/** Decides what typed or pasted characters mean. Never guesses silently: every doubt is in `others`. */
export function readTyped(input: string, context: ReadingContext): Reading {
  if (input === "") return { as: "empty", value: { kind: "empty" }, label: "", others: [] };
  if (context.apostrophe && input.startsWith("'") && input.length > 1)
    return { ...text(input.slice(1)), protect: true, others: [] };
  const { format } = context;
  // The mark is written with the value, so that a marked column goes on however far it grows.
  if (format && formatKind(format) === "text") return { ...text(input), format, others: [] };

  const typed = input.replace(ignorable, "").trim();
  if (/^=[^=\s]/.test(typed)) {
    // The text and names inside quotes are the formula's own, marks of direction and all.
    const formula = input
      .replace(quotedOrIgnorable, (_, quoted: string | undefined) => quoted ?? "")
      .trim()
      .slice(1);
    return { as: "formula", value: { kind: "formula", formula }, label: `=${formula}`, others: [] };
  }
  if (/^(true|false)$/i.test(typed)) {
    const value = typed.toLowerCase() === "true";
    const label = value ? "TRUE" : "FALSE";
    return {
      as: "logical",
      value: { kind: "bool", value },
      label,
      others: typed === label ? [] : [text(input)],
    };
  }
  if (errors.has(typed))
    return { as: "error", value: { kind: "error", value: typed }, label: typed, others: [] };

  const found =
    readNumber(typed, context) ?? readDate(typed, context) ?? readTime(typed, context) ?? undefined;
  if (!found) return { ...text(input), others: [] };
  if (found.stay) return { ...text(input), others: found.choices };
  const [first, ...rest] = found.choices;
  if (!first) return { ...text(input), others: [] };
  return { ...first, others: found.doubt ? [...rest, text(input)] : rest };
}

function text(value: string): ReadingChoice {
  return {
    as: "text",
    value: { kind: "text", value },
    ...(excelWouldConvert(value) ? { protect: true } : {}),
    label: value,
  };
}

const monthLike =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const convertible = [
  /^[=+\-@']/,
  /^(?:true|false|#.*)$/i,
  // Numbers in any region's writing, with a sign, percent, currency or brackets.
  /^[([\s]*[+\u2212$€£¥₪-]*[\s]*[\d.,'\u2019\s]*\d[\d.,'\u2019\s]*(?:e[+-]?\d+)?[\s%$€£¥₪)]*$/i,
  // Dates, fractions and times.
  /^\d{1,4}\s*[/.-]\s*\d{1,4}(?:\s*[/.-]\s*\d{1,4})?(?:[\sT].*)?$/,
  /^\d+\s+\d+\/\d+$/,
  /^\d+:\d*(?::\d*)?(?:\.\d+)?\s*(?:[ap]m?)?$/i,
  /^\d+\s*[ap]m?$/i,
  new RegExp(`^${monthLike}[\\s\\-/.,]*\\d+(?:[\\s\\-/.,]+\\d+)?$`, "i"),
  new RegExp(`^\\d+[\\s\\-/.]*${monthLike}(?:[\\s\\-/.,]*\\d+)?$`, "i"),
];

/** Whether Excel, in any region, could read this text as something else when the cell is entered again. */
export function excelWouldConvert(value: string): boolean {
  return value.length <= 60 && convertible.some((pattern) => pattern.test(value.trim()));
}
