import { latexDefinitionEnd } from "@scientfactory/scient-document/latex";
import { type LatexFrontMatterFields, latexFrontMatterFields } from "../latexFrontMatterFields";
import type { InkTitlePart } from "../display";
import { type LatexFrontMatterEntry, fieldReading, frontMatterOwnNames } from "./frontMatter";
import { type LatexFieldPiece, latexFieldPieces } from "../latexFieldPieces";
import { latexOpensConditional } from "../latexDocumentOwnCommands";
import {
  isLatexTitleBlockCommand,
  latexDocumentCommand,
  latexTitleDeclarationList,
} from "../latexDocumentStructure";
import { latexDisplayWithoutComments, latexFrontMatterText } from "../latexFrontMatter";
import { latexGraphicsOptions } from "../latexGraphics";
import { latexLengthInches } from "../latexVisualLayout";
import { latexSourceArgument, latexSourceCommands } from "../latexSourceSyntax";
import type { LatexVisualSourceBlock } from "../latexVisualDocument";

// Keep the branch an explicitly declared flag selects. A condition Visual cannot decide may
// stay when it has nothing to do with the title, and must never choose an author.
// Each kept slice remembers its place in the source, so a declaration in it has an address.
function titleSetup(source: string, fields: LatexFrontMatterFields) {
  if (!source.includes("\\if"))
    return { text: source, slices: [{ at: 0, from: 0, length: source.length }] };
  const flags = new Map<string, boolean>();
  const stack: { known: boolean; active: boolean; otherwise: boolean }[] = [];
  let declaring = false;
  let start = 0;
  let result = "";
  const slices: { at: number; from: number; length: number }[] = [];
  const keep = (to: number) => {
    slices.push({ at: result.length, from: start, length: to - start });
    result += source.slice(start, to);
  };
  for (const { name, depth, from, to } of latexSourceCommands(source)) {
    if (depth) continue;
    const active = stack.at(-1)?.active ?? true;
    const undecided = stack.some((frame) => !frame.known);
    if (declaring) {
      declaring = false;
      if (!name.startsWith("if")) return;
      if (active && !undecided) flags.set(name.slice(2), false);
      continue;
    }
    if (name === "newif") {
      declaring = true;
      continue;
    }
    const toggle = /^(.+?)(true|false)$/u.exec(name);
    if (toggle && flags.has(toggle[1]!)) {
      if (undecided) flags.delete(toggle[1]!);
      else if (active) flags.set(toggle[1]!, toggle[2] === "true");
      continue;
    }
    if (latexOpensConditional(name, source, to, () => source)) {
      const flag = flags.get(name.slice(2));
      const known = flag !== undefined;
      stack.push({ known, active: active && flag !== false, otherwise: active && flag !== true });
      if (!known) continue;
    } else if (name === "else" || name === "fi") {
      const frame = stack.at(-1);
      if (!frame) return;
      if (name === "fi") stack.pop();
      else frame.active = frame.otherwise;
      if (!frame.known) continue;
    } else {
      if (active && undecided && (isLatexTitleBlockCommand(name) || fields.displayOnly.has(name)))
        return;
      continue;
    }
    if (active) {
      keep(from);
      result += "\n";
    }
    start = to;
  }
  if (stack.length) return;
  keep(source.length);
  return { text: result, slices };
}

/** The bytes of the title's argument: in the preamble, or in the block that declares it. */
export interface TitleSource {
  readonly value: string;
  readonly from: number;
  readonly owner?: string;
  /** Notes printed before this line. Without it, a note shows as its source. */
  readonly notes?: number;
}

/** A line `\maketitle` prints that no field edits, and how many declarations come before it. */
interface DisplayLine {
  readonly after: number;
  readonly pieces: readonly LatexFieldPiece[];
  readonly target: number | undefined;
}

// The one reading both titles below draw from. It accounts for every command that can add a
// line to the title, and gives up when one is not a declaration the compiler listed: in a macro
// body, an argument or an undecided condition it may or may not print.
function readTitle(preamble: string, blocks: readonly LatexVisualSourceBlock[]) {
  const fields = latexFrontMatterFields(preamble);
  const setup = titleSetup(preamble, fields);
  if (setup === undefined) return;
  const print = blocks.findIndex(
    (b) =>
      (b.node.attrs?.kind === "title" || b.node.attrs?.kind === "documentCommand") &&
      b.source.trim() === "\\maketitle",
  );
  let input = setup.text + "\n\\begin{document}";
  const body = input.length;
  const starts = new Map<number, number>();
  const slices: { at: number; from: number; length: number; owner?: string }[] = setup.slices;
  for (const [index, block] of blocks.entries()) {
    const text = block.source.trim();
    if (index === print || (print < 0 && text.startsWith("\\end{frontmatter}"))) break;
    if (!text) continue;
    starts.set(input.length + 1, index);
    slices.push({
      at: input.length + 1,
      from: block.source.indexOf(text),
      length: text.length,
      owner: block.id,
    });
    input += "\n" + text;
  }
  const own = frontMatterOwnNames(input);
  const { all, unread } = latexTitleDeclarationList(input, own);
  if (unread.size || all.some((item) => "locked" in item)) return;

  /** The block each body declaration starts, by its place in `all`. */
  const targets = new Map<number, number | undefined>();
  const extra: DisplayLine[] = [];
  let next = 0;
  let end = 0;
  let definition = { from: 0, end: 0 };
  for (const { name, depth, from, to } of latexSourceCommands(input)) {
    const inside = from < end;
    if (name.startsWith("if") && name !== "iff" && (inside || from > body)) return;
    // The pieces of a declaration draw all of it. A note in a macro stays with its call.
    if (inside || (depth && name === "thanks")) continue;
    const item = all[next];
    if (item?.name === name && latexDocumentCommand(input, from)?.end === item.end) {
      if (from > body) targets.set(next, starts.get(from));
      end = item.end;
      // Some classes read more arguments (`\author{Name}{Affiliation}`) than the compiler lists.
      if (latexSourceArgument(input, end)) return;
      next++;
    } else if (!depth && fields.displayOnly.has(name)) {
      const argument = latexSourceArgument(input, to);
      if (!argument) return;
      const pieces = latexFieldPieces(argument.value, fieldReading(own, fields, name));
      extra.push({ after: next, pieces, target: starts.get(from) });
      end = argument.end;
    } else if (
      isLatexTitleBlockCommand(name) ||
      fields.displayOnly.has(name) ||
      // Conference styles print `\name` as the author line.
      (name === "name" && !depth && latexSourceArgument(input, to))
    ) {
      // `\newcommand{\email}` only names a macro. Its body and later calls still count.
      if (from >= definition.end || /[^*{\s]/u.test(input.slice(definition.from, from))) return;
    }
    const defined = latexDefinitionEnd(input, to, name);
    if (defined > to) definition = { from: to, end: defined };
  }
  if (next !== all.length) return;
  const title = all.find((item) => item.name === "title");
  const place =
    title && slices.find(({ at, length }) => at <= title.from && title.to <= at + length);
  const edit: TitleSource | undefined = place && {
    value: title.value,
    from: place.from + title.from - place.at,
    ...(place.owner === undefined ? {} : { owner: place.owner }),
  };
  return { fields, setup: setup.text, own, print, all, targets, extra, edit };
}
type TitleReading = NonNullable<ReturnType<typeof readTitle>>;

// Use the shared front-matter text reader only for known formatting. It
// discards unknown commands, which would hide content in the inline editor.
const supported =
  /^(?:text(?:tt|bf|it|sf|rm|sc|normal|superscript)|emph|thanks|and|AND|And|href|includegraphics|hspace|newline|LaTeX|TeX|orcidlink|[\\&%$#_{} ,;:!])$/u;

type TitleImage = { path: string; options: string; gapInches: number };

// Accept only literal project artwork. Let the asset resolver check the path
// against the document directory, including any graphics search paths.
function titleImage(value: string, at: number) {
  const options = latexSourceArgument(value, at, "[", "]");
  const path = latexSourceArgument(value, options?.end ?? at);
  if (!path || !path.value.trim() || /[\\{}%#$:\0]|^[\\/]/u.test(path.value.trim())) return;
  const layout = latexGraphicsOptions(options?.value ?? "");
  if (!layout || layout.angle || layout.trim) return;
  const space = /^\\hspace\s*\{([^{}]*)\}/u.exec(value.slice(path.end));
  const gap = space ? latexLengthInches(space[1]!) : null;
  const useGap = gap !== null && Math.abs(gap) <= 1;
  return {
    image: { path: path.value.trim(), options: options?.value ?? "", gapInches: useGap ? gap : 0 },
    end: path.end + (useGap ? space![0].length : 0),
  };
}

function titleText(source: string, notes: string[], images: TitleImage[]) {
  const value = latexDisplayWithoutComments(source);
  if (value.includes("\uFFFC")) return;
  let text = "";
  let cursor = 0;
  for (const cmd of latexSourceCommands(value)) {
    if (!supported.test(cmd.name)) return;
    if (cmd.name === "includegraphics" && cmd.from >= cursor) {
      const graphic = titleImage(value, cmd.to);
      if (!graphic) continue;
      // Retain the position through link, formatting and author-column
      // normalization. No source filename or replacement character is printed.
      text += value.slice(cursor, cmd.from) + "\uFFFC" + images.length + "\uFFFC";
      images.push(graphic.image);
      cursor = graphic.end;
      continue;
    }
    if (cmd.name !== "thanks") continue;
    const arg = latexSourceArgument(value, cmd.to);
    if (!arg || cmd.from < cursor || /(?:^|[^\\])[$^_#&]/u.test(arg.value)) return;
    const mark = "*".repeat(notes.length + 1);
    notes.push(mark + " " + latexFrontMatterText(arg.value));
    text += value.slice(cursor, cmd.from) + mark;
    cursor = arg.end;
  }
  text += value.slice(cursor);
  if (/(?:^|[^\\])[$^_#&]/u.test(text)) return;
  return latexFrontMatterText(text.replace(/\\And\b/gu, "\\and"));
}

// Generated lines belong to the title declarations. They never point into
// the body command that prints them.
function simpleTitle(
  { setup, print, all, targets, extra, edit: source }: TitleReading,
  blocks: readonly LatexVisualSourceBlock[],
  ruled: boolean,
) {
  if (print < 0 || extra.length) return;
  const declarations: string[] = [];
  for (const target of targets.values()) {
    const block = target === undefined ? undefined : blocks[target]!;
    const source = block?.source.trim();
    // Only a block that is nothing but the declaration can give its place to the title.
    if (!block || !source || latexDocumentCommand(source)?.end !== source.length) return;
    declarations.push(block.id);
  }
  const today = /\\(?:renewcommand|def|let)\s*\{?\\today\b/u.test(setup)
    ? undefined
    : new Intl.DateTimeFormat("en-US", { dateStyle: "long" }).format();
  const notes: string[] = [];
  const images: TitleImage[] = [];
  const values = new Map<string, string>();
  let edit: TitleSource | undefined;
  for (const entry of all) {
    if (
      entry.option !== null ||
      !["title", "author", "date"].includes(entry.name) ||
      values.has(entry.name)
    )
      return;
    const before = { notes: notes.length, images: images.length };
    const value =
      entry.name === "date" && entry.value.trim() === "\\today"
        ? today
        : titleText(entry.value, notes, images);
    if (value === undefined) return;
    // Artwork is placed by its offset in the printed line, which typing would move.
    if (entry.name === "title" && source && images.length === before.images)
      edit = { ...source, notes: before.notes };
    values.set(entry.name, value);
  }
  const title = values.get("title");
  const date = values.get("date") ?? today;
  if (title === undefined || date === undefined) return;
  const artwork: (TitleImage & { id: string; line: number; offset: number })[] = [];
  const lines = [title || (edit ? "Untitled" : ""), values.get("author") ?? "", date, ...notes]
    .filter(Boolean)
    .map((text, line) => {
      let removed = 0;
      return text.replace(/\uFFFC(\d+)\uFFFC/gu, (mark: string, index: string, at: number) => {
        artwork.push({
          ...images[Number(index)]!,
          id: "title" + index,
          line,
          offset: at - removed,
        });
        removed += mark.length;
        return "";
      });
    });
  const caption = /\\renewcommand\s*\{\\undertitle\}\s*\{([^{}]*)\}/u.exec(
    latexDisplayWithoutComments(setup),
  )?.[1];
  const band = ruled
    ? {
        label: caption === undefined ? "A Preprint" : latexFrontMatterText(caption),
        authors: !!values.get("author"),
      }
    : undefined;
  return {
    lines: lines.length ? lines : ["Untitled"],
    parts: undefined,
    targets: undefined,
    noteCount: notes.length,
    artwork,
    declarations,
    printId: blocks[print]!.id,
    band,
    edit,
  };
}

// A target is a block number. Keep those no edit can move: a paragraph before the declaration
// could split without the title being read again.
const fixedKinds = new Set<unknown>(["title", "documentCommand", "switch"]);

// A journal can have many authors, affiliations and class-specific marks.
// Reuse the compiler's declaration order and locked pieces. Never feed these
// generated lines back to a field writer or choose between ambiguous titles.
function journalTitle(
  { fields, own, print, all, targets, extra, edit }: TitleReading,
  blocks: readonly LatexVisualSourceBlock[],
) {
  const anchors = blocks.filter((b) => b.node.attrs?.kind === "title");
  const anchor = anchors[0];
  if (!anchor || anchors.length !== 1) return;
  const attrs = anchor.node.attrs!;
  if (!Array.isArray(attrs.frontMatter)) return;
  const entries = attrs.frontMatter as readonly LatexFrontMatterEntry[];
  const titles = entries.filter((e) => e.name === "title");
  if (titles.length !== 1) return;
  const repeats = (key: string) => entries.filter((e) => e.name === key).length > 1;
  if (repeats("date") || (repeats("author") && !fields.repeatsAuthors)) return;
  // The entries must be exactly the declarations read above: a class this compiler knows
  // less about can omit some, and a resolved condition can leave out others.
  const drawn = new Set(entries.map((entry) => entry.index));
  if (
    entries.some((entry) => all[entry.index]?.name !== entry.name) ||
    all.some((item, index) => isLatexTitleBlockCommand(item.name) && !drawn.has(index))
  )
    return;
  // The declaration can be newer than the block that prints it.
  const title = latexFieldPieces(
    all[titles[0]!.index]?.value ?? "",
    fieldReading(own, fields, "title"),
  );
  if (!edit && !title.some((p) => p.editable && p.text.trim())) return;

  const movable = blocks.findIndex((b) => !fixedKinds.has(b.node.attrs?.kind));
  const fixed = (target: number | undefined) =>
    target !== undefined && (movable < 0 || target < movable) ? target : undefined;
  const rows = [
    ...entries.map((entry) =>
      entry.name === "title"
        ? { ...entry, pieces: title, order: -1 }
        : { ...entry, order: entry.index },
    ),
    ...extra.map((line) => ({ ...line, order: line.after - 0.5 })),
  ].sort((a, b) => a.order - b.order);
  const lines = rows
    .map((row) => {
      const line = row.pieces.map<InkTitlePart>(({ text, editable }) => {
        if (editable || !/[\\${}]/u.test(text)) return { kind: "text", text };
        // Only self-contained math can be interpreted without a macro scope.
        const expression = /^\$([0-9A-Za-z +*=^_{}.,()-]+)\$$/u.exec(text)?.[1];
        return expression ? { kind: "math", expression, text } : { kind: "literal", text };
      });
      if ("after" in row) return { line, target: row.target, typed: false };
      const option = row.mark ?? all[row.index]?.option;
      // A title's option is its short form for the running head, never printed here.
      if (option != null && !["title", "subtitle", "date"].includes(row.name)) {
        const mark: InkTitlePart = { text: "[" + option + "]", kind: "literal" };
        if (row.markAfter || row.name === "author") line.push(mark);
        else line.unshift(mark);
      }
      return { line, target: targets.get(row.index), typed: row.name === "title" && !!edit };
    })
    .filter(({ line, typed }) => typed || line.some((piece) => piece.text.trim()));
  const declarations: string[] = [];
  for (const { target } of lines) {
    if (target === undefined) continue;
    const block = blocks[target]!;
    if (block !== anchor && block.node.attrs?.kind === "documentCommand")
      declarations.push(block.id);
  }
  if (print >= 0 && blocks[print] !== anchor) declarations.push(blocks[print]!.id);
  return {
    lines: lines.map(({ line }) => line.map((piece) => piece.text).join("") || "Untitled"),
    parts: lines.map(({ line }) => line),
    targets: lines.map(({ target }) => fixed(target)),
    declarations,
    printId: anchor.id,
    artwork: [],
    noteCount: 0,
    band: undefined,
    edit,
  };
}

export function plainTitle(
  preamble: string,
  blocks: readonly LatexVisualSourceBlock[],
  ruled: boolean,
) {
  const reading = readTitle(preamble, blocks);
  return reading && (simpleTitle(reading, blocks, ruled) ?? journalTitle(reading, blocks));
}
