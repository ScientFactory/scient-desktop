import {
  CannotMove,
  type FormulaPlace,
  isDeleted,
  type LineChange,
  movedFormula,
  movedLine,
  seenFrom,
  shiftFormula,
  spanOf,
  withSpan,
} from "./lines.ts";
import { boxName, type CellBox, lastCol, lastRow, parseBox } from "./refs.ts";
import { type Attributes, remade } from "./rewrite.ts";
import { child, children, encodeXml, textOf, type XmlElement } from "./xml.ts";

/** Cells with one rule, and the rule's formulas as its first cell reads them. */
interface RulePart {
  readonly boxes: readonly CellBox[];
  readonly formulas: readonly string[];
}

export type MoveFormula = (text: string, place: FormulaPlace) => string;

const mostParts = 100;

export function readBoxes(sqref: string): CellBox[] {
  return sqref
    .trim()
    .split(/\s+/)
    .map((one) => {
      const box = parseBox(one);
      if (!box) throw new CannotMove("unknown", sqref);
      return box;
    });
}

export const boxNames = (boxes: readonly CellBox[]) => boxes.map(boxName).join(" ");

/**
 * Where the cells of a conditional format or a validation go. Its formulas are written as the first cell reads them.
 * Where the cells around the change need other ones, the rule becomes several, as it does in Excel.
 */
function movedRule(
  boxes: readonly CellBox[],
  formulas: readonly string[],
  change: LineChange,
  place: FormulaPlace,
): RulePart[] {
  const { axis, at, count, kind } = change;
  const end = axis === "row" ? lastRow : lastCol;
  const top = Math.min(...boxes.map((box) => box.top));
  const left = Math.min(...boxes.map((box) => box.left));
  const base = axis === "row" ? top : left;
  // A formula can read otherwise from here on.
  const cuts = new Set([at, ...(kind === "remove" ? [at + count] : [])]);
  for (const formula of formulas)
    for (const offset of seenFrom(formula, base, axis).offsets)
      for (const away of [offset, offset - end - 1, offset + end + 1])
        if (kind === "insert") cuts.add(at - away);
        else if (at - away <= end && at + count - away >= 0)
          for (let line = at - away; line <= at + count - away; line++) cuts.add(line);
  const starts = [...cuts].toSorted((a, b) => a - b);
  const seen = new Map<string, { line: number; texts: readonly string[]; boxes: CellBox[] }>();
  for (const box of boxes) {
    const [first, last] = spanOf(axis, box);
    const from = [first, ...starts.filter((line) => line > first && line <= last)];
    for (const [index, start] of from.entries()) {
      const stop = (from[index + 1] ?? last + 1) - 1;
      if (place.own && isDeleted(change, start)) continue;
      const line = place.own ? movedLine(change, start) : start;
      if (line > end) continue;
      const by = start - base;
      const shift = axis === "row" ? { rows: by, columns: 0 } : { rows: 0, columns: by };
      const texts = formulas.map(
        (one) => movedFormula(shiftFormula(one, shift), change, place).text,
      );
      const key = texts.map((one) => seenFrom(one, line, axis).key).join("\n");
      // New lines get what the line before them has.
      const more = place.own && kind === "insert" && stop === at - 1 ? count : 0;
      const until = Math.min(end, (place.own ? movedLine(change, stop) : stop) + more);
      const known = seen.get(key) ?? { line, texts, boxes: [] };
      const before = known.boxes.at(-1);
      const next = withSpan(axis, box, [line, until]);
      const [begun = 0, ended = -2] = before ? spanOf(axis, before) : [];
      if (before && ended === line - 1 && sameAcross(axis, before, next))
        known.boxes[known.boxes.length - 1] = withSpan(axis, before, [begun, until]);
      else known.boxes.push(next);
      seen.set(key, known);
      if (seen.size > mostParts) throw new CannotMove("rule", boxNames(boxes));
    }
  }
  return [...seen.values()].map((part) => {
    const first = {
      row: Math.min(...part.boxes.map((box) => box.top)),
      col: Math.min(...part.boxes.map((box) => box.left)),
    };
    const shift =
      axis === "row"
        ? { rows: first.row - part.line, columns: first.col - left }
        : { rows: first.row - top, columns: first.col - part.line };
    return { boxes: part.boxes, formulas: part.texts.map((one) => shiftFormula(one, shift)) };
  });
}

const sameAcross = (axis: LineChange["axis"], a: CellBox, b: CellBox) => {
  const [one, other] = [a, b].map((box) => spanOf(axis === "row" ? "column" : "row", box));
  return one?.[0] === other?.[0] && one?.[1] === other?.[1];
};

/** The element with these texts in place of those of the formulas in it, in order. */
export function withTexts(
  source: string,
  element: XmlElement,
  inside: readonly XmlElement[],
  texts: readonly string[],
  attributes: Attributes = {},
): string {
  let content = "";
  let at = element.contentStart;
  for (const [index, one] of inside.entries()) {
    content += source.slice(at, one.start) + remade(source, one, {}, encodeXml(texts[index] ?? ""));
    at = one.end;
  }
  return remade(source, element, attributes, content + source.slice(at, element.contentEnd));
}

/** All elements with one of these names, however deep. */
export function* within(
  source: string,
  parent: XmlElement,
  names: ReadonlySet<string>,
): Generator<XmlElement> {
  for (const one of children(source, parent.contentStart, parent.contentEnd))
    if (names.has(one.name)) yield one;
    else yield* within(source, one, names);
}

/** A validation, as one or more. */
export function movedValidation(
  source: string,
  element: XmlElement,
  change: LineChange,
  place: FormulaPlace,
): string {
  const formulas = [...within(source, element, new Set(["formula1", "formula2"]))];
  return movedRule(
    readBoxes(element.attributes.get("sqref") ?? ""),
    formulas.map((one) => textOf(source, one)),
    change,
    place,
  )
    .map((part) =>
      withTexts(source, element, formulas, part.formulas, { sqref: boxNames(part.boxes) }),
    )
    .join("");
}

/**
 * The conditional formats of some cells. When a rule becomes several, each gets its own place in the order of rules,
 * written as 3.1 until `ordered` counts them all again.
 */
export function movedFormats(
  source: string,
  element: XmlElement,
  change: LineChange,
  place: FormulaPlace,
): string {
  const boxes = readBoxes(element.attributes.get("sqref") ?? "");
  const rules = [...children(source, element.contentStart, element.contentEnd)]
    .filter((one) => one.name === "cfRule")
    .map((rule) => {
      const formulas = [...within(source, rule, new Set(["formula"]))];
      const texts = formulas.map((one) => textOf(source, one));
      return { rule, formulas, parts: movedRule(boxes, texts, change, place) };
    });
  const limits = (text: string) =>
    text.replace(
      /(<(?:\w+:)?cfvo\s[^>]*?\sval=")([^"]*)"/g,
      (_, start: string, value: string) => `${start}${movedFormula(value, change, place).text}"`,
    );
  if (rules.every(({ parts }) => parts.length === 1)) {
    const [only] = rules[0]?.parts ?? [];
    let content = "";
    let at = element.contentStart;
    for (const { rule, formulas, parts } of rules) {
      content += source.slice(at, rule.start);
      content += limits(withTexts(source, rule, formulas, parts[0]?.formulas ?? []));
      at = rule.end;
    }
    content += source.slice(at, element.contentEnd);
    return remade(source, element, only ? { sqref: boxNames(only.boxes) } : {}, content);
  }
  return rules
    .flatMap(({ rule, formulas, parts }) =>
      parts.map((part, index) => {
        if (parts.length > 1 && child(source, rule, "extLst")) throw new CannotMove("rule");
        const priority = `${rule.attributes.get("priority") ?? "1"}.${index}`;
        const text = withTexts(source, rule, formulas, part.formulas, { priority });
        return remade(source, element, { sqref: boxNames(part.boxes) }, limits(text));
      }),
    )
    .join("");
}

const priorities = /(<(?:\w+:)?cfRule\s(?:[^>]*?\s)?priority=)"(\d+)(?:\.(\d+))?"/g;

/** Counts the rules of a sheet again if any became several. */
export function ordered(sheet: string): string {
  const all = [...sheet.matchAll(priorities)].map(([, , priority, part]) => ({
    key: `${priority}.${part ?? 0}`,
    priority: Number(priority),
    part: Number(part ?? 0),
    several: part !== undefined,
  }));
  if (!all.some(({ several }) => several)) return sheet;
  const sorted = all.toSorted((a, b) => a.priority - b.priority || a.part - b.part);
  const places = new Map(
    [...new Set(sorted.map(({ key }) => key))].map((key, at) => [key, at + 1]),
  );
  return sheet.replace(
    priorities,
    (_, start: string, priority: string, part = "0") =>
      `${start}"${places.get(`${priority}.${part}`)}"`,
  );
}

/** What newer versions of Excel keep apart: its cells and formulas are written as elements. */
export function movedExtra(
  source: string,
  element: XmlElement,
  change: LineChange,
  place: FormulaPlace,
): string {
  const inside = [...within(source, element, new Set(["f", "sqref"]))];
  const cells = inside.find((one) => one.name === "sqref");
  const formulas = inside.filter((one) => one.name === "f");
  const texts = formulas.map((one) => textOf(source, one));
  if (!cells) throw new CannotMove("unknown", element.name);
  const parts = movedRule(readBoxes(textOf(source, cells)), texts, change, place);
  if (parts.length > 1) throw new CannotMove("rule");
  const [part] = parts;
  if (!part) return "";
  const next = [...part.formulas];
  return withTexts(
    source,
    element,
    inside,
    inside.map((one) => (one === cells ? boxNames(part.boxes) : (next.shift() ?? ""))),
  );
}
