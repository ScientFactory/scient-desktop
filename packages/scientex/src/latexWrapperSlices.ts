import { latexInlineWrapper } from "./latexBeamer";

/** Source bytes a removed text unit owned. */
type Owned = { readonly from: number; readonly to: number };

/** A source with selected slices deleted, and where each slice stood in it. */
export type LatexSlicedSource = { readonly source: string; readonly edges: readonly number[] };

const COMMENT = /%[^\r\n]*(?:\r?\n[\t ]*)?/gu;
// One wrapper's opening, as `\only<+->{`, `\colorbox {red}  {` or `\alert{`.
const OPENING = /\\[A-Za-z]+\s*(?:<[^<>{}]*>\s*)?(?:\{[^{}]*\}\s*)*\{$/u;
// One wrapper's closing, with an overlay written after it, as `}<+->`.
const CLOSING = /^\}(?:\s*<[^<>{}\r\n]*>)?/u;

/**
 * Deletes what an edit across wrappers removed, each wrapper's selected slice at its own place:
 * runs of removed units whose gaps hold only spaces and comments. Nothing else is written.
 */
export function latexWithoutSlices(source: string, removed: readonly Owned[]): LatexSlicedSource {
  const slices: Owned[] = [];
  for (const unit of removed) {
    const last = slices.at(-1);
    const gap = last ? source.slice(last.to, unit.from).replace(COMMENT, "") : null;
    if (last && gap !== null && /^\s*$/u.test(gap))
      slices[slices.length - 1] = { ...last, to: unit.to };
    else slices.push({ from: unit.from, to: unit.to });
  }
  let result = "";
  let at = 0;
  const edges: number[] = [];
  for (const slice of slices) {
    result += source.slice(at, slice.from);
    edges.push(result.length);
    at = slice.to;
  }
  return { source: result + source.slice(at), edges };
}

/**
 * The sources an emptied wrapper's command leaves or does not: removing the commands at `edges`
 * whose body is now empty, one level of nesting at a time.
 */
export function latexWithoutEmptied(sliced: LatexSlicedSource): LatexSlicedSource[] {
  const variants = [sliced];
  for (let current = sliced; ;) {
    const empty = emptiedCommand(current);
    if (!empty) return variants;
    const size = empty.to - empty.from;
    current = {
      source: current.source.slice(0, empty.from) + current.source.slice(empty.to),
      edges: current.edges.map((edge) =>
        edge <= empty.from ? edge : edge >= empty.to ? edge - size : empty.from,
      ),
    };
    variants.push(current);
  }
}

/** The first wrapper command with an empty body at one of the edges. */
function emptiedCommand({ source, edges }: LatexSlicedSource): Owned | null {
  for (const edge of edges)
    for (let at = edge - 1; at >= 0 && edge - at < 400; at--) {
      if (source[at] !== "\\") continue;
      const wrapper = latexInlineWrapper(source, at, new Map());
      if (wrapper && !wrapper.body.value && wrapper.body.from === edge)
        return { from: at, to: wrapper.body.end };
    }
  return null;
}

/**
 * Where text typed after the deletion may go: at each slice's place, past the closings right of
 * it, or before the openings left of it. The reparse decides which one holds the text's marks.
 */
export function latexSliceInsertions({ source, edges }: LatexSlicedSource): number[] {
  const places = new Set<number>();
  for (const edge of edges) {
    places.add(edge);
    for (let at = edge, match; (match = CLOSING.exec(source.slice(at)));) {
      at += match[0].length;
      places.add(at);
    }
    for (let at = edge, match; (match = OPENING.exec(source.slice(0, at)));) {
      at -= match[0].length;
      places.add(at);
    }
  }
  return [...places];
}
