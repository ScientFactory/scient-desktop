import type { NumberFormat } from "./formats.ts";
import type { CellValue, Reading, ReadingChoice, ReadingContext } from "./choices.ts";
import { plain } from "./numbers.ts";
import { readTyped } from "./reading.ts";
import { type CellBox, type CellPoint, inBox, parseBox } from "./refs.ts";
import { children, type XmlElement, rootElement, textOf } from "./xml.ts";

/** A drop-down or limit the workbook puts on some cells. */
export interface CellRule {
  readonly boxes: readonly CellBox[];
  readonly type: "list" | "whole" | "decimal" | "date" | "time" | "textLength" | "custom";
  readonly operator: string;
  readonly formula1: string;
  readonly formula2: string;
  readonly allowBlank: boolean;
  /** `stop` refuses; Excel lets `warning` and `information` through after asking. */
  readonly style: "stop" | "warning" | "information";
  /** Off when the workbook's author chose that anything may be entered. */
  readonly enforced: boolean;
  readonly dropDown: boolean;
  readonly message?: string;
}

const types = new Set(["list", "whole", "decimal", "date", "time", "textLength", "custom"]);

/** Reads a sheet's rules, both the ordinary ones and those Excel 2010 and later keep in an extension. */
export function readRules(sheet: string): readonly CellRule[] {
  if (!sheet.includes("dataValidation")) return [];
  const root = rootElement(sheet);
  const rules: CellRule[] = [];
  const collect = (from: XmlElement) => {
    for (const element of children(sheet, from.contentStart, from.contentEnd)) {
      if (element.name === "sheetData") continue;
      if (element.name === "dataValidation") rules.push(...readRule(sheet, element));
      else if (["dataValidations", "extLst", "ext"].includes(element.name)) collect(element);
    }
  };
  collect(root);
  return rules;
}

function readRule(sheet: string, element: XmlElement): CellRule[] {
  const { attributes } = element;
  const type = attributes.get("type") ?? "none";
  if (!types.has(type)) return [];
  let reference = attributes.get("sqref") ?? "";
  let formula1 = "";
  let formula2 = "";
  for (const part of children(sheet, element.contentStart, element.contentEnd)) {
    if (part.name === "formula1") formula1 = textOf(sheet, part).trim();
    else if (part.name === "formula2") formula2 = textOf(sheet, part).trim();
    else if (part.name === "sqref") reference = textOf(sheet, part).trim();
  }
  const on = (name: string) => ["1", "true"].includes(attributes.get(name) ?? "");
  const style = attributes.get("errorStyle");
  const message = attributes.get("error");
  return [
    {
      boxes: reference.split(/\s+/).flatMap((box) => parseBox(box) ?? []),
      type: type as CellRule["type"],
      operator: attributes.get("operator") ?? "between",
      formula1,
      formula2,
      allowBlank: on("allowBlank"),
      style: style === "warning" || style === "information" ? style : "stop",
      enforced: on("showErrorMessage"),
      // The attribute is named backwards: Excel writes showDropDown="1" to hide the arrow.
      dropDown: type === "list" && !on("showDropDown"),
      ...(message ? { message } : {}),
    },
  ];
}

export function ruleAt(rules: readonly CellRule[], cell: CellPoint): CellRule | undefined {
  return rules.find((rule) => rule.boxes.some((box) => inBox(cell, box)));
}

/** A value a rule refers to, with what its cell shows. */
export interface ListedValue {
  readonly value: CellValue;
  readonly shown: string;
  readonly format?: NumberFormat;
}

/** Reads the cells a rule names, or nothing when the reference is more than a plain range. */
export type ReadReference = (reference: string) => readonly ListedValue[] | undefined;

export function listValues(
  rule: CellRule,
  read: ReadReference,
): readonly ListedValue[] | undefined {
  if (rule.type !== "list") return undefined;
  const literal = /^"([\s\S]*)"$/.exec(rule.formula1);
  if (literal)
    return (literal[1] ?? "")
      .replaceAll('""', '"')
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item !== "")
      .map((shown) => ({ value: { kind: "text", value: shown }, shown }));
  return read(rule.formula1)?.filter(({ value }) => value.kind !== "empty");
}

export type Verdict =
  | { readonly kind: "ok"; readonly reading: Reading }
  | { readonly kind: "refused"; readonly reason: string }
  /** The rule needs a formula nobody evaluated, or the file only warns. The value went in. */
  | { readonly kind: "unchecked"; readonly reading: Reading; readonly reason: string };

/** What goes in a cell. Without `input` nobody typed it, and it is only that very value. */
interface Entered {
  readonly input?: string;
  /** The item of the list that was chosen. */
  readonly item?: number;
  readonly reading: Reading;
}

/**
 * Holds a reading against the cell's rule. A list decides which reading of its own items is meant, so 1/2 or 00123
 * is that item, but never makes another value of what was typed; and when one reading of doubtful input is allowed
 * and the other is not, the allowed one is it.
 */
export function checkRule(
  rule: CellRule,
  { input, item, reading }: Entered,
  read: ReadReference,
  context: ReadingContext,
): Verdict {
  if (reading.value.kind === "empty") {
    // Excel never refuses clearing a cell, whatever the rule says about blanks.
    return { kind: "ok", reading };
  }
  const ok = { kind: "ok", reading } as const;
  // Excel checks what is typed, and never what a formula gives.
  if (reading.value.kind === "formula") return ok;
  const refuse = (reason: string): Verdict => {
    if (!rule.enforced) return ok;
    const text = rule.message ?? reason;
    return rule.style === "stop"
      ? { kind: "refused", reason: text }
      : { kind: "unchecked", reading, reason: text };
  };

  if (rule.type === "list") {
    const items = listValues(rule, read);
    if (!items) return { kind: "unchecked", reading, reason: "The list could not be read" };
    const typed = (input ?? shown(reading)).trim();
    const allowed = `Allowed: ${preview(items)}`;
    const another = "The file writes this value another way";
    if (rule.formula1.startsWith('"')) {
      // Excel compares a list written in the rule by case.
      const one =
        items.find((each) => each.shown === typed) ??
        items.find((each) => writes(each.shown, reading.value));
      if (!one) return refuse(allowed);
      const again = readTyped(one.shown, context);
      const means = again.others.length === 0 ? again : { ...asText(one.shown), others: [] };
      if (input !== undefined) return { kind: "ok", reading: means };
      return equal(means.value, reading.value) ? ok : refuse(another);
    }
    if (input === undefined) {
      if (items.some((one) => equal(one.value, reading.value) || inOtherCase(one, reading.value)))
        return ok;
      return refuse(items.some((one) => one.shown === typed) ? another : allowed);
    }
    const picked = item === undefined ? undefined : items[item];
    if (picked?.shown === input) return { kind: "ok", reading: { ...asValue(picked), others: [] } };
    const alike = items.filter((one) => one.shown === typed);
    for (const one of [...alike, ...items]) {
      const readings = one.shown === typed ? [reading, ...reading.others] : [reading];
      const meant =
        one.shown === typed && one.value.kind === "text"
          ? one
          : readings.find(({ value }) => equal(one.value, value));
      if (meant)
        return { kind: "ok", reading: { ...asValue(one), value: meant.value, others: [] } };
    }
    if (items.some((one) => inOtherCase(one, { kind: "text", value: typed })))
      return { kind: "ok", reading: { ...asText(typed), others: [] } };
    // What is shown can be rounded, so it is not taken for the value behind it.
    return refuse(alike.length > 0 ? `Another value of the list shows as ${typed}` : allowed);
  }

  if (rule.type === "custom")
    return { kind: "unchecked", reading, reason: "The file checks this cell with a formula" };

  const bounds = [rule.formula1, rule.formula2].map((formula) => bound(formula, read));
  const between = rule.operator === "between" || rule.operator === "notBetween";
  const [low, high] = bounds;
  if (low === undefined || (between && high === undefined))
    return { kind: "unchecked", reading, reason: "The limit could not be read" };
  const allowed = (choice: ReadingChoice): boolean => {
    const value = measured(rule.type, choice);
    return value !== undefined && holds(rule.operator, value, low, high ?? low);
  };
  if (allowed(reading)) return ok;
  const other = reading.others.find(allowed);
  if (other?.loses && rule.enforced)
    return { kind: "refused", reason: `${shown(reading)} would become ${other.label} here` };
  if (other && rule.enforced)
    return {
      kind: "ok",
      reading: { ...other, others: reading.others.filter((one) => one !== other) },
    };
  return refuse(limitText(rule, low, high ?? low));
}

function asText(value: string): ReadingChoice {
  return { as: "text", value: { kind: "text", value }, protect: true, label: value };
}

function asValue(item: ListedValue): ReadingChoice {
  if (item.value.kind === "text") return asText(item.value.value);
  return {
    as: item.value.kind === "bool" ? "logical" : "number",
    value: item.value,
    ...(item.format ? { format: item.format } : {}),
    label: item.shown,
  };
}

function shown(reading: ReadingChoice): string {
  const { value } = reading;
  return value.kind === "text"
    ? value.value
    : value.kind === "number"
      ? plain(value.value)
      : reading.label;
}

/** Excel tells numbers apart by their first 15 digits. */
const digits15 = (value: number) => Number(value.toPrecision(15));

function equal(a: CellValue, b: CellValue): boolean {
  if (a.kind === "number" && b.kind === "number") return digits15(a.value) === digits15(b.value);
  return a.kind === b.kind && "value" in a && "value" in b && a.value === b.value;
}

/** Excel does not mind the case where a list is kept in cells. */
function inOtherCase({ value: item }: ListedValue, value: CellValue): boolean {
  if (item.kind !== "text" || value.kind !== "text") return false;
  return item.value.toLowerCase() === value.value.toLowerCase();
}

/** Whether an item of a list written in the rule is this number. */
const writes = (item: string, value: CellValue): boolean =>
  value.kind === "number" &&
  /^-?\d+(\.\d+)?$/.test(item) &&
  !/^0\d/.test(item) &&
  Number(item) === value.value;

function bound(formula: string, read: ReadReference): number | undefined {
  if (formula === "") return undefined;
  if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(formula)) return Number(formula);
  const cells = read(formula);
  const value = cells?.length === 1 ? cells[0]?.value : undefined;
  return value?.kind === "number" ? value.value : undefined;
}

function measured(type: CellRule["type"], { value }: ReadingChoice): number | undefined {
  if (type === "textLength")
    return value.kind === "text"
      ? value.value.length
      : value.kind === "number"
        ? plain(value.value).length
        : undefined;
  if (value.kind !== "number") return undefined;
  return type === "whole" && !Number.isInteger(value.value) ? undefined : value.value;
}

function holds(operator: string, value: number, low: number, high: number): boolean {
  switch (operator) {
    case "notBetween":
      return value < low || value > high;
    case "equal":
      return value === low;
    case "notEqual":
      return value !== low;
    case "greaterThan":
      return value > low;
    case "greaterThanOrEqual":
      return value >= low;
    case "lessThan":
      return value < low;
    case "lessThanOrEqual":
      return value <= low;
    default:
      return value >= low && value <= high;
  }
}

const signs: Record<string, string> = {
  equal: "=",
  notEqual: "≠",
  greaterThan: ">",
  greaterThanOrEqual: "≥",
  lessThan: "<",
  lessThanOrEqual: "≤",
};

function limitText(rule: CellRule, low: number, high: number): string {
  const kinds = {
    whole: "a whole number",
    decimal: "a number",
    date: "a date",
    time: "a time",
    textLength: "text of length",
  };
  const kind = kinds[rule.type as keyof typeof kinds];
  // A date limit is stored as a day count, which would mean nothing on screen.
  if (rule.type === "date" || rule.type === "time")
    return `Allowed: ${kind} within the file's limits`;
  const limits =
    rule.operator === "between"
      ? `${low}–${high}`
      : rule.operator === "notBetween"
        ? `outside ${low}–${high}`
        : `${signs[rule.operator] ?? ""} ${low}`;
  return `Allowed: ${kind} ${limits}`;
}

function preview(items: readonly ListedValue[]): string {
  const names = items.slice(0, 6).map((item) => item.shown);
  return `${names.join(", ")}${items.length > names.length ? ", …" : ""}`;
}
