/** Runs of units an edit kept: [old index, new index, length], in order. */
export type LatexKeptRuns = readonly (readonly [number, number, number])[];

/** The runs of one edit that kept the first `prefix` and last `suffix` units. */
export const latexKeptEnds = (
  prefix: number,
  suffix: number,
  oldLength: number,
  newLength: number,
): LatexKeptRuns =>
  [
    [0, 0, prefix],
    [oldLength - suffix, newLength - suffix, suffix],
  ].filter(([, , length]) => length! > 0) as [number, number, number][];
