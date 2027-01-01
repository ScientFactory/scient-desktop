import { latexOpensConditional } from "./latexDocumentOwnCommands";

/**
 * The document's own text as a reader at one place sees it: what TeX has read before the block
 * the place stands in, and everything it reads. One source; both are read lazily.
 */
export interface LatexOwnText {
  readonly before: () => string;
  readonly all: () => string;
}

/** Own text with no place in it: all of it counts as read before. */
export const latexOwnTextOf = (text: () => string): LatexOwnText => ({ before: text, all: text });

/**
 * Whether `\name`, ending at `at` in `source`, opens a conditional here. True when what TeX read
 * before this block makes it one; false when nothing TeX reads does; "unknown" when only this
 * block or later text declares it: not proved either way here.
 */
export function latexConditionalHere(
  name: string,
  source: string,
  at: number,
  own: LatexOwnText,
): boolean | "unknown" {
  if (latexOpensConditional(name, source, at, own.before)) return true;
  if (own.before === own.all || !latexOpensConditional(name, source, at, own.all)) return false;
  return "unknown";
}
