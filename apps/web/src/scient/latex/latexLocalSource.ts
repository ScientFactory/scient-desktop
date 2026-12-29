import {
  latexCommentRanges,
  latexLexicalFacts,
  latexSourceArgument,
  latexSourceCommands,
  maskLatexSource,
} from "./latexSourceSyntax";
import { latexDefinitionSpans } from "./latexDocumentRedefinitions";
import type { JSONContent } from "@tiptap/core";
import { fixedMathGrid } from "./latexMathNumbering";
import { visualDefinitionAt, type LatexVisualDocument } from "./latexVisualDocument";
import {
  projectSelectionRange,
  repeatedProjectSpans,
  type VisualProjectSource,
} from "./latexProjectRanges";

export interface LocalSlot {
  from: number;
  to: number;
  label: string;
  coordinate?: "x" | "y";
}

export const plotNumber = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u;

// Only a literal two-dimensional series. A table reference, expression,
// computed coordinate or incomplete pair keeps the entire series in source.
function plotCoordinates(raw: string, at: number, series: number): LocalSlot[] {
  const head = /^\+?\s*(?:\[[^[\]\\{}%]*\]\s*)?coordinates\s*\{/u.exec(raw.slice(at));
  if (!head) return [];
  const start = at + head[0].length;
  const end = raw.indexOf("}", start);
  if (end < 0 || !/^\s*;/u.test(raw.slice(end + 1))) return [];
  const fields: LocalSlot[] = [];
  const point = /\(\s*([+.\deE-]+)\s*,\s*([+.\deE-]+)\s*\)/guy;
  let cursor = start;
  while (cursor < end) {
    while (/\s/u.test(raw[cursor]!)) cursor++;
    if (cursor === end) break;
    point.lastIndex = cursor;
    const pair = point.exec(raw);
    if (!pair || fields.length >= 64) return [];
    const label = "\\addplot " + series + " · " + (fields.length / 2 + 1);
    for (const coordinate of ["x", "y"] as const) {
      const value = pair[coordinate === "x" ? 1 : 2]!;
      if (!plotNumber.test(value) || value.length > 32) return [];
      const from =
        cursor + pair[0].indexOf(value, coordinate === "x" ? 0 : pair[0].indexOf(",") + 1);
      fields.push({ from, to: from + value.length, label: label + " " + coordinate, coordinate });
    }
    cursor = point.lastIndex;
  }
  return fields;
}

// Field discovery and Apply must agree about which command owns a range.
// A missing required argument makes the boundary uncertain for both.
function protectedArgumentEnd(text: string, name: string, to: number): number | null {
  if (
    !/^(?:begin|end|label|[A-Za-z]*ref|[cC](?:page)?refrange|tag|cite\w*|includegraphics|url|hyperlink|hypertarget|bibitem|multicolumn|multirow)$/u.test(
      name,
    )
  )
    return to;
  let at = to;
  if (text[at] === "*" && /^(?:[A-Za-z]*ref(?:range)?|tag|cite\w*|includegraphics)$/u.test(name))
    at++;
  const options = name.startsWith("cite") ? 2 : 1;
  for (let i = 0; i < options; i++) {
    const option = latexSourceArgument(text, at, "[", "]");
    if (!option) break;
    at = option.end;
    if (name === "hyperref") return at;
  }
  // Keep the destination, column specification and row dimensions fixed.
  // The final braced argument is the visible content.
  if (name === "hyperref") {
    for (let i = 0; i < 2; i++) {
      const part = latexSourceArgument(text, at);
      if (!part) return null;
      at = part.end;
    }
  }
  const arg = latexSourceArgument(text, at);
  if (arg && (name === "multicolumn" || name === "multirow" || name.endsWith("refrange"))) {
    const extra = name === "multirow" ? latexSourceArgument(text, arg.end, "[", "]") : null;
    const second = latexSourceArgument(text, extra?.end ?? arg.end);
    if (!second) return null;
    return (
      (name === "multirow" && latexSourceArgument(text, second.end, "[", "]")?.end) || second.end
    );
  }
  if (name === "begin" && arg && /^alignat\*?$/u.test(arg.value)) {
    const grid = fixedMathGrid("\\begin" + text.slice(to));
    return grid ? to + grid.head.length - "\\begin".length : null;
  }
  return arg?.end ?? null;
}

// A field is a complete braced argument. The braces and all intervening
// bytes belong to the surrounding command, even when two values are equal.
const fieldText = /^[\p{L}\p{M}\p{N} .,:;!?'"’()+/-]{0,512}$/u;

function argumentFields(raw: string, at: number, name: string, args: number, template: string) {
  const fields: LocalSlot[] = [];
  for (let index = 1; index <= args; index++) {
    const arg = latexSourceArgument(raw, at);
    if (!arg || raw[at] !== "{" || template.split("#" + index).length !== 2) return [];
    if (fieldText.test(arg.value))
      fields.push({ from: arg.from, to: arg.to, label: "\\" + name + " · " + index });
    at = arg.end;
  }
  return fields;
}

// A slot belongs to the call, never to the expansion. Never infer a source
// position from rendered characters (a macro may repeat or omit an argument).
export function literalParameters(doc: LatexVisualDocument, start: number, raw: string) {
  const slots: LocalSlot[] = [];
  if (doc.source.slice(start, start + raw.length) !== raw || raw.length > 32768) return slots;
  let series = 0,
    protectedEnd = 0;
  for (const command of latexSourceCommands(raw)) {
    if (command.from < protectedEnd) continue;
    const end = protectedArgumentEnd(raw, command.name, command.to);
    if (end === null) return [];
    if (end > command.to) {
      protectedEnd = end;
      continue;
    }
    if (command.name === "addplot" && raw.includes("\\begin{tikzpicture}")) {
      const meaning = visualDefinitionAt(doc, start + command.from, command.name);
      if (meaning && meaning.kind !== "unknown" && meaning.kind !== "defined")
        slots.push(...plotCoordinates(raw, command.to, ++series));
      continue;
    }
    const startOfArgs = command.to + (/^[ \t]*/u.exec(raw.slice(command.to))?.[0].length ?? 0);
    if (raw[startOfArgs] !== "{") continue;
    const meaning = visualDefinitionAt(doc, start + command.from, command.name);
    if (meaning?.kind !== "defined" || !meaning.definition) continue;
    const { args, body } = meaning.definition;
    if (
      !args ||
      args > 4 ||
      /[%#]#|\\(?:if|def|let|input|include|csname|write|catcode)/u.test(body)
    )
      continue;
    // A plain field cannot contain another call. Nested calls can supply
    // their own fields inside complex arguments skipped by the outer call.
    slots.push(...argumentFields(raw, startOfArgs, command.name, args, body));
  }
  return slots.sort((a, b) => a.from - b.from);
}

export function physicalLocalRange(
  project: VisualProjectSource,
  id: string,
  from: number,
  to: number,
) {
  const physical = projectSelectionRange(project, id, { from, to })?.physical;
  if (!physical || !physical.owner || project.document.incomplete) return null;
  const repeated = repeatedProjectSpans(project.document, physical.path);
  if (
    repeated.some(
      (s) =>
        s.occurrence !== physical.occurrence &&
        s.sourceFrom < physical.to &&
        s.sourceFrom + s.to - s.from > physical.from,
    )
  )
    return null;
  return physical;
}

export function localMetadataLocked(node: JSONContent, cell?: readonly [number, number]): boolean {
  const attrs = node.attrs;
  const meta = attrs?.sourceMeta;
  if (attrs?.locked || typeof attrs?.lockedSource === "string" || meta?.codeLocked) return true;
  const cells = meta?.lockedCells as (string | null)[][] | undefined;
  if (cell) return typeof cells?.[cell[0]]?.[cell[1]] === "string";
  return (
    !!meta?.captionLocked ||
    !!cells?.some((row) => row.some((value) => typeof value === "string")) ||
    !!node.content?.some((child) => localMetadataLocked(child))
  );
}

function localLiterals(raw: string) {
  return latexLexicalFacts(raw, true, ["comment", "forestexample"]);
}

export function localReadOnly(raw: string) {
  if (raw.length > 32768 || !raw.trim()) return true;
  if (!raw.includes("\\")) return false;
  const facts = localLiterals(raw);
  return (
    facts.uncertain.length > 0 ||
    facts.literals.some(
      ({ from, to }) =>
        raw.startsWith("\\begin", from) || (!raw.slice(0, from).trim() && !raw.slice(to).trim()),
    ) ||
    /\\(?:(?:new|renew|provide)command|[egx]?def\b|if\w*|else\b|fi\b|let\b|catcode|globaldefs\b|input\b|include\b|write|csname|loop\b)/u.test(
      raw,
    ) ||
    latexDefinitionSpans(raw).length > 0
  );
}

// Keep control sequences, opaque text, owners, comments, labels and row
// boundaries byte-for-byte. This is a local content edit, not a TeX parser.
export function localReplacement(before: string, after: string) {
  if (localReadOnly(before) || localReadOnly(after) || after.includes("\0")) return false;
  const plotSizes: number[] = [];
  const protectedParts = (text: string, original: boolean) => {
    // Scan the original spelling. A relation inside a tag or a comment is
    // protected data, even when it would be editable in the equation body.
    const comments = latexCommentRanges(text).map(({ from, to }) => text.slice(from, to));
    const tokens: string[] = [];
    let protectedEnd = 0;
    let structure = "";
    let cursor = 0;
    let plot = 0;
    for (const { name, from, to } of latexSourceCommands(text)) {
      if (from < protectedEnd) continue;
      if (/^(?:leq?|geq?|neq?|approx|sim)$/u.test(name)) {
        // Only omit actual body commands from the structural comparison.
        // The scanner skips escapes, comments and literal content.
        structure += text.slice(cursor, from) + "=";
        cursor = to;
        continue;
      }
      const end = protectedArgumentEnd(text, name, to);
      if (end === null) return null;
      if (end > to) {
        protectedEnd = end;
        tokens.push(text.slice(from, end));
      } else if (name === "addplot") {
        // Re-read each series even when other edits invalidated the field
        // offsets. A malformed number or missing point changes the count.
        const size = plotCoordinates(text, to, 0).length;
        if (original) plotSizes.push(size);
        else if (plotSizes[plot] && plotSizes[plot] !== size) return null;
        plot++;
        tokens.push(name);
      } else {
        tokens.push(name);
      }
    }
    structure += text.slice(cursor);
    const clean = maskLatexSource(structure, { literals: true });
    return JSON.stringify([
      tokens,
      localLiterals(text).literals.map(({ from, to }) => text.slice(from, to)),
      comments,
      clean.replace(/[^\\{}$#&\r\n]/gu, ""),
      structure.match(/\\(?:[a-zA-Z@]+|.)|[{}$#&%\r\n]/gu),
    ]);
  };
  const expected = protectedParts(before, true);
  return expected !== null && expected === protectedParts(after, false);
}

// Textarea values normalize CRLF. Keep each physical line terminator.
export function restoreLines(original: string, value: string) {
  const endings = original.match(/\r\n?|\n/gu) ?? [];
  let i = 0;
  return value.replace(/\r\n?|\n/gu, () => endings[i++] ?? "\n");
}

// Only offer existing parameter fields while all surrounding bytes still match.
export function relocateParameters(slots: LocalSlot[], original: string, draft: string) {
  let cursor = 0,
    shift = 0;
  const next: LocalSlot[] = [];
  for (const slot of slots) {
    const from = slot.from + shift;
    const to = slot.coordinate
      ? from + /^[+.\deE-]*/u.exec(draft.slice(from))![0].length
      : draft.indexOf("}", from);
    if (
      to < from ||
      original.slice(cursor, slot.from) !== draft.slice(cursor + shift, from) ||
      !(slot.coordinate ? to - from <= 32 : fieldText.test(draft.slice(from, to)))
    )
      return [];
    next.push({ ...slot, from, to });
    shift = to - slot.to;
    cursor = slot.to;
  }
  return next.length && original.slice(cursor) === draft.slice(cursor + shift) ? next : [];
}
