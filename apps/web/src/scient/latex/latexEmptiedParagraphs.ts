import type { JSONContent } from "@tiptap/core";
import { isLatexEmptyWrapper } from "./latexBeamer";
import type { LatexBlockOrigins } from "./latexBlockOrigins";

const empty = (node: JSONContent | undefined) =>
  node?.type === "paragraph" && !(node.content ?? []).length;

/** The node `child` was: the one with its source id or, with none, the one in its place. */
function counterpart(
  child: JSONContent,
  index: number,
  children: readonly JSONContent[],
  previous: readonly JSONContent[],
): JSONContent | undefined {
  const id = child.attrs?.sourceId;
  if (typeof id === "string") return previous.find((old) => old.attrs?.sourceId === id);
  return previous.length === children.length ? previous[index] : undefined;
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
  let changed = false;
  const kept: JSONContent[] = [];
  const at: (number | null)[] = [];
  const place: (number | null)[] = [];
  const inner: (LatexBlockOrigins | null)[] = [];
  for (const [index, child] of children.entries()) {
    const old = counterpart(child, index, children, before);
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
    at.push(origins?.at[index] ?? null);
    place.push(origins?.place[index] ?? null);
    inner.push(own.origins);
  }
  return {
    content: changed && kept.length ? { ...next, content: kept } : next,
    origins: origins && (kept.length ? { at, place, inner } : origins),
  };
}
