import { removeInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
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

function trimCaption(original: string, edited: string) {
  if (!original || !edited) return edited;
  // Shared words in a rewrite do not prove that any of it has been sent.
  // Only split off the intact caption, never a prefix of a longer word.
  const wordEnd = /[\p{L}\p{M}\p{N}_]$/u;
  const wordStart = /^[\p{L}\p{M}\p{N}_]/u;
  if (edited.startsWith(original)) {
    const rest = edited.slice(original.length);
    if (!wordEnd.test(original) || !wordStart.test(rest)) return rest.trimStart();
  }
  if (edited.endsWith(original)) {
    const rest = edited.slice(0, -original.length);
    if (!wordEnd.test(rest) || !wordStart.test(original)) return rest.trimEnd();
  }
  return edited;
}

export function unsentText(original: string, edited: string) {
  const trimmed = trimCaption(original, edited);
  if (trimmed !== edited || !original) return trimmed;
  // A chip inserted at the caret may split the caption. Move only the
  // new chips, and only if that reveals the complete sent text.
  const added = collectComposerContextReferences(edited).filter(
    (ref) => !original.includes(ref.source),
  );
  if (!added.length) return edited;
  let plain = edited;
  for (const ref of added) plain = removeInlineContextReference(plain, ref.contextId).prompt;
  const remainder = trimCaption(original, plain);
  if (remainder === plain) return edited;
  return [remainder, ...added.map((ref) => ref.source)].filter(Boolean).join(" ") + " ";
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
