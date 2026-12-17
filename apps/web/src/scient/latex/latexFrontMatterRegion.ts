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

/** Text the author writes: a run of front matter ends at it. */
const PROSE = new Set(["paragraph", "heading", "bulletList", "orderedList", "blockquote"]);

/**
 * Where the title block stands in the front matter that ends at `\maketitle`: at the start of
 * the declarations and abstracts right before it, or earlier, at the first declaration of the
 * run of blocks that are not prose (a teaser, a figure). Every block keeps its own place and
 * source.
 */
export function latexFrontMatterRegion(
  blocks: readonly Block[],
  declaration: (block: Block) => boolean,
): {
  readonly start: number;
  readonly maketitle: number;
} {
  const titles = blocks.flatMap((block, index) => (kind(block) === "title" ? [index] : []));
  // Without a unique anchor there is no run of declarations to move.
  // A negative slice end would search every block except the last one.
  if (titles.length !== 1) return { start: -1, maketitle: -1 };
  const maketitle = titles[0]!;
  let start = maketitle;
  while (start > 0 && ["documentCommand", "abstract"].includes(kind(blocks[start - 1]!))) start--;
  let run = start;
  while (run > 0 && !PROSE.has(blocks[run - 1]!.node.type ?? "")) run--;
  const first = blocks.slice(run, start).findIndex(declaration);
  return { start: first < 0 ? start : run + first, maketitle };
}
