import type { LatexFrontMatterLayout } from "./latexFrontMatterLayout";

/** One front-matter declaration and its place among the document's own (-1: another file). */
export interface LatexDeclaredFrontMatter {
  readonly command: {
    readonly name: string;
    readonly option: string | null;
    readonly value: string;
  };
  readonly index: number;
}

/** Declarations that say who wrote the paper: an anonymous class prints none of them. */
const IDENTITY = new Set([
  "author",
  "affil",
  "affiliation",
  "address",
  "institute",
  "email",
  "ead",
  "orcid",
  "homepage",
  "thanks",
  "altaffiliation",
  "collaboration",
  "cortext",
  "fntext",
  "tnotetext",
  "authornote",
]);

const AFFILIATIONS = new Set(["affil", "affiliation", "address"]);

/** Declarations whose optional argument is a mark: an author's or an affiliation's labels. */
export const MARKED_FRONT_MATTER = new Set(["author", ...AFFILIATIONS]);

/** The lines the class prints in its title block, in the order it prints them. */
export function printedFrontMatter<T extends LatexDeclaredFrontMatter>(
  declared: readonly T[],
  layout: LatexFrontMatterLayout | null,
): T[] {
  const lines = declared.filter(
    ({ command }) =>
      !layout?.elsewhere.has(command.name) && !(layout?.anonymous && IDENTITY.has(command.name)),
  );
  if (!layout?.authorsFirst) return lines;
  return [
    ...lines.filter(({ command }) => !AFFILIATIONS.has(command.name)),
    ...lines.filter(({ command }) => AFFILIATIONS.has(command.name)),
  ];
}

/**
 * Whether the lines are drawn as the class prints them, so plain ones may be edited. A class
 * or package Visual has not read (authblk), and a layout it does not draw, keep them locked.
 */
export function frontMatterVerified(
  lines: readonly LatexDeclaredFrontMatter[],
  layout: LatexFrontMatterLayout | null,
  authblk: boolean,
): boolean {
  if (authblk) return false;
  if (!layout) return true;
  if (!layout.verified) return false;
  const marked = lines.filter(
    ({ command }) => MARKED_FRONT_MATTER.has(command.name) && command.option !== null,
  );
  if (layout.letterMarks) {
    // Every author's label names an affiliation, and there are letters enough for them.
    const labels = new Set(
      marked.flatMap(({ command }) =>
        AFFILIATIONS.has(command.name) ? frontMatterLabels(command.option) : [],
      ),
    );
    return (
      labels.size <= 26 &&
      marked.every(
        ({ command }) =>
          AFFILIATIONS.has(command.name) ||
          frontMatterLabels(command.option).every((label) => labels.has(label)),
      )
    );
  }
  if (marked.length) return false;
  if (layout.groupedAffiliations) {
    // Authors that share an affiliation print under one copy of it: drawn only when none do.
    const affiliations = lines
      .filter(({ command }) => AFFILIATIONS.has(command.name))
      .map(({ command }) => command.value.replace(/\s+/gu, " ").trim());
    return new Set(affiliations).size === affiliations.length;
  }
  return true;
}

function frontMatterLabels(option: string | null): string[] {
  return (option ?? "")
    .split(",")
    .map((label) => label.trim())
    .filter(Boolean);
}

/**
 * Each affiliation label as printed: letters in the order affiliations are declared where the
 * class says so (elsarticle), otherwise as written.
 */
export function frontMatterMarks(
  lines: readonly LatexDeclaredFrontMatter[],
  layout: LatexFrontMatterLayout | null,
): ReadonlyMap<string, string> {
  if (!layout?.letterMarks) return new Map();
  const labels = lines.flatMap(({ command }) =>
    AFFILIATIONS.has(command.name) ? frontMatterLabels(command.option) : [],
  );
  return new Map(
    [...new Set(labels)].map((label, index) => [label, String.fromCodePoint(97 + index)]),
  );
}

/** The mark a declaration prints, or "" for none. */
export function frontMatterMark(
  { name, option }: LatexDeclaredFrontMatter["command"],
  marks: ReadonlyMap<string, string>,
): string {
  if (!MARKED_FRONT_MATTER.has(name) || option === null) return "";
  return frontMatterLabels(option)
    .map((label) => marks.get(label) ?? label)
    .join(",");
}

/** Whether the masked preamble loads authblk, which Visual has not read. */
export function usesAuthblk(maskedPreamble: string): boolean {
  return /\\usepackage\s*(?:\[[^\]]*\])?\s*\{[^}]*\bauthblk\b/u.test(maskedPreamble);
}
