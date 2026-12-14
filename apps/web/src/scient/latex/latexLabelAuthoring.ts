import {
  latexSourceArgument as arg,
  latexSourceCommands,
  latexUncertainLiterals,
  patchLatexSource,
  latexSourcePatches,
} from "./latexSourceSyntax";
import { latexLiteralBlock, latexLiteralFileInput } from "./latexLiteral";
import { latexTitleDeclarationList } from "./latexDocumentStructure";
import type { LatexSourceEdit } from "./latexSourceEditPlan";
import { msg } from "gt-react";
import { m } from "~/scient/bidi/englishInterfaceMessages";

let inventoryCache: { source: string; inventory: ReturnType<typeof readLabelInventory> } | null =
  null;

/** Labels and references in `source`. Every object toolbar asks for the same
 * source; one scan per source version serves all of them. Treat as read-only.
 */
export function latexLabelInventory(source: string) {
  if (inventoryCache?.source !== source)
    inventoryCache = { source, inventory: readLabelInventory(source) };
  return inventoryCache.inventory;
}

const labelCounts = (source: string) => {
  const counts = new Map<string, number>();
  for (const { key } of latexLabelInventory(source).targets)
    counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
};

/** Label keys defined more than once: a reference to one has no definite number. */
export function latexRepeatedLabels(source: string): string[] {
  return [...labelCounts(source)].flatMap(([key, count]) => (count > 1 ? [key] : []));
}

/** Whether an edit defines a label key again: more often than before, and more than once. */
export function latexRepeatsLabel(before: string, after: string): boolean {
  if (!/\\label|label\s*=/u.test(after)) return false;
  const was = labelCounts(before);
  return [...labelCounts(after)].some(([key, count]) => count > 1 && count > (was.get(key) ?? 0));
}

const REFERENCES = new Set(
  "ref eqref pageref autoref nameref cref Cref subref cpageref Cpageref labelcref namecref nameCref lcnamecref vref Vref vpageref fullref".split(
    " ",
  ),
);
const RANGES = new Set("crefrange Crefrange cpagerefrange Cpagerefrange vrefrange".split(" "));

/** A key as TeX reads it: its comments, and the line end and indent after each, skipped. */
export const latexKeyWithoutComments = (value: string) =>
  value.replace(/%[^\n]*(?:\n[\t ]*|$)/gu, "");

/** `\label`'s key: after cleveref's optional type, less the comments TeX skips inside it. */
function labelKey(source: string, at: number) {
  const type = arg(source, at, "[", "]");
  const key = arg(source, type?.end ?? at);
  return key && { ...key, value: latexKeyWithoutComments(key.value) };
}

function readLabelInventory(source: string) {
  const targets: { key: string; from: number; to: number; uses: number; duplicate: boolean }[] = [];
  const references: { from: number; to: number; keys: string[] }[] = [];
  // Inline code that cannot be bounded may hide or expose references.
  let incomplete = latexUncertainLiterals(source).length > 0;
  // An input Visual did not follow may define keys and step any counter.
  let unfollowed = false;
  for (const command of latexSourceCommands(source)) {
    if (command.name === "begin" || command.name === "lstinputlisting") {
      const listing = command.name === "begin" ? latexLiteralBlock(source, command.from) : null;
      // A listing's `label=`, in its environment's options or in `\lstinputlisting`'s.
      const label =
        listing?.environment === "lstlisting"
          ? listing.options.get("label")
          : command.name === "lstinputlisting"
            ? latexLiteralFileInput(source, command.from)?.label
            : null;
      if (label) {
        if (!/^[^{}\\%\s#$&~^,]+$/u.test(label.value)) incomplete = true;
        targets.push({
          key: label.value,
          from: label.from,
          to: label.to,
          uses: 0,
          duplicate: false,
        });
      }
    }
    if (["input", "include", "csname", "catcode"].includes(command.name)) incomplete = true;
    if (command.name === "input" || command.name === "include") unfollowed = true;
    const label = command.name === "label" ? labelKey(source, command.to) : null;
    if (label)
      targets.push({ key: label.value, from: label.from, to: label.to, uses: 0, duplicate: false });
    const first =
      command.name === "hyperref"
        ? arg(source, command.to, "[", "]")
        : REFERENCES.has(command.name) || RANGES.has(command.name)
          ? arg(source, command.to + (source[command.to] === "*" ? 1 : 0))
          : null;
    // A range names its first and last label.
    const last = first && RANGES.has(command.name) ? arg(source, first.end) : null;
    for (const reference of [first, last])
      if (reference)
        references.push({
          from: reference.from,
          to: reference.to,
          keys: reference.value.split(",").map((key) => key.trim()),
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
  return {
    targets,
    references,
    incomplete,
    unfollowed,
    unresolved: [...uses.keys()].filter((key) => !definitions.has(key)),
  };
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
  for (const command of latexSourceCommands(source)) {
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
