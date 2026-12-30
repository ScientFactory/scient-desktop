import {
  AUTHORABLE_RUN_PROPERTIES,
  authoredProperties,
  directParagraphProperties,
  findNode,
  paragraphOffsetIndex,
  paragraphTextOf,
  propertyContainer,
  type StoryScope,
  type TreeDocOp,
} from "@docx-editor.dev/core/store";
import type { WordPackage } from "../word/tree.ts";
import { rtlLetter, styleDirection } from "./paragraphDirection.ts";

type Format = Extract<TreeDocOp, { op: "setRunProperties" }>;
type Properties = Format["properties"];
type Span = { start: number; end: number };
type Input = Span & { paragraphId: string };
const closing = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
  ["〈", "〉"],
  ["（", "）"],
]);

// Word resolves neutral characters within their w:rtl runs. Resolve them using
// both neighbours while typing, so the result doesn't depend on input chunking.
// Offsets are UTF-16 throughout, including the two units of a non-BMP letter.
function directions(text: string, base: boolean) {
  const sides: (boolean | undefined)[] = new Array(text.length);
  const stack: { start: number; close: string }[] = [];
  const next: number[] = [];
  for (let i = 0; i < text.length;) {
    const ch = String.fromCodePoint(text.codePointAt(i)!);
    const close = closing.get(ch);
    if (close) stack.push({ start: i, close });
    else if (stack.at(-1)?.close === ch) {
      const left = stack.pop()!;
      next[left.start] = i;
    }
    if (/\p{L}/u.test(ch)) sides.fill(rtlLetter.test(ch), i, i + ch.length);
    i += ch.length;
  }
  // A hyphen following a word is a connector (ב-12), not a negative sign.
  // Currency, exponents and the uncertainty belong to the number.
  for (const m of text.matchAll(
    /\p{Sc}?(?:(?<![\p{L}\p{M}])[-+−±])?\p{Nd}+(?:[.,/]\p{Nd}+)*(?:[eE][-+−]?\p{Nd}+)?[%‰\p{Sc}]?(?:\s*±\s*\p{Nd}+(?:[.,]\p{Nd}+)?[%‰]?)?/gu,
  )) {
    sides.fill(false, m.index, m.index + m[0].length);
  }
  // A mixed pair follows its enclosing paragraph when a character inside
  // has that direction. Track the nearest such character even in nested pairs.
  let matching = text.length;
  let right = text.length;
  for (let i = text.length - 1; i >= 0; --i) {
    const end = next[i];
    if (end !== undefined) sides[i] = sides[end] = matching < end || right >= end ? base : !base;
    if (sides[i] === base) matching = i;
    if (sides[i] !== undefined) right = i;
  }
  let lastLetter = base;
  for (let i = 0; i < text.length;) {
    if (sides[i] !== undefined) {
      if (/\p{L}/u.test(String.fromCodePoint(text.codePointAt(i)!))) lastLetter = sides[i]!;
      i++;
      continue;
    }
    const from = i;
    while (i < text.length && sides[i] === undefined) i++;
    const before = sides[from - 1] ?? base;
    const after = sides[i] ?? base;
    // Separate successive values in a Hebrew list. Keep numeric ranges
    // without spaces and a number with its uncertainty together.
    const separate =
      lastLetter &&
      /[\p{Nd}%‰\p{Sc}]/u.test(text[from - 1] ?? "") &&
      /\p{Nd}/u.test(text[i] ?? "") &&
      /\s/u.test(text.slice(from, i));
    sides.fill(before === after && !separate ? before : base, from, i);
    for (let j = from; j < i;) {
      const ch = String.fromCodePoint(text.codePointAt(j)!);
      if (!/\p{M}/u.test(ch)) break;
      sides.fill(before, j, j + ch.length);
      j += ch.length;
    }
  }
  return sides;
}

const markers = new Set([
  "proofErr",
  "bookmarkStart",
  "bookmarkEnd",
  "commentRangeStart",
  "commentRangeEnd",
]);

const input = new WeakMap<object, Span>();
const preparing = new WeakMap<ReadonlyArray<TreeDocOp>, Input>();
// Remember only newly typed characters in this immutable paragraph version.
// Imported runs, a refused edit or a new version from a peer cannot acquire
// formatting merely because a neighbouring letter changes script.
export function rememberInputRuns(ops: ReadonlyArray<TreeDocOp>, pkg: WordPackage) {
  const range = preparing.get(ops);
  if (!range) return;
  const part = pkg.parts.get(pkg.mainDocumentPart);
  const node = part && findNode(part, range.paragraphId);
  if (node?.kind === "paragraph") input.set(node, range);
}

const enabled = (props: Properties, key: string) => {
  const prop = props.find((p) => p.localName === key);
  return prop && !/^(?:0|false|off)$/u.test(prop.attributes?.["val"] ?? "");
};
const runKeys = new Set([...AUTHORABLE_RUN_PROPERTIES, "rtl"]);

// Run in the same transaction as the keystroke, after the collaboration
// gate has admitted it. Compound commands and rich paste own their marks.
export function withInputRuns(
  ops: ReadonlyArray<TreeDocOp>,
  scope: StoryScope,
  pkg: WordPackage,
): ReadonlyArray<TreeDocOp> {
  const paragraph = ops[0]?.op === "setParagraphProperties" ? ops[0] : undefined;
  const change = ops[paragraph ? 1 : 0];
  if (
    scope.kind !== "body" ||
    !change ||
    (change.op !== "insertText" && change.op !== "deleteText") ||
    change.revision
  )
    return ops;
  const { paragraphId } = change;
  const insert = change.op === "insertText" ? change : undefined;
  if (insert?.inside || insert?.textFormFieldId) return ops;
  const added = insert?.text ?? "";
  const from = change.op === "deleteText" ? change.start : change.offset;
  const cut = ops.find((o) => o.op === "deleteText");
  const format = ops.find((o) => o.op === "setRunProperties");
  if (
    ops.some((o) => o !== paragraph && o !== change && o !== cut && o !== format) ||
    (cut &&
      (cut.paragraphId !== paragraphId || cut.revision || cut.start !== from + added.length)) ||
    (format &&
      (format.paragraphId !== paragraphId ||
        format.start !== from ||
        format.end !== from + added.length ||
        format.revision ||
        format.targetRunIds))
  )
    return ops;
  const part = pkg.parts.get(pkg.mainDocumentPart);
  if (!part) return ops;
  const node = findNode(part, paragraphId);
  if (node?.kind !== "paragraph") return ops;
  const previous = input.get(node);
  if (!insert && !previous) return ops;
  // No guessing at projected offsets through tracked text, controls or fields.
  if (
    node.children.some(
      (child) =>
        child.kind !== "paragraphProperties" &&
        !markers.has(child.localName) &&
        (child.kind !== "run" ||
          child.children.some((c) => c.kind !== "runProperties" && c.kind !== "text")),
    )
  )
    return ops;
  const index = paragraphOffsetIndex(node);
  const old = paragraphTextOf(part, paragraphId);
  if (old === null || old.length !== index.length) return ops;
  const delta = added.length - (cut ? cut.end - cut.start : 0);
  const until = from + added.length - delta;
  const text = old.slice(0, from) + added + old.slice(until);
  if (!text || /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(text)) return ops;
  const connected = previous && previous.start <= until && previous.end >= from;
  const start = connected ? Math.min(previous.start, from) : from;
  const end = connected ? Math.max(previous.end + delta, from + added.length) : from + added.length;
  if (start === end) return ops;
  const track = (result: ReadonlyArray<TreeDocOp>) => {
    preparing.set(result, { paragraphId, start, end });
    return result;
  };
  const props = paragraph?.properties ?? directParagraphProperties(part, paragraphId);
  const base =
    enabled(props, "bidi") ??
    styleDirection(pkg, props.find((p) => p.localName === "pStyle")?.attributes?.["val"]) === "rtl";
  if (!base && !rtlLetter.test(old) && !rtlLetter.test(added)) return track(ops);
  const sides = directions(text, base);
  const result = [...ops];
  const runs = index.segments;
  const properties = (runId: string) =>
    authoredProperties(propertyContainer(findNode(part, runId), "runProperties", "rPr"), runKeys);
  // An imported word or number may have an explicit direction different
  // from its script. Continue that run without rewriting the imported part.
  const inheritEdge = (edge: number, step: 1 | -1, at: number) => {
    const outside = text[edge - step] ?? "";
    const same = /\p{Nd}/u.test(outside) ? /\p{Nd}/u : /\p{L}/u;
    if (!same.test(outside) || !same.test(text[edge] ?? "")) return;
    const side = sides[edge];
    if (side !== sides[edge - step]) return;
    const adjacent = runs.find((r) => r.start <= at && at < r.end);
    if (!adjacent) return;
    const inherited = enabled(properties(adjacent.runId), "rtl") ?? false;
    if (side === inherited) return;
    for (let i = edge; i >= start && i < end && same.test(text[i]!) && sides[i] === side; i += step)
      sides[i] = inherited;
  };
  inheritEdge(start, 1, start - 1);
  inheritEdge(end - 1, -1, end - delta);
  const fix = (a: number, b: number, look: Properties) => {
    const current = enabled(look, "rtl") ?? false;
    for (let i = Math.max(start, a); i < Math.min(end, b);) {
      const first = i;
      const side = sides[i++];
      while (i < Math.min(end, b) && sides[i] === side) i++;
      if (side === current) continue;
      const keep = look.filter((p) => p.localName !== "rtl");
      result.push({
        op: "setRunProperties",
        paragraphId,
        start: first,
        end: i,
        properties: [
          ...keep,
          side ? { localName: "rtl" } : { localName: "rtl", attributes: { val: "0" } },
        ],
      });
    }
  };
  if (insert) {
    const at = from === 0 || insert.bias === "right" ? from : from - 1;
    const adjacent = runs.find((r) => r.start <= at && at < r.end);
    const inherited = adjacent ? properties(adjacent.runId) : [];
    // Most run properties replace their previous values, but rtl is additive.
    // A size or bold command on its own keeps the inherited direction.
    const look =
      format && !format.withoutDirection && enabled(format.properties, "rtl") === undefined
        ? [...format.properties, ...inherited.filter((p) => p.localName === "rtl")]
        : (format?.properties ?? inherited);
    fix(from, from + added.length, look);
  }
  for (const run of runs) {
    if (run.end <= start || run.start + delta >= end) continue;
    const look = properties(run.runId);
    if (run.start < from) fix(run.start, Math.min(run.end, from), look);
    if (run.end > until) fix(Math.max(run.start, until) + delta, run.end + delta, look);
  }
  return track(result);
}
