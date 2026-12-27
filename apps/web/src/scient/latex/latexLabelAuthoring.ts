import {
  latexSourceArgument as arg,
  latexLexicalFacts,
  patchLatexSource,
  latexSourcePatches,
} from "./latexSourceSyntax";
import { latexLiteralBlock, latexLiteralFileInput } from "./latexLiteral";
import { latexTitleDeclarationList } from "./latexDocumentStructure";
import type { LatexSourceEdit } from "./latexSourceEditPlan";
import { msg } from "gt-react";
import { m } from "~/scient/bidi/englishInterfaceMessages";

// The move and duplicate checks both read the two sides of the same edit.
// Only the exact source (including the preamble) determines these lexical facts.
const cache: ReturnType<typeof readLabelFacts>[] = [];

export function latexLabelFacts(source: string) {
  const cached = cache.find((entry) => entry.source === source);
  if (cached) return cached;
  const facts = readLabelFacts(source);
  cache.unshift(facts);
  if (cache.length > 2) cache.pop();
  return facts;
}

/** Labels and references shared by all object toolbars. Treat as read-only. */
export function latexLabelInventory(source: string) {
  return latexLabelFacts(source).inventory;
}

/** Label keys defined more than once: a reference to one has no definite number. */
export function latexRepeatedLabels(source: string): string[] {
  return [...latexLabelFacts(source).definitions].flatMap(([key, count]) =>
    count > 1 ? [key] : [],
  );
}

/** Whether an edit defines a label key again: more often than before, and more than once. */
export function latexRepeatsLabel(before: string, after: string): boolean {
  if (!/\\label|label\s*=/u.test(after)) return false;
  const was = latexLabelFacts(before).definitions;
  for (const [key, count] of latexLabelFacts(after).definitions)
    if (count > 1 && count > (was.get(key) ?? 0)) return true;
  return false;
}

/**
 * Whether a reference in the document names this label. A command whose name ends in `ref`
 * (`\zcref`, a document's own) counts too, though a rename does not write in it.
 */
export function latexLabelReferenced(source: string, label: string): boolean {
  const { commands, uses } = latexLabelFacts(source);
  if (uses.has(label)) return true;
  return commands.some((command) => {
    if (!command.name.endsWith("ref")) return false;
    const at = command.to + (source[command.to] === "*" ? 1 : 0);
    const keys = arg(source, arg(source, at, "[", "]")?.end ?? at)?.value;
    return keys !== undefined && referenceKeys(keys).includes(label);
  });
}

/** Whether the document refers to this label and no longer defines it. */
export const latexLosesReferencedLabel = (after: string, label: string): boolean =>
  !latexLabelFacts(after).definitions.has(label) && latexLabelReferenced(after, label);

const REFERENCES = new Set(
  "ref eqref pageref autoref nameref cref Cref subref cpageref Cpageref labelcref namecref nameCref lcnamecref vref Vref vpageref fullref".split(
    " ",
  ),
);
const RANGES = new Set("crefrange Crefrange cpagerefrange Cpagerefrange vrefrange".split(" "));

/** A key as TeX reads it: its comments, and the line end and indent after each, skipped. */
export const latexKeyWithoutComments = (value: string) =>
  value.replace(/%[^\n]*(?:\n[\t ]*|$)/gu, "");

/** The labels a reference's argument names. */
const referenceKeys = (value: string) =>
  latexKeyWithoutComments(value)
    .split(",")
    .map((key) => key.trim());

function labelKey(
  source: string,
  command: ReturnType<typeof latexLexicalFacts>["commands"][number],
) {
  if (command.name === "lstinputlisting") return latexLiteralFileInput(source, command.from)?.label;
  if (command.name === "begin") {
    const listing = latexLiteralBlock(source, command.from);
    return listing?.environment === "lstlisting" ? listing.options.get("label") : null;
  }
  if (command.name !== "label") return null;
  // Skip cleveref's optional type and the comments TeX skips inside the key.
  const at = command.to;
  const type = arg(source, at, "[", "]");
  const key = arg(source, type?.end ?? at);
  return key && { ...key, value: latexKeyWithoutComments(key.value) };
}

function readLabelFacts(source: string) {
  const { commands, uncertain } = latexLexicalFacts(source);
  const targets: { key: string; from: number; to: number; uses: number; duplicate: boolean }[] = [];
  const references: { from: number; to: number; keys: string[] }[] = [];
  let incomplete = uncertain.length > 0;
  for (const command of commands) {
    if (["input", "include", "csname", "catcode"].includes(command.name)) incomplete = true;
    const label = labelKey(source, command);
    if (label) {
      if (command.name !== "label" && !/^[^{}\\%\s#$&~^,]+$/u.test(label.value)) incomplete = true;
      targets.push({ key: label.value, from: label.from, to: label.to, uses: 0, duplicate: false });
    }
    const first =
      command.name === "hyperref"
        ? arg(source, command.to, "[", "]")
        : REFERENCES.has(command.name) || RANGES.has(command.name)
          ? arg(source, command.to + (source[command.to] === "*" ? 1 : 0))
          : null;
    if (!first) continue;
    // A range names its first and last label.
    const last = RANGES.has(command.name) ? arg(source, first.end) : null;
    for (const reference of [first, last])
      if (reference)
        references.push({
          from: reference.from,
          to: reference.to,
          keys: referenceKeys(reference.value),
        });
  }
  const uses = new Map<string, number>();
  for (const reference of references)
    for (const key of new Set(reference.keys)) uses.set(key, (uses.get(key) ?? 0) + 1);
  const definitions = new Map<string, number>();
  for (const target of targets) definitions.set(target.key, (definitions.get(target.key) ?? 0) + 1);
  for (const target of targets) {
    target.uses = uses.get(target.key) ?? 0;
    target.duplicate = definitions.get(target.key)! > 1;
  }
  const inventory = {
    targets,
    references,
    incomplete,
    unresolved: [...uses.keys()].filter((key) => !definitions.has(key)),
  };
  return { source, commands, definitions, uses, inventory };
}

export function renameLatexLabel(
  source: string,
  before: string,
  after: string,
): { source: string; edit: LatexSourceEdit } | { error: string } {
  const inventory = latexLabelInventory(source);
  if (!/^[^{}\\%\s#$&~^,]+$/u.test(after))
    return { error: m(msg("Use a label without spaces or LaTeX control characters.")) };
  if (before === after) return { source, edit: { source, patches: [] } };
  if (inventory.incomplete)
    return {
      error: m(
        msg(
          "This document includes other files or dynamic labels. A rename needs coordinated edits in those source files.",
        ),
      ),
    };
  const target = inventory.targets.find((target) => target.key === before);
  if (!target || target.duplicate || inventory.targets.some((target) => target.key === after))
    return { error: m(msg("The old label must be unique and the new label must be unused.")) };
  const patches = [
    { from: target.from, to: target.to, value: after },
    ...inventory.references
      .filter((reference) => reference.keys.includes(before))
      .map((reference) => ({
        from: reference.from,
        to: reference.to,
        value: source
          .slice(reference.from, reference.to)
          .split(",")
          .map((part) => (part.trim() === before ? part.replace(before, after) : part))
          .join(","),
      })),
  ];
  // Note marks, separate note texts, margin notes and title blocks Visual
  // shows locked keep their bytes: renaming inside them is refused whole.
  const locked = lockedLatexSourceRanges(source);
  if (patches.some((patch) => locked.some((lock) => patch.from < lock.to && patch.to > lock.from)))
    return { error: m(msg("This edit is unavailable in Visual. Edit this part in Source.")) };
  const next = patchLatexSource(source, patches);
  return next === null
    ? { error: m(msg("The reference ranges overlap.")) }
    : { source: next, edit: { source, patches: latexSourcePatches(source, patches) } };
}

/**
 * Source Visual keeps locked: `\footnotemark`, `\footnotetext` and `\marginpar`
 * commands, and title-block declarations (an editable plain title holds no
 * label or reference, so any one found there is in a locked declaration).
 */
function lockedLatexSourceRanges(source: string) {
  const ranges: { from: number; to: number }[] = [];
  for (const command of latexLabelFacts(source).commands) {
    if (!["footnotemark", "footnotetext", "marginpar"].includes(command.name)) continue;
    // Its arguments however they are spaced: past line breaks and comments too.
    let end = command.to;
    for (;;) {
      const at = end + /^(?:\s|%[^\r\n]*)*/u.exec(source.slice(end))![0].length;
      const open = source[at];
      if (open !== "[" && (open !== "{" || command.name === "footnotemark")) break;
      const argument = open === "[" ? arg(source, at, "[", "]") : arg(source, at);
      if (!argument) break;
      end = argument.end;
      if (open === "{") break;
    }
    ranges.push({ from: command.from, to: end });
  }
  for (const declaration of latexTitleDeclarationList(source).all)
    ranges.push({ from: declaration.from, to: declaration.to });
  return ranges;
}
