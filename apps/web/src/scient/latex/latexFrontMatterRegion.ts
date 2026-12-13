import type { JSONContent } from "@tiptap/core";

interface Block {
  readonly node: JSONContent;
  readonly source: string;
}

const kind = (block: Block) =>
  block.node.type === "latexRichPreview"
    ? String(block.node.attrs?.kind ?? "")
    : block.node.type === "latexScientific" && block.node.attrs?.environment === "abstract"
      ? "abstract"
      : "";

/**
 * The title block opens the run of declarations (and an abstract the class collects) that ends
 * at `\maketitle`. A collected abstract before that run stays in source.
 */
export function latexFrontMatterRegion(
  blocks: readonly Block[],
  collectsAbstract: boolean,
): { readonly start: number; readonly maketitle: number; readonly sourceAbstracts: number[] } {
  const titles = blocks.flatMap((block, index) => (kind(block) === "title" ? [index] : []));
  const maketitle = titles.length === 1 ? titles[0]! : -1;
  if (maketitle < 0) return { start: -1, maketitle, sourceAbstracts: [] };
  const member = (block: Block) =>
    kind(block) === "documentCommand" || (collectsAbstract && kind(block) === "abstract");
  let start = maketitle;
  while (start > 0 && member(blocks[start - 1]!)) start--;
  const sourceAbstracts = collectsAbstract
    ? blocks.flatMap((block, index) => (index < start && kind(block) === "abstract" ? [index] : []))
    : [];
  return { start, maketitle, sourceAbstracts };
}
