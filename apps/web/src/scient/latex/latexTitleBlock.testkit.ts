import type { JSONContent } from "@tiptap/core";
import { latexKeptEnds } from "./latexEditRanges";
import type { LatexFieldPiece } from "./latexFieldPieces";
import type { LatexFrontMatterEntry } from "./latexVisualDocument";

/**
 * A text field piece after one input from its text to `next`, as the field reports it: the
 * ends the input kept.
 */
export function typedPiece(piece: LatexFieldPiece, next: string): LatexFieldPiece {
  const base = piece.text;
  let prefix = 0;
  while (prefix < Math.min(base.length, next.length) && base[prefix] === next[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < Math.min(base.length, next.length) - prefix &&
    base[base.length - 1 - suffix] === next[next.length - 1 - suffix]
  )
    suffix++;
  return {
    ...piece,
    text: next,
    edit: { base, same: latexKeptEnds(prefix, suffix, base.length, next.length) },
  };
}

export function nodes(node: JSONContent): JSONContent[] {
  return [node, ...(node.content ?? []).flatMap(nodes)];
}

export const titleNode = (content: JSONContent) =>
  nodes(content).find((node) => node.attrs?.kind === "title")!;

/** A title block node's declarations, in source order. */
export function titleEntries(node: JSONContent): LatexFrontMatterEntry[] {
  return (node.attrs?.frontMatter ?? []) as LatexFrontMatterEntry[];
}

/**
 * Types into a declaration's text field in a title block node, as the view does: the `nth`
 * declaration named `name`, its `piece`th piece (by default its only text field, or "last").
 * `text` is the field's new text, or how its current text changes; `edit` the input that made
 * it, by default one that kept the ends the texts share.
 */
export function typeInTitleField(
  node: JSONContent,
  name: string,
  text: string | ((current: string) => string),
  {
    nth = 0,
    piece,
    edit,
  }: { nth?: number; piece?: number | "last"; edit?: LatexFieldPiece["edit"] } = {},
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
          pieces: item.pieces.map((part, at) =>
            at !== place ? part : edit ? { ...part, text: next, edit } : typedPiece(part, next),
          ),
        }
      : item,
  );
}
