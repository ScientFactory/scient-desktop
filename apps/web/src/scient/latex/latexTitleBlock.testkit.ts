import type { JSONContent } from "@tiptap/core";
import type { LatexFrontMatterEntry } from "./latexVisualDocument";

/** A title block node's declarations, in source order. */
export function titleEntries(node: JSONContent): LatexFrontMatterEntry[] {
  return (node.attrs?.frontMatter ?? []) as LatexFrontMatterEntry[];
}

/**
 * Types into a declaration's text field in a title block node, as the view does: the `nth`
 * declaration named `name`, its `piece`th piece (by default its only text field, or "last").
 * `text` is the field's new text, or how its current text changes.
 */
export function typeInTitleField(
  node: JSONContent,
  name: string,
  text: string | ((current: string) => string),
  { nth = 0, piece }: { nth?: number; piece?: number | "last" } = {},
) {
  const entries = titleEntries(node);
  const entry = entries.filter((item) => item.name === name)[nth];
  if (!entry) throw new Error(`no ${name} declaration ${nth}`);
  const fields = entry.pieces.flatMap((item, at) => (item.editable ? [at] : []));
  const place =
    piece === "last" ? fields.at(-1)! : (piece ?? (fields.length === 1 ? fields[0]! : -1));
  const current = entry.pieces[place];
  if (!current?.editable) throw new Error(`no text field ${piece} in ${name}`);
  const next = typeof text === "string" ? text : text(current.text);
  node.attrs!.frontMatter = entries.map((item) =>
    item === entry
      ? {
          ...item,
          pieces: item.pieces.map((part, at) => (at === place ? { ...part, text: next } : part)),
        }
      : item,
  );
}
