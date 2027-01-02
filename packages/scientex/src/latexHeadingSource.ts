import { latexSourceArgument } from "./latexSourceSyntax";

export const LATEX_HEADING_COMMANDS: readonly string[] = [
  "chapter",
  "section",
  "subsection",
  "subsubsection",
  "paragraph",
  "subparagraph",
];
const HEADING = new RegExp(`^\\\\(${LATEX_HEADING_COMMANDS.join("|")})(?![A-Za-z@])(\\*?)`, "u");

/** How deep a heading command stands: 0 for `\chapter`, 1 for `\section`, and so on. */
export function latexHeadingLevel(command: string): number {
  return LATEX_HEADING_COMMANDS.indexOf(command);
}

interface Range {
  readonly from: number;
  readonly to: number;
}

/** Ranges of one authored heading. All offsets refer to the given source. */
export interface LatexHeadingSource {
  readonly command: string;
  /** The command name, without its backslash. */
  readonly name: Range;
  readonly starred: boolean;
  /** The optional short title, including its brackets. */
  readonly shortTitle: Range | null;
  /** The title argument's contents, between its braces. */
  readonly title: Range;
  /** The whole `\label{…}` command after the title, and its argument. */
  readonly label: (Range & { readonly argument: Range; readonly value: string }) | null;
  /** Where the heading's source ends (after its label, if any). */
  readonly end: number;
}

/** Spaces, tabs and at most one line break: TeX still reads the next argument. */
function argumentGap(source: string, at: number): number {
  const gap = /^[\t ]*(?:\r?\n[\t ]*)?/u.exec(source.slice(at))![0];
  return at + gap.length;
}

/** A heading the display can treat as one block, without losing following prose. */
export function standaloneHeading(source: string) {
  const heading = latexHeadingSource(source);
  return heading && !source.slice(heading.end).trim() ? heading : null;
}

/**
 * Reads `\section*[Short]{Title}\label{key}` with the whitespace TeX allows
 * between those parts. Short titles stay authored bytes; only the long title
 * is projected. Comments between parts, and blank lines, are not headings.
 */
export function latexHeadingSource(source: string, from = 0): LatexHeadingSource | null {
  const match = HEADING.exec(source.slice(from));
  if (!match) return null;
  const name = { from: from + 1, to: from + 1 + match[1]!.length };
  let at = argumentGap(source, from + match[0].length);
  let shortTitle: Range | null = null;
  if (source[at] === "[") {
    const argument = latexSourceArgument(source, at, "[", "]");
    if (!argument || /%|\r?\n[\t ]*\r?\n/u.test(argument.value)) return null;
    shortTitle = { from: argument.open, to: argument.end };
    at = argumentGap(source, argument.end);
  }
  if (source[at] !== "{") return null;
  const title = latexSourceArgument(source, at);
  if (!title) return null;
  let end = title.end;
  let label: LatexHeadingSource["label"] = null;
  const labelMatch = /^[\t ]*(?:\r?\n[\t ]*)?\\label\{([^{}\\%\s]+)\}/u.exec(source.slice(end));
  if (labelMatch) {
    const labelFrom = end + labelMatch[0].indexOf("\\label");
    const argumentFrom = labelFrom + "\\label{".length;
    label = {
      from: labelFrom,
      to: end + labelMatch[0].length,
      argument: { from: argumentFrom, to: argumentFrom + labelMatch[1]!.length },
      value: labelMatch[1]!,
    };
    end = label.to;
  }
  return {
    command: match[1]!,
    name,
    starred: match[2] === "*",
    shortTitle,
    title: { from: title.from, to: title.to },
    label,
    end,
  };
}

export interface LatexHeadingChange {
  readonly command: string;
  readonly starred: boolean;
  readonly label: string | null;
}

/**
 * Patches a heading's command, star and label in place. The title, short
 * title and every separator keep their bytes. Returns null for an unsafe label.
 */
export function patchLatexHeadingSource(
  source: string,
  heading: LatexHeadingSource,
  change: LatexHeadingChange,
): string | null {
  if (change.label !== null && !/^[^{}\\%\s#$&~^]+$/u.test(change.label)) return null;
  // Standard classes read `\section*[Short]{Long}` as `\section*` with the
  // title "[": a heading with a short title keeps its number.
  if (change.starred && !heading.starred && heading.shortTitle) return null;
  const patches: { from: number; to: number; value: string }[] = [];
  if (change.label !== (heading.label?.value ?? null)) {
    if (heading.label && change.label !== null)
      patches.push({ ...heading.label.argument, value: change.label });
    else if (heading.label)
      // Remove only the label; the line break or spaces before it stay.
      patches.push({ from: heading.label.from, to: heading.label.to, value: "" });
    else
      patches.push({
        from: heading.title.to + 1,
        to: heading.title.to + 1,
        value: `\\label{${change.label}}`,
      });
  }
  if (change.starred !== heading.starred)
    patches.push(
      change.starred
        ? { from: heading.name.to, to: heading.name.to, value: "*" }
        : { from: heading.name.to, to: heading.name.to + 1, value: "" },
    );
  if (change.command !== heading.command) patches.push({ ...heading.name, value: change.command });
  let result = source;
  for (const patch of patches.sort((left, right) => right.from - left.from))
    result = result.slice(0, patch.from) + patch.value + result.slice(patch.to);
  return result;
}
