import type { LatexVisualSourceBlock } from "../latexVisualDocument";
import type { numberingInput } from "./inkCounterConditions";
import {
  numberingParts,
  numberingShorthands,
  type DisplayShorthands,
  type NumberingPart,
} from "./inkCounterSource";
import { EquationReferences } from "./inkEquationReferences";

export interface NumberedBlock {
  source: string;
  continued: boolean;
  parts: Iterable<NumberingPart>;
}

/** Keep the source and its numbering instructions together. Mathtools alone
 * needs to finish reading the references before numbering the first display.
 * Other papers can consume each block immediately. */
export function counterBlocks(
  blocks: readonly LatexVisualSourceBlock[],
  input: ReturnType<typeof numberingInput>,
  shorthands: DisplayShorthands,
) {
  const tracksReferences =
    input.preamble.includes("showonlyrefs") ||
    blocks.some(({ source }) => source.includes("showonlyrefs"));
  const references = tracksReferences ? new EquationReferences() : undefined;
  const numbering = numberingShorthands(input.preamble, shorthands, references);

  function read(block: LatexVisualSourceBlock): NumberedBlock {
    const source = input.read(block.source);
    if (source !== block.source && !source.trim()) return { source, continued: false, parts: [] };
    const { type } = block.node;
    // The author's own \be … \ee can span text blocks but never a heading.
    const pending = numbering.unclosed?.text;
    const continued =
      !!pending && pending.length <= 20_000 && (type === "paragraph" || type === "latexRawBlock");
    const parts = numberingParts(source, numbering, continued);
    return { source, continued, parts: references ? Array.from(parts) : parts };
  }

  const prepared = references && blocks.map(read);
  return {
    tracksReferences,
    read: (at: number) => prepared?.[at] ?? read(blocks[at]!),
  };
}
