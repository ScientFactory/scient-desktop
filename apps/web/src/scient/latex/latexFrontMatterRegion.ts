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
 * The title block opens the run of declarations and abstracts that ends at `\maketitle`.
 * Every block keeps its own place and source.
 */
export function latexFrontMatterRegion(blocks: readonly Block[]): {
  readonly start: number;
  readonly maketitle: number;
} {
  const titles = blocks.flatMap((block, index) => (kind(block) === "title" ? [index] : []));
  const maketitle = titles.length === 1 ? titles[0]! : -1;
  let start = maketitle;
  while (start > 0 && ["documentCommand", "abstract"].includes(kind(blocks[start - 1]!))) start--;
  return { start, maketitle };
}
