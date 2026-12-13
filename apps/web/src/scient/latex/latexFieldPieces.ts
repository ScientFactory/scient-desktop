import { latexSourceArgument } from "./latexSourceSyntax";

/** One part of a declared field: text the author edits, or a locked piece shown as written. */
export interface LatexFieldPiece {
  readonly text: string;
  readonly editable: boolean;
}

/** A piece and the range of the argument it stands for. */
export interface LatexFieldPieceRange extends LatexFieldPiece {
  readonly from: number;
  readonly to: number;
}

/** How a field's argument reads: the document's own names and the class it is declared in. */
export interface LatexFieldReading {
  readonly own: ReadonlySet<string>;
  /** The plain text a run of source shows, or null when it is not plain text. */
  readonly plain: (source: string) => string | null;
  readonly documentClass: string;
  /** The declaration's command name, such as `author` or `keywords`. */
  readonly field: string;
}

// Commands that print their one argument as written (acmart's address parts, IEEE blocks,
// Springer Nature's name parts).
const WRAPPERS = new Set(
  "institution department streetaddress city state postcode country position IEEEauthorblockN IEEEauthorblockA fnm sur".split(
    " ",
  ),
);

// Address parts elsarticle declares as `key={…}`.
const KEYED_FIELD =
  /^\s*(?:institution|department|streetaddress|city|state|postcode|country|position|organization|addressline)\s*=/u;

const LOGOS: Record<string, string> = {
  LaTeXe: "LaTeX2ε",
  LaTeX: "LaTeX",
  TeX: "TeX",
  BibTeX: "BibTeX",
  XeLaTeX: "XeLaTeX",
  LuaLaTeX: "LuaLaTeX",
};

const SUPERSCRIPTS: Record<string, string> = {
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
  ",": "˒",
  "+": "⁺",
  "-": "⁻",
  a: "ᵃ",
  b: "ᵇ",
  c: "ᶜ",
  d: "ᵈ",
  e: "ᵉ",
  f: "ᶠ",
};

const superscript = (text: string) =>
  [...text.replace(/\s+/gu, "")].map((character) => SUPERSCRIPTS[character] ?? character).join("");

/** What a class command prints whatever the document says: null for anything else. */
function fixedPrint(name: string, argument: string | null, reading: LatexFieldReading) {
  if (reading.own.has(name)) return null;
  const keywords = reading.field === "keywords";
  if (argument === null && LOGOS[name]) return LOGOS[name];
  if (argument === null && (name === "and" || name === "AND"))
    return keywords ? (reading.documentClass === "llncs" ? " · " : null) : "\n";
  if (argument === null && name === "sep" && keywords) return ", ";
  if (argument !== null && name === "textsuperscript") return superscript(argument);
  if (argument !== null && name === "inst" && ["llncs", "svjour3"].includes(reading.documentClass))
    return superscript(argument);
  return null;
}

/** A run of text (`locked` undefined) or a locked piece of the argument. */
interface Atom {
  readonly from: number;
  readonly to: number;
  readonly locked?: string;
}

function atoms(
  value: string,
  start: number,
  end: number,
  reading: LatexFieldReading,
  keyed: boolean,
): Atom[] {
  const result: Atom[] = [];
  const locked = (from: number, to: number, text = value.slice(from, to)) =>
    result.push({ from, to, locked: text });
  // An argument that prints as written: its text is a field, an empty one too.
  const inner = (from: number, to: number) => {
    const before = result.length;
    result.push(...atoms(value, from, to, reading, false));
    if (
      !result.slice(before).some((atom) => atom.locked === undefined) &&
      !value.slice(from, to).trim()
    )
      result.splice(before, result.length - before, { from, to });
  };
  let afterWord = false;
  for (let at = start; at < end;) {
    const character = value[at]!;
    const joined = afterWord;
    afterWord = false;
    if (character === "%") {
      // A comment prints nothing, and TeX skips the line break and indentation after it.
      const to = /^%[^\n]*\n?[\t ]*/u.exec(value.slice(at, end))![0].length + at;
      locked(at, to, "");
      at = to;
    } else if (character === "$") {
      const close = value.slice(at + 1, end).search(/(?<!\\)\$/u);
      const to = close < 0 ? end : at + close + 2;
      locked(at, to);
      at = to;
    } else if (character === "\\" && /[A-Za-z@]/u.test(value[at + 1] ?? "")) {
      const name = /^\\([A-Za-z@]+)\*?/u.exec(value.slice(at))!;
      let to = at + name[0].length;
      const groups: { from: number; to: number; end: number }[] = [];
      let options = 0;
      while (to < end && (value[to] === "{" || value[to] === "[")) {
        const argument =
          value[to] === "{"
            ? latexSourceArgument(value, to)
            : latexSourceArgument(value, to, "[", "]");
        if (!argument || argument.end > end) break;
        if (value[to] === "{") groups.push(argument);
        else options++;
        to = argument.end;
      }
      const command = name[1]!;
      const own = reading.own.has(command);
      if (!own && WRAPPERS.has(command) && groups.length === 1 && !options) {
        const group = groups[0]!;
        locked(at, group.from);
        inner(group.from, group.to);
        locked(group.to, group.end);
      } else {
        const argument =
          groups.length === 1 ? reading.plain(value.slice(groups[0]!.from, groups[0]!.to)) : null;
        const fixed =
          groups.length === 0 || (groups.length === 1 && argument !== null)
            ? fixedPrint(command, groups.length ? argument : null, reading)
            : null;
        if (fixed !== null) locked(at, to, fixed);
        else if (!own && reading.plain(value.slice(at, to)) !== null) result.push({ from: at, to });
        else locked(at, to);
        // TeX skips the spaces after a bare control word; text right after it would join it.
        if (!groups.length && !options) {
          const spaces = /^[\t ]*/u.exec(value.slice(to, end))![0].length;
          if (spaces) locked(to, to + spaces, " ");
          else afterWord = !/^[\\{}%$]/u.test(value.slice(to, end) || "\\");
          to += spaces;
        }
      }
      at = to;
    } else if (character === "\\") {
      // A control symbol (`\&`, `\\`, `\,`) is text where plain text reads it.
      result.push({ from: at, to: Math.min(at + 2, end) });
      at += 2;
    } else if (character === "{") {
      const group = latexSourceArgument(value, at);
      if (!group || group.end > end) {
        locked(at, end);
        at = end;
      } else if (!keyed && reading.plain(value.slice(at, group.end)) !== null) {
        result.push({ from: at, to: group.end });
        at = group.end;
      } else {
        locked(at, group.from);
        inner(group.from, group.to);
        locked(group.to, group.end);
        at = group.end;
      }
    } else if (keyed && /^[A-Za-z]+\s*=\s*/u.test(value.slice(at, end))) {
      const to = at + /^[A-Za-z]+\s*=\s*/u.exec(value.slice(at, end))![0].length;
      locked(at, to);
      at = to;
    } else if (keyed && character === ",") {
      locked(at, at + 1);
      at++;
    } else if (joined) {
      // Text right after a bare control word starts with a non-letter; typing a letter there
      // would join the command's name, so that first character stays as written.
      locked(at, at + 1);
      at++;
    } else {
      const to = at + Math.max(1, value.slice(at, end).search(/[\\%${}]|$/u));
      result.push({ from: at, to: keyed ? at + 1 : to });
      at = keyed ? at + 1 : to;
    }
  }
  return result;
}

/**
 * A declaration's argument as pieces, with their ranges in `value`: each run of plain text is
 * its own field, and every command, class mark, separator and comment between the runs is a
 * locked piece showing its source, or what a class command always prints (`\inst{1}` as ¹,
 * `\sep` as a comma). A plain argument is one field, its edge spaces included.
 */
function latexFieldPieceRanges(value: string, reading: LatexFieldReading): LatexFieldPieceRange[] {
  const keyed = ["affiliation", "address"].includes(reading.field) && KEYED_FIELD.test(value);
  const whole = keyed ? null : reading.plain(value);
  if (whole !== null) return [{ text: whole, editable: true, from: 0, to: value.length }];
  const pieces: LatexFieldPieceRange[] = [];
  const push = (piece: LatexFieldPieceRange) => {
    const last = pieces.at(-1);
    if (last && !last.editable && !piece.editable)
      pieces[pieces.length - 1] = { ...last, text: last.text + piece.text, to: piece.to };
    else pieces.push(piece);
  };
  const read = atoms(value, 0, value.length, reading, keyed);
  for (let index = 0; index < read.length;) {
    const atom = read[index]!;
    if (atom.locked !== undefined) {
      push({ text: atom.locked, editable: false, from: atom.from, to: atom.to });
      index++;
      continue;
    }
    let to = atom.to;
    for (index++; read[index] && read[index]!.locked === undefined; index++) to = read[index]!.to;
    const source = value.slice(atom.from, to);
    // Spaces at a run's edges print as one space between pieces: they stay as written.
    const lead = /^\s*/u.exec(source)![0].length;
    const trail = source.length > lead ? /\s*$/u.exec(source)![0].length : 0;
    const core = source.slice(lead, source.length - trail);
    const text = core || !source ? reading.plain(core) : null;
    if (lead) push({ text: " ", editable: false, from: atom.from, to: atom.from + lead });
    if (text !== null) push({ text, editable: true, from: atom.from + lead, to: to - trail });
    else if (core) push({ text: core, editable: false, from: atom.from + lead, to: to - trail });
    if (trail) push({ text: " ", editable: false, from: to - trail, to });
  }
  return pieces.map((piece) =>
    piece.editable
      ? piece
      : {
          ...piece,
          // Spaces around a line break or a printed separator are TeX's, not text.
          text: piece.text
            .replace(/ *\n */gu, "\n")
            .replace(/ +, /gu, ", ")
            .replace(/ {2,}/gu, " "),
        },
  );
}

/** The pieces a field draws. */
export function latexFieldPieces(value: string, reading: LatexFieldReading): LatexFieldPiece[] {
  return latexFieldPieceRanges(value, reading).map(({ text, editable }) => ({ text, editable }));
}

/** The text a field's pieces show together. */
export function latexFieldPiecesText(pieces: readonly LatexFieldPiece[]): string {
  return pieces.map((piece) => piece.text).join("");
}

/**
 * The one text field an edit changed, as the range of `value` it stands for and its new text.
 * Null unless `before` is what `value` shows now and exactly one text field changed.
 */
export function latexFieldPiecesEdit(
  value: string,
  reading: LatexFieldReading,
  before: readonly LatexFieldPiece[],
  after: readonly LatexFieldPiece[],
): { readonly from: number; readonly to: number; readonly text: string } | null {
  const read = latexFieldPieceRanges(value, reading);
  const same = (left: LatexFieldPiece, right: LatexFieldPiece | undefined) =>
    left.text === right?.text && left.editable === right.editable;
  const changed = after.flatMap((piece, index) => (same(piece, before[index]) ? [] : [index]));
  const at = changed[0]!;
  return after.length === before.length &&
    read.length === before.length &&
    read.every((piece, index) => same(piece, before[index])) &&
    changed.length === 1 &&
    read[at]!.editable &&
    after[at]!.editable
    ? { from: read[at]!.from, to: read[at]!.to, text: after[at]!.text }
    : null;
}
