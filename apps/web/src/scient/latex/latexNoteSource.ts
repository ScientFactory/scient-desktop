import { latexFillsOpenSlot } from "./latexCommandSignatures";
import { latexSourceArgument } from "./latexSourceSyntax";

/** Notes Visual keeps in editable prose. Only `\footnote` text is edited in place. */
const LATEX_NOTE_COMMANDS = ["footnote", "footnotemark", "footnotetext", "marginpar"] as const;
export type LatexNoteCommand = (typeof LATEX_NOTE_COMMANDS)[number];

export interface LatexNoteSource {
  readonly name: LatexNoteCommand;
  /** The optional argument's contents (a footnote number or margin text), if any. */
  readonly option: string | null;
  /** The note text's range inside its braces; null for `\footnotemark`. */
  readonly text: { readonly from: number; readonly to: number } | null;
  readonly end: number;
}

/**
 * Reads `\footnote[2]{…}`, `\footnotemark[2]`, `\footnotemark{}`,
 * `\footnotetext[2]{…}` and `\marginpar[left]{right}` at `at`. Offsets refer to
 * `source`. Arguments may follow spaces and tabs, never a line break.
 */
export function latexNoteSource(source: string, at: number): LatexNoteSource | null {
  const match = /^\\(footnotemark|footnotetext|footnote|marginpar)(?![A-Za-z@*])/u.exec(
    source.slice(at),
  );
  if (!match) return null;
  const name = match[1] as LatexNoteCommand;
  let end = at + match[0].length;
  const gap = (from: number) => from + /^[\t ]*/u.exec(source.slice(from))![0].length;
  let option: string | null = null;
  if (source[gap(end)] === "[") {
    const argument = latexSourceArgument(source, gap(end), "[", "]");
    if (!argument || /[%\r\n]/u.test(argument.value)) return null;
    option = argument.value;
    end = argument.end;
  }
  if (name === "footnotemark") {
    // TeX still finds a number on the next line or past a comment; Visual does not read it.
    if (option === null && latexFillsOpenSlot(source.slice(end), [{ token: "[", adjacent: false }]))
      return null;
    // An empty group after the command only ends its name.
    const empty = /^[\t ]*\{\}/u.exec(source.slice(end));
    return { name, option, text: null, end: end + (empty?.[0].length ?? 0) };
  }
  if (name === "footnote" && option === null) return null;
  if (source[gap(end)] !== "{") return null;
  const argument = latexSourceArgument(source, gap(end));
  if (!argument) return null;
  return { name, option, text: { from: argument.from, to: argument.to }, end: argument.end };
}
