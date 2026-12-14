import type { JSONContent } from "@tiptap/core";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { latexBlockUnwrapPlan, type LatexBlockSource } from "./latexBlockConversion";
import { latexAutomaticItems, latexListStart } from "./latexListNumbering";
import {
  latexVisualNodeSignature,
  projectLatexVisualDocument,
  type LatexVisualDocument,
  type LatexVisualDocumentChange,
} from "./latexVisualDocument";

/**
 * A keyboard lift of paragraphs out of one top-level quote or list, such as Backspace at the
 * start of a quote or Shift-Tab on an item, written as Paragraph and No list write it: only the
 * wrapper's lines go. Undefined when `next` is not such a lift of the current document, or when
 * a list's lift is left to the list writer; null when Paragraph refuses a quote's.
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
  const edit = latexBlockUnwrapPlan(context, { index: prefix, count: 1 }, children ?? undefined);
  if (typeof edit !== "object" || !edit)
    return before[prefix]!.type === "blockquote" ? null : undefined;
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
  if (!["blockquote", "bulletList", "orderedList"].includes(wrapper.type ?? "")) return undefined;
  const all = wrapper.content ?? [];
  // A lifted item leaves its paragraphs.
  const inner = (node: JSONContent) =>
    wrapper.type === "blockquote" ? [node] : (node.content ?? []);
  const kept = (node: JSONContent | undefined) =>
    node && node.type === wrapper.type ? (node.content?.length ?? 0) : 0;
  const first = kept(lifted[0]);
  const last = all.length - (lifted.length > 1 ? kept(lifted.at(-1)) : 0);
  if (first >= last) return undefined;
  const expected = [
    ...(first > 0 ? [{ ...wrapper, content: all.slice(0, first) }] : []),
    ...all.slice(first, last).flatMap(inner),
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

/**
 * A nested lift leaves the first items under their parent and puts the rest under the last
 * lifted item. Both lists copy the original attributes. Before rebinding their source ranges,
 * the metadata object identifies that exact list, even beside another with identical TeX.
 */
export function latexNestedLiftContent(before: JSONContent, next: JSONContent): JSONContent {
  if (before === next || before.type !== next.type || !before.content || !next.content) return next;
  const previous = before.content;
  const content = next.content;
  const added = content.length - previous.length;
  if (added < 0) return next;
  const at = previous.findIndex(
    (child, i) =>
      child !== content[i] &&
      latexVisualNodeSignature(child) !== latexVisualNodeSignature(content[i]!),
  );
  if (at < 0) return next;
  const replace = (parent: JSONContent, index: number, child: JSONContent) => ({
    ...parent,
    content: parent.content!.with(index, child),
  });
  if (!added) {
    const child = latexNestedLiftContent(previous[at]!, content[at]!);
    return child === content[at] ? next : replace(next, at, child);
  }
  if (next.type !== "orderedList" && next.type !== "bulletList") return next;
  const parent = content[at]!;
  const lifted = content[at + added]!;
  if (!parent.content?.length) return next;
  const head = parent.content.at(-1)!;
  const tail = lifted.content?.at(-1);
  const original = previous[at]!.content?.[parent.content.length - 1];
  const owner = original?.attrs?.sourceMeta;
  if (
    !owner ||
    !head.attrs?.latexListLead ||
    !tail?.attrs?.latexListLead ||
    head.attrs.sourceMeta !== owner ||
    tail.attrs.sourceMeta !== owner ||
    !head.content?.length ||
    !tail.content?.length ||
    head.content.length + added + tail.content.length !== original?.content?.length
  )
    return next;
  const rest = { ...tail, attrs: { ...tail.attrs, latexListLead: null } };
  return replace(next, at + added, replace(lifted, -1, rest));
}

/**
 * `next` with the numbered items after a keyboard lift out of one top-level numbered list
 * starting where they were, as No list numbers them: Shift-Tab on a middle item copies the
 * list's own start to the items after it.
 */
export function latexContinuedNumbering(
  projection: LatexVisualDocument,
  next: JSONContent,
): JSONContent {
  const before = projection.content.content ?? [];
  const after = next.content ?? [];
  const index = before.findIndex(
    (node, position) =>
      latexVisualNodeSignature(node) !== latexVisualNodeSignature(after[position] ?? {}),
  );
  const list = before[index];
  if (list?.type !== "orderedList" && list?.type !== "bulletList") return next;
  const items = list.content ?? [];
  const tail = after.length - before.length + index;
  const rest = after[tail];
  const lifted = after.slice(index, tail);
  const head = lifted[0]?.type === list.type ? (lifted[0].content?.length ?? 0) : 0;
  const last = items.length - (rest?.type === list.type ? (rest.content?.length ?? 0) : 0);
  const expected = [
    ...(head > 0 ? [{ ...list, content: items.slice(0, head) }] : []),
    ...items.slice(head, last).flatMap((item) => item.content ?? []),
    { ...list, content: items.slice(last) },
  ];
  const signature = (node: JSONContent) => latexVisualNodeSignature({ ...node, attrs: {} });
  if (
    head >= last ||
    last >= items.length ||
    expected.length !== lifted.length + 1 ||
    ![...lifted, rest!].every((node, at) => signature(node) === signature(expected[at]!)) ||
    after.slice(tail + 1).length !== before.slice(index + 1).length
  )
    return next;
  // What stands before the first item (counter commands, a conditional, a switch) stays once,
  // with the first list that remains: the one before the lifted item when there is one.
  const lead = head > 0 && rest!.attrs?.latexListLead != null ? { latexListLead: null } : {};
  // After a counter command, or with numbers already withheld, the later items' start is not
  // proved: no start is written for them. An itemize list has none.
  if (
    list.type === "bulletList" ||
    list.attrs?.latexListNumbers === "unknown" ||
    items
      .slice(0, last + 1)
      .some((item) => item.attrs?.latexCounterStep || item.attrs?.latexItemNumbers)
  ) {
    const content = [...after];
    content[tail] = { ...rest!, attrs: { ...rest!.attrs, ...lead } };
    return { ...next, content };
  }
  const start =
    latexListStart(before, list, (node) => ({
      type: node.type ?? "",
      attrs: node.attrs,
      children: node.content ?? [],
    })) + latexAutomaticItems(items.slice(0, last));
  const content = [...after];
  content[tail] = {
    ...rest!,
    attrs: { ...rest!.attrs, ...lead, sourceId: null, start, resume: false },
  };
  return { ...next, content };
}
