import type { JSONContent } from "@tiptap/core";

import { latexDocumentCommand } from "./latexDocumentStructure";
import { latexClassCommand, latexDocumentOwnNames } from "./latexDocumentOwnCommands";
import { latexFrontMatterLayout } from "./latexFrontMatterLayout";
import { maskLatexSource } from "./latexSourceSyntax";

interface Block {
  readonly node: JSONContent;
  readonly source: string;
}

/** A line the class prints after the abstract, at `\maketitle`; drawn there, locked. */
interface LatexTopMatterLine {
  readonly name: "keywords" | "ccsdesc";
  readonly text: string;
}

const TOP_MATTER = new Set(["keywords", "ccsdesc"]);

const isLine = (block: Block) =>
  block.node.type === "latexRichPreview" &&
  block.node.attrs?.kind === "documentCommand" &&
  TOP_MATTER.has(String(block.node.attrs.environment));

/**
 * REVTeX and acmart print keywords and CCS concepts after the abstract, CCS first. Drawn in
 * place only where that is where they print; otherwise drawn, locked, at `\maketitle`, and
 * hidden ones (`noshowkeys`, `printccs=false`) draw nothing.
 */
export function placeLatexTopMatterLines<T extends Block>(
  blocks: T[],
  documentSource: string,
  setupPreamble: string,
  printed: (value: string, name: string) => string,
): void {
  const begin = documentSource.indexOf("\\begin{document}");
  const preamble = setupPreamble || (begin < 0 ? documentSource : documentSource.slice(0, begin));
  const layout = latexFrontMatterLayout(preamble);
  if (!layout || !["revtex4-2", "acmart"].includes(layout.documentClass)) return;
  const maketitle = blocks.findIndex((block) => /^\s*\\maketitle(?![A-Za-z@])/u.test(block.source));
  if (maketitle < 0) return;
  const shows = (name: string) => (name === "keywords" ? layout.keywords : layout.concepts);
  const own = latexDocumentOwnNames(`${setupPreamble}\n${documentSource}`);
  const masked = maskLatexSource(preamble, { literals: true });
  const declared: LatexTopMatterLine[] = [];
  for (const match of masked.matchAll(/\\(?:keywords|ccsdesc)(?![A-Za-z@])/gu)) {
    const command = latexClassCommand(latexDocumentCommand(preamble, match.index), own);
    if (command && TOP_MATTER.has(command.name))
      declared.push({
        name: command.name as LatexTopMatterLine["name"],
        text: printed(command.value, command.name),
      });
  }
  const body = blocks.slice(0, maketitle).flatMap((block, index) => (isLine(block) ? [index] : []));
  const lastAbstract = blocks
    .slice(0, maketitle)
    .findLastIndex((block) => /^\s*\\begin\{abstract\}/u.test(block.source));
  const shown = body.filter((index) => shows(String(blocks[index]!.node.attrs!.environment)));
  const names = shown.map((index) => String(blocks[index]!.node.attrs!.environment));
  const inPlace =
    !declared.some((line) => shows(line.name)) &&
    shown.every((index) => index > lastAbstract) &&
    names.every((name, index) => name === "ccsdesc" || !names.slice(index).includes("ccsdesc"));
  const shownLines = shown.map((index) => ({
    name: blocks[index]!.node.attrs!.environment as LatexTopMatterLine["name"],
    text: String(blocks[index]!.node.attrs!.body ?? ""),
  }));
  const hidden = inPlace ? body.filter((index) => !shown.includes(index)) : body;
  for (const index of hidden) {
    const block = blocks[index]!;
    blocks[index] = {
      ...block,
      node: {
        type: "latexRichPreview",
        attrs: {
          kind: "documentCommand",
          environment: "unprinted",
          raw: block.source,
          body: "",
          editable: true,
          sourceId: block.node.attrs?.sourceId,
        },
      },
    };
  }
  if (inPlace) return;
  const lines = [...declared, ...shownLines].filter((line) => shows(line.name));
  // A later `\keywords` replaces an earlier one; every concept prints.
  const keywords = lines.filter((line) => line.name === "keywords").at(-1);
  const printedLines = [
    ...lines.filter((line) => line.name === "ccsdesc"),
    ...(keywords ? [keywords] : []),
  ];
  if (!printedLines.length) return;
  const made = blocks[maketitle]!;
  const entries = printedLines.map((line) => ({ ...line, editable: false, index: -1 }));
  const before = Array.isArray(made.node.attrs?.frontMatter) ? made.node.attrs.frontMatter : [];
  blocks[maketitle] = {
    ...made,
    node: {
      ...made.node,
      attrs: {
        ...made.node.attrs,
        frontMatter: made.node.attrs?.kind === "title" ? [...before, ...entries] : entries,
      },
    },
  };
}

/** Whether a title-block entry is a top-matter line drawn after the authors and date. */
export function isLatexTopMatterLine(entry: { readonly name: string; readonly index: number }) {
  return TOP_MATTER.has(entry.name) && entry.index === -1;
}
