import type { JSONContent } from "@tiptap/core";
import { isLatexEmptyWrapper } from "./latexBeamer";
import type { LatexBlockOrigins } from "./latexBlockOrigins";

const empty = (node: JSONContent | undefined) =>
  node?.type === "paragraph" && !(node.content ?? []).length;

// A paste can repeat a source ID. As with a lookup in document order,
// the first occurrence still owns that ID.
function firstById(children: readonly JSONContent[]) {
  const index = new Map<string, JSONContent>();
  for (const child of children) {
    const id = child.attrs?.sourceId;
    if (typeof id === "string" && !index.has(id)) index.set(id, child);
  }
  return index;
}

/**
 * `next` without the paragraphs the user emptied, at any depth: an empty paragraph whose own
 * block had text. Removing it is the change written. An authored `\par` was empty before and
 * stays; so does the only paragraph of a document or container, and a list item's first.
 * `origins`, for `next`'s blocks, are returned for the blocks that stay.
 */
export function latexWithoutEmptiedParagraphs(
  next: JSONContent,
  previous: JSONContent | undefined,
  item: boolean,
  origins: LatexBlockOrigins | null,
): { content: JSONContent; origins: LatexBlockOrigins | null } {
  const children = next.content;
  if (!children?.length) return { content: next, origins };
  const before = previous?.content ?? [];
  let byId: Map<string, JSONContent> | undefined;
  let changed = false;
  const kept: JSONContent[] = [];
  const at: (number | null)[] = [];
  const place: (number | null)[] = [];
  const inner: (LatexBlockOrigins | null)[] = [];
  for (const [index, child] of children.entries()) {
    const id = child.attrs?.sourceId;
    const old =
      typeof id === "string"
        ? (byId ??= firstById(before)).get(id)
        : before.length === children.length
          ? before[index]
          : undefined;
    // A list item always has its first slot.
    const slot = item && index === 0;
    // An empty wrapper is an inline source piece. Leaving its place removes
    // only the command, preserving the authored gaps on both sides.
    if (
      children.length > 1 &&
      !slot &&
      empty(child) &&
      old?.type === "paragraph" &&
      !empty(old) &&
      !(old.content?.length === 1 && isLatexEmptyWrapper(old.content[0]!))
    ) {
      changed = true;
      continue;
    }
    const own = latexWithoutEmptiedParagraphs(
      child,
      old,
      child.type === "listItem",
      origins?.inner[index] ?? null,
    );
    if (own.content !== child) changed = true;
    kept.push(own.content);
    if (origins) {
      at.push(origins.at[index] ?? null);
      place.push(origins.place[index] ?? null);
      inner.push(own.origins);
    }
  }
  return {
    content: changed && kept.length ? { ...next, content: kept } : next,
    origins: origins && (kept.length ? { at, place, inner } : origins),
  };
}
