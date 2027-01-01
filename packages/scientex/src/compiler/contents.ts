import { contentsEntryRange } from "./boundaries";
import { parseInline } from "./inline";
import { latexFrontMatterFields } from "../latexFrontMatterFields";
import { type JSONContent } from "../nodes";
import { isLatexTitleBlockCommand } from "../latexDocumentStructure";
import { latexFrontMatterRegion } from "../latexFrontMatterRegion";
import { type LatexVisualSourceBlock, type LatexVisualSetup } from "./model";
import { frontMatterDeclarations, titleMetadata } from "./frontMatter";
import { latexEnvironmentContainer } from "../latexEnvironmentContainers";
import { declaresLetterValue, latexLetterDeclarations } from "../latexLetterValues";
import { documentOwnNames } from "./setup";
import { signaturePackages } from "./macros";
import { environmentContainerLayout } from "./structure";

export const LATEX_HEADING_STYLES = [
  { level: 6, command: "chapter", label: "Chapter" },
  { level: 1, command: "section", label: "Section" },
  { level: 2, command: "subsection", label: "Subsection" },
  { level: 3, command: "subsubsection", label: "Subsubsection" },
  { level: 4, command: "paragraph", label: "Paragraph heading" },
  { level: 5, command: "subparagraph", label: "Subparagraph heading" },
] as const;

export function contentsEntry(source: string, from: number) {
  const range = contentsEntryRange(source, from);
  if (!range || range.file !== "toc") return null;
  const heading = LATEX_HEADING_STYLES.find((style) => style.command === range.kind);
  if (!heading && range.kind !== "part") return null;
  const content = parseInline(range.title);
  if (!content) return null;
  return {
    ...range,
    level: heading?.level === 6 || range.kind === "part" ? 0 : heading!.level,
    display: content
      .map((node) => node.text ?? String(node.attrs?.tex ?? node.attrs?.argument ?? ""))
      .join(""),
  };
}

/**
 * The title block is drawn at the first declaration of the front matter that ends at
 * `\maketitle` (`latexFrontMatterRegion`), or at the start of Elsevier's `frontmatter`
 * environment (`frontmatter`); `\maketitle` then prints nothing more, and a keyword list it
 * draws is not drawn again. Every other block keeps its own source and place.
 */
export function anchorTitleBlock(
  blocks: LatexVisualSourceBlock[],
  source: string,
  setupPreamble: string,
  frontmatter: boolean,
) {
  const hidden = (block: LatexVisualSourceBlock, environment: string) => ({
    ...block,
    node: {
      type: "latexRichPreview",
      attrs: {
        kind: "documentCommand",
        environment,
        raw: block.source,
        body: "",
        editable: true,
        sourceId: block.id,
      },
    },
  });
  const fields = latexFrontMatterFields(setupPreamble || source);
  // Elsevier's frontmatter environment prints the title block of the declarations in force.
  const elsevier = frontmatter && ["elsarticle", "cas-sc", "cas-dc"].includes(fields.documentClass);
  const isDeclaration = (block: { node: JSONContent }) =>
    block.node.type === "latexRichPreview" &&
    block.node.attrs?.kind === "documentCommand" &&
    isLatexTitleBlockCommand(String(block.node.attrs.environment));
  const region = latexFrontMatterRegion(blocks, isDeclaration);
  // A keyword list or concept among the title block's declarations is drawn in it.
  const entries = frontMatterDeclarations(source, setupPreamble, fields).flatMap(
    ({ command, index }) => (index < 0 ? [] : [command.from]),
  );
  if (!elsevier)
    for (const [index, block] of blocks.slice(0, Math.max(region.maketitle, 0)).entries())
      if (
        Array.isArray(block.node.attrs?.pieces) &&
        entries.some((from) => from >= block.from && from < block.to)
      )
        blocks[index] = hidden(block, "titleBlockEntry");
  const start = elsevier ? 0 : region.start;
  if (start < 0 || (!elsevier && start === region.maketitle)) return;
  const attrs = elsevier
    ? { kind: "title", ...titleMetadata(source, setupPreamble), editable: true }
    : blocks[region.maketitle]!.node.attrs!;
  const anchor = blocks[start];
  // A declaration that prints nothing where it stands hosts the title block; otherwise the
  // block is drawn before the region, from no source of its own.
  if (anchor && isDeclaration(anchor))
    blocks[start] = {
      ...anchor,
      node: {
        type: "latexRichPreview",
        attrs: { ...attrs, raw: anchor.source, sourceId: anchor.id },
      },
    };
  else {
    const from = anchor?.from ?? 0;
    const id = `latex-title-${from}`;
    blocks.splice(start, 0, {
      id,
      from,
      to: from,
      source: "",
      editable: true,
      node: { type: "latexRichPreview", attrs: { ...attrs, raw: "", sourceId: id } },
    });
  }
  if (elsevier) return;
  const maketitle = region.maketitle + (anchor && isDeclaration(anchor) ? 0 : 1);
  blocks[maketitle] = hidden(blocks[maketitle]!, "maketitle");
}

export function latexRomanNumber(value: number): string {
  let remaining = value;
  let result = "";
  for (const [amount, numeral] of [
    [1000, "M"],
    [900, "CM"],
    [500, "D"],
    [400, "CD"],
    [100, "C"],
    [90, "XC"],
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ] as const) {
    while (remaining >= amount) {
      result += numeral;
      remaining -= amount;
    }
  }
  return result;
}

/** Letters read the sender and signer current where they stand, after body declarations. */
export function resolveLetterValues(
  blocks: LatexVisualSourceBlock[],
  setup: LatexVisualSetup,
  documentSource: string,
) {
  let current = setup.letter;
  if (!current) return;
  const own = documentOwnNames(documentSource, setup);
  for (const [index, block] of blocks.entries()) {
    const range =
      block.node.type === "latexScientific" && block.node.attrs?.environment === "letter"
        ? latexEnvironmentContainer(
            block.source,
            setup.environmentDefinitions,
            setup.exam,
            signaturePackages(setup),
          )
        : null;
    if (range) {
      blocks[index] = {
        ...block,
        node: {
          ...block.node,
          attrs: {
            ...block.node.attrs,
            layout: environmentContainerLayout(block.source, range, setup, current, own),
          },
        },
      };
    } else if (declaresLetterValue(block.source))
      current = latexLetterDeclarations(block.source, current);
  }
}
