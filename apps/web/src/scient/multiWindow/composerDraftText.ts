import { collectComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { diffArrays } from "diff";

// Treat each chip as one token. Splitting its markdown could turn two valid
// references into a label for the wrong file.
function tokens(text: string) {
  const parts: string[] = [];
  let offset = 0;
  const add = (plain: string) => {
    for (const match of plain.matchAll(/[\p{L}\p{M}\p{N}_]+|\s+|[^\s]/gu)) parts.push(match[0]);
  };
  for (const reference of collectComposerContextReferences(text)) {
    add(text.slice(offset, reference.start));
    parts.push(reference.source);
    offset = reference.end;
  }
  add(text.slice(offset));
  return parts;
}

type Edit = { start: number; end: number; text: string };

function changes(base: string[], text: string) {
  const edits: Edit[] = [];
  let offset = 0;
  // Do not spend unbounded time diffing large pasted replacements during a save.
  const diff = diffArrays(base, tokens(text), { maxEditLength: 512 });
  if (!diff) return [{ start: 0, end: base.length, text }];
  for (const part of diff) {
    if (part.added || part.removed) {
      let edit = edits.at(-1);
      if (!edit || edit.end !== offset) {
        edit = { start: offset, end: offset, text: "" };
        edits.push(edit);
      }
      if (part.added) edit.text += part.value.join("");
      else edit.end += part.count;
    }
    if (!part.added) offset += part.count;
  }
  return edits;
}

export function unsentText(original: string, edited: string) {
  if (!original || !edited) return edited;
  if (edited.startsWith(original)) return edited.slice(original.length).trimStart();
  if (edited.endsWith(original)) return edited.slice(0, -original.length).trimEnd();
  return changes(tokens(original), edited)
    .map((edit) => edit.text.trim())
    .filter(Boolean)
    .join(" ");
}

export function mergeDraftText(base: string, saved: string, local: string) {
  if (saved === base || local === saved) return local;
  if (local === base || !local) return saved;
  if (!saved) return local;
  if (!base) {
    if (saved.startsWith(local)) return saved;
    if (local.startsWith(saved)) return local;
    return saved + "\n" + local;
  }
  const original = tokens(base);
  const edits = [...changes(original, saved), ...changes(original, local)].sort(
    (a, b) => a.start - b.start || a.end - b.end,
  );
  let offset = 0;
  let previous: Edit | undefined;
  let result = "";
  for (const edit of edits) {
    if (
      previous &&
      edit.start === previous.start &&
      edit.end === previous.end &&
      edit.text === previous.text
    )
      continue;
    // Conflicting rewrites are complete alternatives. Keep both readable
    // instead of interleaving fragments into a sentence neither editor wrote.
    if (edit.start < offset || (previous?.start === edit.start && previous.end === edit.end))
      return saved + "\n" + local;
    result += original.slice(offset, edit.start).join("") + edit.text;
    offset = edit.end;
    previous = edit;
  }
  return result + original.slice(offset).join("");
}
