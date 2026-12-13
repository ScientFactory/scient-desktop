import type { JSONContent } from "@tiptap/core";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { latexBlockUnwrapEdit, type LatexBlockSource } from "./latexBlockConversion";
import {
  latexVisualNodeSignature,
  projectLatexVisualDocument,
  type LatexVisualDocumentChange,
} from "./latexVisualDocument";

/**
 * A keyboard lift of paragraphs out of one top-level quote, such as Backspace at the start of
 * a quote, written as Paragraph writes it: only the wrapper's lines go. Undefined when `next` is
 * not such a lift of the current document, null when Paragraph refuses it.
 */
export function latexKeyboardLiftChange(
  context: LatexBlockSource,
  next: JSONContent,
): LatexVisualDocumentChange | null | undefined {
  const before = context.projection.content.content ?? [];
  const after = next.content ?? [];
  const key = latexVisualNodeSignature;
  let prefix = 0;
  while (
    prefix < before.length &&
    prefix < after.length &&
    key(before[prefix]!) === key(after[prefix]!)
  )
    prefix++;
  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    key(before.at(-1 - suffix)!) === key(after.at(-1 - suffix)!)
  )
    suffix++;
  if (before.length - prefix - suffix !== 1) return undefined;
  const children = liftedChildren(before[prefix]!, after.slice(prefix, after.length - suffix));
  if (children === undefined) return undefined;
  const edit = latexBlockUnwrapEdit(context, { index: prefix, count: 1 }, children ?? undefined);
  if (!edit) return null;
  const source = applyDocumentSourcePatches(edit.source, edit.patches);
  return {
    source,
    edit,
    structural: true,
    projection: projectLatexVisualDocument(source, 0, context.setup),
  };
}

/**
 * The children of `wrapper` that `lifted` takes out of it, null for all of them; undefined when
 * `lifted` is not the wrapper with some of its paragraphs moved out.
 */
function liftedChildren(wrapper: JSONContent, lifted: readonly JSONContent[]) {
  if (wrapper.type !== "blockquote") return undefined;
  const all = wrapper.content ?? [];
  const kept = (node: JSONContent | undefined) =>
    node && node.type === wrapper.type ? (node.content?.length ?? 0) : 0;
  const first = kept(lifted[0]);
  const last = all.length - (lifted.length > 1 ? kept(lifted.at(-1)) : 0);
  if (first >= last) return undefined;
  const expected = [
    ...(first > 0 ? [{ ...wrapper, content: all.slice(0, first) }] : []),
    ...all.slice(first, last),
    ...(last < all.length ? [{ ...wrapper, content: all.slice(last) }] : []),
  ];
  const same =
    expected.length === lifted.length &&
    expected.every(
      (node, index) => latexVisualNodeSignature(node) === latexVisualNodeSignature(lifted[index]!),
    );
  if (!same) return undefined;
  return first === 0 && last === all.length ? null : { first, last };
}
