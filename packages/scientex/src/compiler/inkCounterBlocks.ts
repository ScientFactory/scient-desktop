import { standaloneHeading } from "../latexHeadingSource";
import type { LatexVisualSourceBlock } from "../latexVisualDocument";
import type { numberingInput } from "./inkCounterConditions";
import {
  contextCommands,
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

  let prefix = "";
  function read(block: LatexVisualSourceBlock, at: number): NumberedBlock {
    const source = input.read(block.source);
    const before = prefix;
    prefix = "";
    if (source !== block.source && !source.trim()) return { source, parts: [] };
    const { unclosed } = numbering;
    // A heading starts its own editable block even when its command is the
    // argument of a macro immediately before it, as in \wrap\section{Title}.
    // Read that call with the heading so its labels keep the right destination.
    const next = blocks[at + 1];
    if (!unclosed && next && block.to === next.from && standaloneHeading(next.source)) {
      const name = /^\s*\\([A-Za-z@]+)\s*$/u.exec(source)?.[1];
      const macro = name && numbering.commands.get(name);
      if (macro && macro.kind === "macro" && macro.parameters.some((p) => !p.optional)) {
        prefix = source;
        return { source, parts: [] };
      }
    }
    const continued =
      !!unclosed?.text && unclosed.text.length <= 20_000 && continues(unclosed.env, block);
    const parts = numberingParts(before + source, numbering, continued);
    return { source, parts: references ? Array.from(parts) : parts };
  }

  const prepared = references && blocks.map(read);
  return {
    tracksReferences,
    contextCommands: () => contextCommands(numbering),
    read: (at: number) => prepared?.[at] ?? read(blocks[at]!, at),
  };
}
