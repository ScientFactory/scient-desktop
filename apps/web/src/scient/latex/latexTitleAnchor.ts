import type { JSONContent } from "@tiptap/core";

import type { LatexFrontMatterLayout } from "./latexFrontMatterLayout";

interface Block {
  readonly node: JSONContent;
  readonly source: string;
}

const isAbstract = (block: Block) => /^\s*\\begin\{abstract\}/u.test(block.source);

/**
 * The title moves to its first declaration only past declarations (and, in a verified class
 * that prints it in the title block, an abstract). An abstract such a class prints after the
 * title but declared before where the title is drawn stays in source.
 */
export function latexTitleAnchorPlan(
  blocks: readonly Block[],
  first: number,
  made: number,
  layout: LatexFrontMatterLayout | null,
): { readonly move: boolean; readonly sourceAbstracts: readonly number[] } {
  const abstractInTitle = layout !== null && layout.verified && layout.abstractInTitle;
  const silent = (block: Block) =>
    (block.node.type === "latexRichPreview" && block.node.attrs?.kind === "documentCommand") ||
    (abstractInTitle && isAbstract(block));
  const move =
    first >= 0 && made > first && blocks.slice(first + 1, made).every((block) => silent(block));
  const drawnAt = move ? first : made;
  const reordered = layout !== null && (!layout.verified || layout.abstractInTitle);
  const sourceAbstracts =
    reordered && drawnAt >= 0
      ? blocks.flatMap((block, index) => (index < drawnAt && isAbstract(block) ? [index] : []))
      : [];
  return { move, sourceAbstracts };
}
