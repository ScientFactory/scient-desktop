import { latexKeptRunsHold, type LatexKeptRuns } from "./latexEditRanges";
import { latexSourceArgument } from "./latexSourceSyntax";

/** One part of a declared field: text the author edits, or a locked piece shown as written. */
export interface LatexFieldPiece {
  readonly text: string;
  readonly editable: boolean;
  /** The input that made `text`: the field showed `base`, and `same` are the runs it kept. */
  readonly edit?: LatexFieldPieceEdit | undefined;
}

/** What one text field's input kept of the text it showed. */
export interface LatexFieldPieceEdit {
  readonly base: string;
  readonly same: LatexKeptRuns;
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

/** Whether an affiliation is written as elsarticle's keys, where only values are text. */
const keyedField = (value: string, reading: LatexFieldReading) =>
  ["affiliation", "address"].includes(reading.field) && KEYED_FIELD.test(value);

// The declarations whose text takes a typed line break: a title, a byline and an address.
const BREAKING = new Set(["title", "author", "affiliation", "address", "institute", "affil"]);

/** Whether a line break typed in the field named `name` is written as `\\`. */
export const latexFieldTakesBreaks = (name: string) => BREAKING.has(name);

export const LATEX_LOGOS: Readonly<Record<string, string>> = {
  LaTeXe: "LaTeX2ε",
  LaTeX: "LaTeX",
  TeX: "TeX",
  BibTeX: "BibTeX",
  XeLaTeX: "XeLaTeX",
  LuaLaTeX: "LuaLaTeX",
};

export const LATEX_RAISED_DIGITS: Readonly<Record<string, string>> = {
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
    const marks = Array.from((groups[0] ?? "").replace(/\s+/gu, ""));
    return groups.length === 1 &&
      ["llncs", "svjour3"].includes(reading.documentClass) &&
      marks.length &&
      marks.every((mark) => LATEX_RAISED_DIGITS[mark])
      ? marks.map((mark) => LATEX_RAISED_DIGITS[mark]).join("")
      : null;
  }
  // An empty group after a command's name only ends the name.
  if (groups.some((group) => group !== "")) return null;
  if (LATEX_LOGOS[name]) return LATEX_LOGOS[name];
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
  // TeX skips the spaces after a bare command's name: they end the name, and are the command's.
  const ending = (to: number) => {
    const gap = /^[\t\r\n ]*/u.exec(value.slice(to, end))![0];
    // A cleared run between two separators still owns the space before the second one.
    if (gap.length < 2 || !gap.endsWith(" ")) return gap.length;
    const next = value.slice(to + gap.length, end);
    const name = /^\\(and|sep)(?![A-Za-z@])/u.exec(next)?.[1];
    const fixed = name && fixedPrint(name, [], reading);
    return /^\\\\(?![[*])/u.test(next) || fixed === "\n" || fixed === ", "
      ? gap.length - 1
      : gap.length;
  };
  for (let at = start; at < end;) {
    const character = value[at]!;
    if (character === "%") {
      // A comment prints nothing, with its line break. The next line's indentation shows
      // nothing either: it is the next field's, or between keys, the comment's.
      const comment = keyed ? /^%[^\n]*\n?[\t ]*/u : /^%[^\n]*\n?/u;
      const to = comment.exec(value.slice(at, end))![0].length + at;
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
      const spaces = ending(to);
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
        // An empty group after the name only ends it, like the spaces: it is not shown.
        const written =
          groups.length === 1 && !options && groups[0]!.from === groups[0]!.to
            ? value.slice(at, groups[0]!.from - 1)
            : value.slice(at, to);
        lock(
          at,
          to + after,
          fixed === null ? written + shown : fixed + (/\s/u.test(shown) ? "" : shown),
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

/** After a comment, indentation is hidden but a further line end is still a space. */
function runStart(value: string, piece: Pick<LatexFieldPieceRange, "from" | "to">) {
  return value[piece.from - 1] === "\n"
    ? piece.from + /^[\t ]*/u.exec(value.slice(piece.from, piece.to))![0].length
    : piece.from;
}

/** What a run of text shows: plain text, without the spaces the pieces beside it remove. */
function runText(
  value: string,
  piece: Pick<LatexFieldPieceRange, "from" | "to" | "unskipped">,
  plain: (source: string) => string | null,
) {
  const start = runStart(value, piece);
  const end = runEnd(value, piece);
  return plain(value.slice(Math.min(start, end), end));
}

/**
 * A declaration's argument as pieces, with their ranges in `value`: every locked piece (a
 * command, a class mark, a separator, a comment) between two text fields, and a text field
 * before, between and after them, even an empty one, so text that is cleared can be typed
 * again where it stood. A field's range is its whole run of source, its spaces included.
 */
function latexFieldPieceRanges(value: string, reading: LatexFieldReading): LatexFieldPieceRange[] {
  const keyed = keyedField(value, reading);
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
  /** A run of spaces: a field may show it as any number of spaces. */
  readonly spaces: boolean;
  /** Spaces the piece after the run removes. */
  readonly removed: boolean;
  /** Spaces that end the command before them, and go with it. */
  readonly owned: boolean;
}

/**
 * A text field's run as units, each with the text it shows: a run of spaces is one space (or
 * nothing after a command or at a line's start), a brace shows nothing, a command or an accent
 * shows its letter. Null unless the units together show exactly what the run shows.
 */
function runUnits(value: string, piece: LatexFieldPieceRange, reading: LatexFieldReading) {
  const units: Unit[] = [];
  const ends = runEnd(value, piece);
  const start = runStart(value, piece);
  let skip = false;
  let owned = false;
  for (let at = piece.from; at < piece.to;) {
    const rest = value.slice(at, piece.to);
    const spaces = at < start ? start - at : (/^[\t\r\n ]+/u.exec(rest)?.[0].length ?? 0);
    if (spaces) {
      // Spaces a piece beside the run removes show nothing.
      const removed = at >= ends;
      units.push({
        from: at,
        to: at + spaces,
        text: at < start || skip || removed ? "" : " ",
        spaces: true,
        removed,
        owned,
      });
      skip = false;
      owned = false;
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
    skip = owned = Boolean(word) && length === word!.length;
    const text = rest[0] === "{" || rest[0] === "}" ? "" : reading.plain(rest.slice(0, length));
    if (text === null) return null;
    units.push({ from: at, to: at + length, text, spaces: false, removed: false, owned: false });
    at += length;
  }
  const shown = runText(value, piece, reading.plain);
  return shown !== null && units.map((unit) => unit.text).join("") === shown ? units : null;
}

/**
 * Where each unit's text starts in `live`, a text the field showed for the run, and where the
 * last one ends: a run of spaces may show as more or fewer spaces than TeX prints, never as
 * other text. `strict` keeps a printed space at least one space. Null when `live` is not the
 * run's text.
 */
function liveStarts(units: readonly Unit[], live: string, strict = false): number[] | null {
  const memo = new Map<number, number[] | null>();
  const from = (index: number, at: number): number[] | null => {
    if (index === units.length) return at === live.length ? [at] : null;
    const key = index * (live.length + 1) + at;
    if (memo.has(key)) return memo.get(key)!;
    const unit = units[index]!;
    let found: number[] | null = null;
    if (unit.spaces) {
      const room = /^[\t ]*/u.exec(live.slice(at))![0].length;
      const least = strict ? unit.text.length : 0;
      // The spaces it prints first, then any other count.
      for (const count of [unit.text.length, ...Array.from({ length: room + 1 }, (_, n) => n)]) {
        if (count < least || count > room) continue;
        const rest = from(index + 1, at + count);
        if (rest) {
          found = [at, ...rest];
          break;
        }
      }
    } else if (live.startsWith(unit.text, at)) {
      const rest = from(index + 1, at + unit.text.length);
      found = rest && [at, ...rest];
    }
    memo.set(key, found);
    return found;
  };
  return from(0, 0);
}

/**
 * Live spaces sit before the whitespace a break removes or after a comment's indentation.
 * Give them their own bytes and leave the original whitespace outside the edit.
 */
function liveUnits(
  value: string,
  units: readonly Unit[],
  base: string,
  prior?: LatexFieldPieceEdit,
) {
  const starts = liveStarts(units, base, true);
  if (!starts) return null;
  const mapped: Unit[] = [];
  const positions: number[] = [];
  for (const [index, unit] of units.entries()) {
    const start = starts[index]!;
    const end = starts[index + 1]!;
    const length = end - start;
    if (!unit.spaces || unit.owned || length === unit.text.length) {
      mapped.push(unit);
      positions.push(start);
      continue;
    }
    const extra = unit.to - unit.from - length;
    if (extra < 0) return null;
    // A printed space can represent many source bytes. If the previous input kept
    // exactly one such space, that is where the original line ending still stands.
    let expanded = -1;
    if (unit.text && extra) {
      if (prior && latexKeptRunsHold(prior.same, prior.base, base)) {
        for (const [, to, count] of prior.same) {
          const left = Math.max(to, start);
          const right = Math.min(to + count, end);
          if (left >= right) continue;
          if (expanded >= 0 || right !== left + 1) {
            expanded = -1;
            break;
          }
          expanded = left;
        }
      }
      if (expanded < 0) {
        // It can still be kept or replaced whole. Never guess a cut inside it.
        mapped.push(unit);
        positions.push(start);
        continue;
      }
    }
    let from = !unit.text && !unit.removed ? unit.from + extra : unit.from;
    if (from > unit.from) {
      mapped.push({ ...unit, to: from });
      positions.push(start);
    }
    for (let at = start; at < end; at++) {
      const to = from + 1 + (at === expanded ? extra : 0);
      if (at !== expanded && value[from] !== base[at]) return null;
      mapped.push({ ...unit, from, to, removed: false, text: base[at]! });
      positions.push(at);
      from = to;
    }
    if (from < unit.to) {
      mapped.push({ ...unit, from });
      positions.push(end);
    }
  }
  positions.push(base.length);
  return { units: mapped, starts: positions };
}

/** A run's change: live `[from, to)` of the old text became `[nextFrom, nextTo)` of the new. */
interface RunChange {
  from: number;
  to: number;
  nextFrom: number;
  nextTo: number;
  /** The units it rewrites, `[first, last)`; an insertion rewrites none and stands before `first`. */
  first: number;
  last: number;
}

/** The stretches between the runs `same` keeps of `base` in `next`: what the edit changed. */
function keptChanges(base: string, next: string, same: LatexKeptRuns) {
  if (!latexKeptRunsHold(same, base, next)) return null;
  const changes: Omit<RunChange, "first" | "last">[] = [];
  let old = 0;
  let now = 0;
  for (const [from, to, length] of [...same, [base.length, next.length, 0] as const]) {
    if (from > old || to > now) changes.push({ from: old, to: from, nextFrom: now, nextTo: to });
    old = from + length;
    now = to + length;
  }
  return changes;
}

// A control word's name at the end of some source, not a line break's second backslash, and
// the same with the spaces that end it.
const COMMAND_END = /(?<!\\)(?:\\\\)*\\[A-Za-z@]+$/u;
const COMMAND_SPACED = /(?<!\\)(?:\\\\)*\\[A-Za-z@]+[\t ]*(?:\r?\n[\t ]*)?$/u;

/**
 * Whether `after` standing right after `before` needs an empty group to end a command's name
 * there: a letter would join the name, and a space would be skipped as the name's end.
 */
const endsCommand = (before: string, after: string) =>
  (COMMAND_END.test(before) && /^[A-Za-z@\s]/u.test(after)) ||
  (COMMAND_SPACED.test(before) && /^\s/u.test(after));

/**
 * The source patch of one text field's edit: each change the edit made is written where it
 * stands, through the units of the run that `base`, the text the field showed, stood for.
 * Every unit the edit kept keeps its bytes. Null when it cannot be written exactly.
 */
function runPatch(
  value: string,
  piece: LatexFieldPieceRange,
  base: string,
  next: string,
  same: LatexKeptRuns,
  reading: LatexFieldReading,
  prior?: LatexFieldPieceEdit,
): { readonly from: number; readonly to: number; readonly text: string } | null {
  const read = runUnits(value, piece, reading);
  const live = read && liveUnits(value, read, base, prior);
  if (!live) return null;
  const { units, starts } = live;
  // A typed line break is written as `\\` where the declaration takes one, and as a space
  // elsewhere; `{}` keeps text that starts the next line from reading as the break's option.
  const breaks = latexFieldTakesBreaks(reading.field);
  const lines = (typed: string) =>
    typed
      .split("\n")
      .map((line, index) =>
        index && breaks && /^[[*]/u.test(line) ? `{}${reading.escape(line)}` : reading.escape(line),
      )
      .join(breaks ? "\\\\" : " ");
  const found = keptChanges(base, next, same);
  if (!found) return null;
  const opens: number[] = [];
  const groups: [number, number][] = [];
  for (const [index, unit] of units.entries()) {
    const brace = value.slice(unit.from, unit.to);
    if (brace === "{") opens.push(index);
    if (brace === "}") {
      const open = opens.pop();
      if (open === undefined) return null;
      groups.push([open, index]);
    }
  }
  if (opens.length) return null;
  const ends = (index: number) => starts[index + 1]!;
  const changes: RunChange[] = [];
  for (const change of found) {
    let first: number;
    let last: number;
    if (change.from === change.to) {
      // Typed between units: inside one rewrites it; at its edge, after what shows nothing
      // there, except spaces the next piece removes.
      const inside = units.findIndex(
        (_, index) => starts[index]! < change.from && change.from < ends(index),
      );
      if (inside >= 0) [first, last] = [inside, inside + 1];
      else {
        first = units.findIndex(
          (unit, index) =>
            ends(index) > change.from || (unit.removed && starts[index]! >= change.from),
        );
        if (first < 0) first = units.length;
        last = first;
      }
    } else {
      first = units.findIndex((_, index) => ends(index) > change.from);
      last = units.findLastIndex((_, index) => starts[index]! < change.to) + 1;
      // Spaces that end a command go with it.
      while (units[last]?.owned && last > first && !units[last - 1]!.spaces) last++;
    }
    // Include the other brace only if the selection takes the entire group. Otherwise
    // the part outside the selection must keep its exact source, including accents.
    for (const [open, close] of groups) {
      if (open < first && first <= close && close < last && starts[open] === change.from)
        first = open;
      if (first <= open && open < last && last <= close && ends(close) === change.to)
        last = close + 1;
    }
    const from = Math.min(change.from, first < last ? starts[first]! : change.from);
    const to = Math.max(change.to, first < last ? ends(last - 1) : change.to);
    if ((from < change.from && units[first]?.spaces) || (to > change.to && units[last - 1]?.spaces))
      return null;
    const widened = {
      from,
      to,
      nextFrom: change.nextFrom - (change.from - from),
      nextTo: change.nextTo + (to - change.to),
      first,
      last,
    };
    const previous = changes.at(-1);
    // Two changes in one unit are one rewrite of it.
    if (previous && (widened.from < previous.to || (first < previous.last && first < last)))
      Object.assign(previous, {
        to: Math.max(previous.to, widened.to),
        nextTo: widened.nextTo,
        last: Math.max(previous.last, last),
      });
    else changes.push(widened);
  }
  const at = (index: number) => units[index]?.from ?? piece.to;
  const patches = changes.map((change) => {
    const from = at(change.first);
    const to = change.first < change.last ? units[change.last - 1]!.to : from;
    let text = lines(next.slice(change.nextFrom, change.nextTo));
    // Close any kept prefix and reopen any kept suffix across the replacement.
    for (const [open, close] of groups) {
      if (open < change.first && change.first <= close && close < change.last) text = "}" + text;
      if (change.first <= open && open < change.last && change.last <= close) text += "{";
    }
    // A command keeps the end of its name: an empty group where the text after it would not.
    const before = value.slice(0, from);
    const after = value.slice(to);
    // On clear, retained separator whitespace already ends a command.
    if ((text || !units[change.last]?.removed) && endsCommand(before, text || after))
      text = "{}" + text;
    else if (text && endsCommand(before + text, after)) text = `${text}{}`;
    return { from, to, text };
  });
  if (!patches.length) return { from: piece.from, to: piece.from, text: "" };
  // One patch from the first change to the last: what stands between them keeps its bytes.
  return {
    from: patches[0]!.from,
    to: patches.at(-1)!.to,
    text: patches
      .map(
        (patch, index) =>
          (index ? value.slice(patches[index - 1]!.to, patch.from) : "") + patch.text,
      )
      .join(""),
  };
}

/**
 * The one text field an edit changed, as a patch of `value`. Null unless `before` is what
 * `value` shows now, exactly one text field changed, and each change its edit made can be
 * written exactly. A field whose change carries no kept runs is written whole.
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
  if (
    after.length !== before.length ||
    read.length !== before.length ||
    !read.every((piece, index) => {
      const shown = before[index]!;
      if (!same(piece, shown)) return false;
      if (piece.text === shown.text) return true;
      // A previous accepted field can still show its own spaces, even beside a comment.
      // Prove the match for that field alone so spaces cannot move across a lock.
      const units = runUnits(value, piece, reading);
      return units && liveStarts(units, shown.text, true);
    }) ||
    changed.length !== 1 ||
    !read[at]!.editable ||
    !after[at]!.editable
  )
    return null;
  const edit = after[at]!.edit;
  const next = after[at]!.text;
  const patch = runPatch(
    value,
    read[at]!,
    edit?.base ?? read[at]!.text,
    next,
    edit?.same ?? [],
    reading,
    before[at]?.edit,
  );
  if (!patch) return null;
  // Written, the argument shows the same pieces, and the field what was typed: where a line
  // break was typed, a field on each side of the break's own piece.
  const written = value.slice(0, patch.from) + patch.text + value.slice(patch.to);
  const again = latexFieldPieceRanges(written, reading);
  const typed = latexFieldTakesBreaks(reading.field)
    ? next.split("\n")
    : [next.replaceAll("\n", " ")];
  const added = (typed.length - 1) * 2;
  return again.length === read.length + added &&
    again.every((piece, index) => {
      if (index < at) return same(piece, read[index]) && piece.text === read[index]!.text;
      if (index > at + added)
        return same(piece, read[index - added]) && piece.text === read[index - added]!.text;
      if ((index - at) % 2) return !piece.editable && piece.text === "\n";
      const units = piece.editable && runUnits(written, piece, reading);
      // Spaces beside a typed break print nothing.
      const part = (index - at) / 2;
      let text = typed[part]!;
      if (part > 0) text = text.trimStart();
      if (part < typed.length - 1) text = text.trimEnd();
      return units && liveStarts(units, text);
    })
    ? patch
    : null;
}
