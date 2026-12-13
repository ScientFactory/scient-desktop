import { latexFrontMatterText } from "./latexFrontMatter";
import { latexSourceArgument, maskLatexSource } from "./latexSourceSyntax";

/**
 * What the letter class prints around a letter, as display text: the values current at
 * `\opening` (sender, date) and `\closing` (signature, else name), letter.dtx 1009-1076.
 * `known` is false where a declaration Visual cannot read may change them.
 */
export interface LatexLetterValues {
  readonly known: boolean;
  readonly address: string | null;
  readonly signature: string | null;
  readonly name: string | null;
  /** The printed date; null for `\today`, which the view writes as today's date. */
  readonly date: string | null;
}

const LETTER_DECLARATION = /\\(address|signature|name|date)(?![A-Za-z@])/gu;

/**
 * `values` after the top-level declarations in `source` (before `until`, when given). A
 * declaration whose argument does not read leaves the values unknown.
 */
export function latexLetterDeclarations(
  source: string,
  values: LatexLetterValues,
  until = source.length,
): LatexLetterValues {
  const masked = maskLatexSource(source, { literals: true });
  const next: { -readonly [Key in keyof LatexLetterValues]: LatexLetterValues[Key] } = {
    ...values,
  };
  for (const match of masked.slice(0, until).matchAll(LETTER_DECLARATION)) {
    const argument =
      braceDepth(masked, match.index) === 0
        ? latexSourceArgument(source, match.index + match[0].length)
        : null;
    if (!argument) {
      next.known = false;
      continue;
    }
    const name = match[1] as "address" | "signature" | "name" | "date";
    // letter.dtx 1073: an empty signature prints the name instead.
    next[name] =
      (name === "date" && argument.value.trim() === "\\today") ||
      (name === "signature" && argument.value === "")
        ? null
        : latexFrontMatterText(argument.value);
  }
  return next;
}

function braceDepth(masked: string, to: number): number {
  let depth = 0;
  for (let at = 0; at < to; at++) {
    if (masked[at] === "\\") at++;
    else if (masked[at] === "{") depth++;
    else if (masked[at] === "}") depth--;
  }
  return depth;
}

/** Whether `source` declares a letter value anywhere: its effect is then read in order. */
export function declaresLetterValue(source: string): boolean {
  return /\\(?:address|signature|name|date)(?![A-Za-z@])/u.test(
    maskLatexSource(source, { literals: true }),
  );
}
