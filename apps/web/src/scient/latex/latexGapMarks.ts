import type { JSONContent } from "@tiptap/core";
import { latexMarkKey } from "./latexTextFormatting";

/**
 * A changed gap between two kept units as the text inside the formatting around it: the marks
 * both neighbours, every unit it held and every unit it gets share enclose it in the source,
 * so its own source holds none of them. Without a neighbour on a side, nothing encloses it.
 */
export function latexGapOutsideMarks(
  original: readonly JSONContent[],
  desired: readonly JSONContent[],
  left: JSONContent | null,
  right: JSONContent | null,
): { original: JSONContent[]; desired: JSONContent[] } {
  const keys = (node: JSONContent) => new Set((node.marks ?? []).map(latexMarkKey));
  let shared = left && right ? keys(left) : new Set<string>();
  for (const node of [right, ...original, ...desired])
    if (node) shared = new Set([...shared].filter((key) => keys(node).has(key)));
  const inside = (node: JSONContent): JSONContent => {
    if (!shared.size || !node.marks?.length) return node;
    const { marks, ...rest } = node;
    const kept = marks.filter((mark) => !shared.has(latexMarkKey(mark)));
    return kept.length ? { ...rest, marks: kept } : rest;
  };
  return { original: original.map(inside), desired: desired.map(inside) };
}
