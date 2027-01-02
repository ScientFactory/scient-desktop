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
  parts: Iterable<NumberingPart>;
}

/** Whether a block can go on with the author's own \be … \ee. It can span text, a spacing command
 * on a line of its own and what the display holds, but never a heading or another display. */
function continues(env: string, { node: { type }, source }: LatexVisualSourceBlock) {
  if (type === "paragraph" || type === "latexRawBlock") return true;
  if (type !== "latexRichPreview" && type !== "latexDisplayMath") return false;
  return env === "subequations" || !/\\begin(?![A-Za-z@])/u.test(source);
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
    if (source !== block.source && !source.trim()) return { source, parts: [] };
    const { unclosed } = numbering;
    const continued =
      !!unclosed?.text && unclosed.text.length <= 20_000 && continues(unclosed.env, block);
    const parts = numberingParts(source, numbering, continued);
    return { source, parts: references ? Array.from(parts) : parts };
  }

  const prepared = references && blocks.map(read);
  return {
    tracksReferences,
    read: (at: number) => prepared?.[at] ?? read(blocks[at]!),
  };
}
