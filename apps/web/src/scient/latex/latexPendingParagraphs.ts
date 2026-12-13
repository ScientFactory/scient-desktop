import type { JSONContent } from "@tiptap/core";

interface BlockLike {
  readonly type?: string | { readonly name: string } | undefined;
  readonly attrs?: Record<string, unknown> | null | undefined;
  readonly content?: unknown;
  readonly childCount?: number | undefined;
}

const typeName = (node: BlockLike) =>
  typeof node.type === "string" ? node.type : (node.type?.name ?? "");
const isEmptyParagraph = (node: BlockLike) =>
  typeName(node) === "paragraph" &&
  !(node.childCount ?? (node.content as readonly unknown[] | undefined)?.length ?? 0);

/**
 * Which top-level blocks are new empty paragraphs: Enter's paragraph before it has text,
 * kept in the live editor only, at its place, and written once it has content. An empty
 * paragraph the source has (an authored `\par`) is the source's, claimed once by its id.
 */
function latexPendingParagraphs(
  live: readonly BlockLike[],
  projected: readonly JSONContent[],
): boolean[] {
  const authored = new Map<unknown, number>();
  for (const node of projected)
    if (isEmptyParagraph(node))
      authored.set(node.attrs?.sourceId, (authored.get(node.attrs?.sourceId) ?? 0) + 1);
  return live.map((node) => {
    if (!isEmptyParagraph(node)) return false;
    const left = authored.get(node.attrs?.sourceId) ?? 0;
    if (left > 0) {
      authored.set(node.attrs?.sourceId, left - 1);
      return false;
    }
    return true;
  });
}

/** The content to write: the live document without its pending paragraphs. */
export function withoutLatexPendingParagraphs(
  content: JSONContent,
  projected: JSONContent,
): JSONContent {
  const children = content.content ?? [];
  const pending = latexPendingParagraphs(children, projected.content ?? []);
  return pending.some(Boolean)
    ? { ...content, content: children.filter((_, index) => !pending[index]) }
    : content;
}

interface ProjectionLike {
  readonly content: JSONContent;
  readonly blocks: readonly { readonly source: string }[];
}

/**
 * The content to show for `next`: each pending paragraph stays after the block it followed,
 * found by that block's source nearest its old place, or at the start; one whose block is
 * gone is dropped.
 */
export function withLatexPendingParagraphs(
  next: ProjectionLike,
  live: JSONContent,
  previous: ProjectionLike,
): JSONContent {
  const children = live.content ?? [];
  const pending = latexPendingParagraphs(children, previous.content.content ?? []);
  if (!pending.some(Boolean)) return next.content;
  const shown = [...(next.content.content ?? [])];
  const places: { after: number; node: JSONContent }[] = [];
  let kept = 0;
  for (const [index, node] of children.entries()) {
    if (!pending[index]) {
      kept++;
      continue;
    }
    let after = -1;
    if (kept) {
      const source = previous.blocks[kept - 1]?.source;
      after = -2;
      for (let distance = 0; distance < next.blocks.length && after === -2; distance++)
        for (const candidate of [kept - 1 - distance, kept - 1 + distance])
          if (next.blocks[candidate]?.source === source) {
            after = candidate;
            break;
          }
    }
    if (after > -2) places.push({ after, node: { type: "paragraph", attrs: node.attrs ?? {} } });
  }
  for (const { after, node } of places.toReversed()) shown.splice(after + 1, 0, node);
  return { ...next.content, content: shown };
}

/** A live top-level index as the projection's block index, or -1 for a pending paragraph. */
export function latexProjectionBlockIndex(
  live: readonly BlockLike[],
  projected: readonly JSONContent[],
  index: number,
): number {
  const pending = latexPendingParagraphs(live, projected);
  if (pending[index]) return -1;
  return index - pending.slice(0, index).filter(Boolean).length;
}
