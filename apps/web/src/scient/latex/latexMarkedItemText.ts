import type { JSONContent } from "@tiptap/core";

/** A node's text, one line per block, so no two blocks' texts run together. */
function blockText(node: JSONContent): string {
  if (node.type === "text") return node.text ?? "";
  const children = (node.content ?? []).map(blockText);
  return children.join(node.content?.some((child) => child.type === "text") ? "" : "\n");
}

function occurrences(text: string, part: string): number {
  let count = 0;
  for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + part.length)) count++;
  return count;
}

/**
 * Whether a marked item (an `\item[X]` label, or an exam opener with a title, points, bonus or
 * correct mark) of `before` is gone from `after` while its text stays: lifted or joined, so its
 * marker would be lost. An item is known by its place and bytes in its list's source, never by
 * equal text; a deleted item takes one occurrence of its text along.
 */
export function latexMarkedItemTextMoved(
  before: readonly JSONContent[],
  after: readonly JSONContent[],
): boolean {
  const marked = (nodes: readonly JSONContent[]): Array<{ key: string; text: string }> =>
    nodes.flatMap((node) => [
      ...(node.type === "listItem" &&
      (node.attrs?.sourceMeta?.itemSource !== undefined ||
        typeof node.attrs?.latexExamItem?.opening === "string")
        ? [
            {
              key: `${node.attrs.sourceMeta?.from}:${node.attrs.sourceMeta?.source}`,
              text: blockText(node),
            },
          ]
        : []),
      ...marked(node.content ?? []),
    ]);
  const kept = marked(after);
  const take = (found: number) => found >= 0 && !!kept.splice(found, 1).length;
  const unmatched = marked(before).filter(
    (item) => !take(kept.findIndex((other) => other.key === item.key)),
  );
  const gone = new Map<string, number>();
  // A marked item that carries its marker to a new place (a paste) is the one that moved there.
  for (const item of unmatched)
    if (!take(kept.findIndex((other) => other.text === item.text)) && item.text.trim())
      gone.set(item.text, (gone.get(item.text) ?? 0) + 1);
  if (!gone.size) return false;
  const was = before.map(blockText).join("\n");
  const is = after.map(blockText).join("\n");
  return [...gone].some(([text, count]) => occurrences(was, text) - occurrences(is, text) < count);
}
