import { latexSourceArgument } from "./latexSourceSyntax";

/** One part of a declared field: text the author edits, or a locked piece shown as written. */
export interface LatexFieldPiece {
  readonly text: string;
  readonly editable: boolean;
}

/** A piece and the range of the argument it stands for. */
interface LatexFieldPieceRange extends LatexFieldPiece {
  readonly from: number;
  readonly to: number;
  /** Spaces at its end print nothing: a line break or separator after removes them. */
  readonly unskipped: boolean;
}

/** How a field's argument reads: the document's own names and the class it is declared in. */
export interface LatexFieldReading {
  readonly own: ReadonlySet<string>;
  /** The plain text a run of source shows, or null when it is not plain text. */
  readonly plain: (source: string) => string | null;
  /** Typed text as source. */
  readonly escape: (text: string) => string;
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

const RAISED: Record<string, string> = {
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
};

/**
 * What a class command always prints, drawn only where it is drawn exactly: a logo, `\and`
 * between authors, `\sep` between keywords and Springer's numeric `\inst{1}`. Null shows the
 * command as written.
 */
function fixedPrint(name: string, groups: readonly string[], reading: LatexFieldReading) {
  if (reading.own.has(name)) return null;
  if (name === "inst") {
    const marks = [...(groups[0] ?? "").replace(/\s+/gu, "")];
    return groups.length === 1 &&
      ["llncs", "svjour3"].includes(reading.documentClass) &&
      marks.length &&
      marks.every((mark) => RAISED[mark])
      ? marks.map((mark) => RAISED[mark]).join("")
      : null;
  }
  // An empty group after a command's name only ends the name.
  if (groups.some((group) => group !== "")) return null;
  if (LOGOS[name]) return LOGOS[name];
  if (name === "and") return reading.field === "keywords" ? null : "\n";
  if (name === "sep") return reading.field === "keywords" ? ", " : null;
  return null;
}

/**
 * A locked piece of the argument: its range, what it shows, and whether it removes the spaces
 * before it, as a line break, `\and` and `\sep` do.
 */
interface Lock {
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly unskips: boolean;
  /** No field stands right before it: elsarticle's keys, braces and commas sit side by side. */
  readonly joins: boolean;
}

/** The locked pieces of `value` from `start` to `end`; the text between them is the fields'. */
function locks(
  value: string,
  start: number,
  end: number,
  reading: LatexFieldReading,
  keyed: boolean,
): Lock[] {
  const result: Lock[] = [];
  const lock = (
    from: number,
    to: number,
    text = value.slice(from, to),
    unskips = false,
    joins = keyed,
  ) => result.push({ from, to, text, unskips, joins });
  // A group whose text prints as written: its braces are locked and its text is a field.
  const group = (open: number, from: number, to: number, close: number) => {
    lock(open, from);
    result.push(...locks(value, from, to, reading, false));
    lock(to, close, value.slice(to, close), false, false);
  };
  // Text a field can hold prints plain on one line; a break is a locked piece of its own.
  const text = (from: number, to: number) => {
    const shown = reading.plain(value.slice(from, to));
    return shown !== null && !shown.includes("\n");
  };
  // TeX skips the spaces after a bare command's name, and a letter typed right after it would
  // join the name: the spaces, or else the one character that ends the name, belong to it.
  const ending = (to: number) => {
    const rest = value.slice(to, end);
    const spaces = /^[\t\r\n ]*/u.exec(rest)![0].length;
    return spaces ? spaces : rest && !/^[\\{}%$]/u.test(rest) ? 1 : 0;
  };
  for (let at = start; at < end;) {
    const character = value[at]!;
    if (character === "%") {
      // A comment prints nothing, and TeX skips the line break and indentation after it.
      const to = /^%[^\n]*\n?[\t ]*/u.exec(value.slice(at, end))![0].length + at;
      lock(at, to, "");
      at = to;
    } else if (character === "$") {
      const close = value.slice(at + 1, end).search(/(?<!\\)\$/u);
      const to = close < 0 ? end : at + close + 2;
      lock(at, to);
      at = to;
    } else if (value.startsWith("\\\\", at)) {
      // A line break, with its star and spacing, is one piece; only a plain one is drawn.
      const to = at + /^\\\\\*?(?:\[[^\]]*\])?/u.exec(value.slice(at, end))![0].length;
      // The spaces that start the next line print nothing.
      const spaces = /^[\t\r\n ]*/u.exec(value.slice(to, end))![0].length;
      if (to === at + 2) lock(at, to + spaces, "\n", true);
      else lock(at, to + spaces, value.slice(at, to) + (spaces ? " " : ""));
      at = to + spaces;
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
      const bare = !groups.length && !options;
      const fixed = options
        ? null
        : fixedPrint(
            command,
            groups.map((item) => value.slice(item.from, item.to)),
            reading,
          );
      if (!own && WRAPPERS.has(command) && groups.length === 1 && !options) {
        const only = groups[0]!;
        group(at, only.from, only.to, only.end);
        at = to;
      } else if (fixed !== null || own || !text(at, to)) {
        const after = bare ? ending(to) : 0;
        const shown = after && /\s/u.test(value[to]!) ? " " : value.slice(to, to + after);
        lock(
          at,
          to + after,
          fixed === null ? value.slice(at, to) + shown : fixed + (/\s/u.test(shown) ? "" : shown),
          fixed === "\n" || fixed === ", ",
        );
        at = to + after;
      } else at = to;
    } else if (character === "\\") {
      // A control symbol (`\&`, `\,`) is text where plain text reads it.
      at += 2;
    } else if (character === "{") {
      const braced = latexSourceArgument(value, at);
      if (!braced || braced.end > end) {
        lock(at, end);
        at = end;
      } else if (!keyed && text(at, braced.end)) at = braced.end;
      else {
        group(at, braced.from, braced.to, braced.end);
        at = braced.end;
      }
    } else if (keyed && /^[A-Za-z]+\s*=\s*/u.test(value.slice(at, end))) {
      const to = at + /^[A-Za-z]+\s*=\s*/u.exec(value.slice(at, end))![0].length;
      lock(at, to);
      at = to;
    } else if (keyed && /[\s,]/u.test(character)) {
      // Between elsarticle's keys only a value is text.
      const to = at + /^[\s,]+/u.exec(value.slice(at, end))![0].length;
      lock(at, to);
      at = to;
    } else at += keyed ? 1 : Math.max(1, value.slice(at, end).search(/[\\%${}]|$/u));
  }
  return result;
}

/** Where a run's text ends: the spaces before a line break or a separator print nothing. */
function runEnd(value: string, piece: Pick<LatexFieldPieceRange, "from" | "to" | "unskipped">) {
  const source = value.slice(piece.from, piece.to);
  let trail = piece.unskipped ? /[\t\r\n ]*$/u.exec(source)![0].length : 0;
  // A control space (`\ `) is text.
  if (trail && /\\*$/u.exec(source.slice(0, source.length - trail))![0].length % 2) trail -= 1;
  return piece.to - trail;
}

/** What a run of text shows: plain text, without the spaces the pieces beside it remove. */
function runText(
  value: string,
  piece: Pick<LatexFieldPieceRange, "from" | "to" | "unskipped">,
  plain: (source: string) => string | null,
) {
  return plain(value.slice(piece.from, runEnd(value, piece)));
}

/**
 * A declaration's argument as pieces, with their ranges in `value`: every locked piece (a
 * command, a class mark, a separator, a comment) between two text fields, and a text field
 * before, between and after them, even an empty one, so text that is cleared can be typed
 * again where it stood. A field's range is its whole run of source, its spaces included.
 */
function latexFieldPieceRanges(value: string, reading: LatexFieldReading): LatexFieldPieceRange[] {
  const keyed = ["affiliation", "address"].includes(reading.field) && KEYED_FIELD.test(value);
  const pieces: LatexFieldPieceRange[] = [];
  let from = 0;
  // Locks with no field between them (elsarticle's keys and braces) are one piece.
  const field = (to: number, unskipped: boolean, joins: boolean) => {
    if (joins && from === to) return false;
    const range = { from, to, unskipped };
    const text = runText(value, range, reading.plain);
    pieces.push(
      text === null
        ? { ...range, text: value.slice(from, to), editable: false }
        : { ...range, text, editable: true },
    );
    return true;
  };
  for (const lock of locks(value, 0, value.length, reading, keyed)) {
    const last = pieces.at(-1);
    if (!field(lock.from, lock.unskips, lock.joins) && last)
      pieces[pieces.length - 1] = { ...last, text: last.text + lock.text, to: lock.to };
    else
      pieces.push({
        from: lock.from,
        to: lock.to,
        text: lock.text,
        editable: false,
        unskipped: false,
      });
    from = lock.to;
  }
  field(value.length, false, keyed);
  return pieces;
}

/** The pieces a field draws. */
export function latexFieldPieces(value: string, reading: LatexFieldReading): LatexFieldPiece[] {
  return latexFieldPieceRanges(value, reading).map(({ text, editable }) => ({ text, editable }));
}

/** The range of `value` the text field at `index` stands for, without spaces it removes. */
export function latexFieldPieceSource(value: string, reading: LatexFieldReading, index: number) {
  const piece = latexFieldPieceRanges(value, reading)[index];
  return piece?.editable ? { from: piece.from, to: runEnd(value, piece) } : null;
}

/** The text a field's pieces show together. */
export function latexFieldPiecesText(pieces: readonly LatexFieldPiece[]): string {
  return pieces.map((piece) => piece.text).join("");
}

/**
 * A field's pieces as TeX prints them: a run of spaces is one space, a dash pair one dash, and
 * no space stands before a separator or at either side of a line break.
 */
export function latexFieldPrintedText(pieces: readonly LatexFieldPiece[]): string {
  return latexFieldPiecesText(pieces)
    .replace(/---/gu, String.fromCodePoint(0x2014))
    .replace(/--/gu, "\u2013")
    .replace(/[\t\r ]+/gu, " ")
    .replace(/ ?\n ?/gu, "\n")
    .replace(/ ,/gu, ",");
}

/** One unit of a run of source and the text it shows. */
interface Unit {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

/**
 * A text field's run as units, each with the text it shows: a run of spaces is one space (or
 * nothing after a command), a brace shows nothing, a command or an accent shows its letter.
 * Null unless the units together show exactly what the run shows.
 */
function runUnits(value: string, piece: LatexFieldPieceRange, reading: LatexFieldReading) {
  const units: Unit[] = [];
  const ends = runEnd(value, piece);
  let skip = false;
  for (let at = piece.from; at < piece.to;) {
    const rest = value.slice(at, piece.to);
    const spaces = /^[\t\r\n ]+/u.exec(rest)?.[0].length ?? 0;
    if (spaces) {
      // Spaces a piece beside the run removes show nothing.
      const removed = at >= ends;
      units.push({ from: at, to: at + spaces, text: skip || removed ? "" : " " });
      skip = false;
      at += spaces;
      continue;
    }
    let length = /^(?:---|--|``|''|[?!]`)/u.exec(rest)?.[0].length ?? 1;
    const word = /^\\[A-Za-z@]+/u.exec(rest)?.[0];
    if (word) length = word.length;
    else if (rest[0] === "\\") length = /^\\['"^`~=.][A-Za-z]/u.test(rest) ? 3 : 2;
    // A command's or an accent's braced argument is part of what it prints.
    if (rest[0] === "\\" && rest[length] === "{") {
      const braced = latexSourceArgument(value, at + length);
      if (braced && braced.end <= piece.to) length = braced.end - at;
    }
    skip = Boolean(word) && length === word!.length;
    const text = rest[0] === "{" || rest[0] === "}" ? "" : reading.plain(rest.slice(0, length));
    if (text === null) return null;
    units.push({ from: at, to: at + length, text });
    at += length;
  }
  const shown = runText(value, piece, reading.plain);
  return shown !== null && units.map((unit) => unit.text).join("") === shown ? units : null;
}

/**
 * The source patch of one text field's edit: only what the field's text changed is written,
 * where it stands. Text typed after a shown space goes after the whole run of spaces it shows,
 * and nothing around the edit is trimmed or respelled. Null when it cannot be written exactly.
 */
function runPatch(
  value: string,
  piece: LatexFieldPieceRange,
  next: string,
  reading: LatexFieldReading,
): { readonly from: number; readonly to: number; readonly text: string } | null {
  const units = runUnits(value, piece, reading);
  // A line break is a piece of its own, never text typed in a field.
  if (!units || /[\r\n]/u.test(next)) return null;
  const shown = piece.text;
  let prefix = 0;
  while (prefix < shown.length && shown[prefix] === next[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < shown.length - prefix &&
    suffix < next.length - prefix &&
    shown[shown.length - 1 - suffix] === next[next.length - 1 - suffix]
  )
    suffix++;
  // Units wholly before the change, and the ones that show nothing at its start.
  // Spaces a line break or separator removes stay before the text typed at the run's end.
  const removed = (unit: Unit) => !unit.text && unit.from >= runEnd(value, piece);
  let kept = 0;
  let before = 0;
  while (
    kept < units.length &&
    before + units[kept]!.text.length <= prefix &&
    !removed(units[kept]!)
  )
    before += units[kept++]!.text.length;
  let after = 0;
  let tail = units.length;
  while (tail > kept && after + units[tail - 1]!.text.length <= suffix)
    after += units[--tail]!.text.length;
  const from = kept ? units[kept - 1]!.to : piece.from;
  const to = tail < units.length ? units[tail]!.from : piece.to;
  let text = reading.escape(next.slice(before, next.length - after));
  // Text typed right after a command's name would join it or end it: an empty group ends it.
  if (/^[^\s\\{}%$]/u.test(text) && /(?<!\\)(?:\\\\)*\\[A-Za-z@]+$/u.test(value.slice(0, from)))
    text = `{}${text}`;
  return { from, to, text };
}

/**
 * The one text field an edit changed, as a patch of `value`. Null unless `before` is what
 * `value` shows now and exactly one text field changed, and that change can be written exactly.
 */
export function latexFieldPiecesEdit(
  value: string,
  reading: LatexFieldReading,
  before: readonly LatexFieldPiece[],
  after: readonly LatexFieldPiece[],
): { readonly from: number; readonly to: number; readonly text: string } | null {
  const read = latexFieldPieceRanges(value, reading);
  // A field keeps what was typed; the source prints it as TeX does.
  const same = (left: LatexFieldPiece, right: LatexFieldPiece | undefined) =>
    left.editable === right?.editable && (left.editable || left.text === right.text);
  const changed = after.flatMap((piece, index) =>
    piece.text === before[index]?.text && piece.editable === before[index]?.editable ? [] : [index],
  );
  const at = changed[0]!;
  return after.length === before.length &&
    read.length === before.length &&
    read.every((piece, index) => same(piece, before[index])) &&
    latexFieldPrintedText(read) === latexFieldPrintedText(before) &&
    changed.length === 1 &&
    read[at]!.editable &&
    after[at]!.editable
    ? runPatch(value, read[at]!, after[at]!.text, reading)
    : null;
}
