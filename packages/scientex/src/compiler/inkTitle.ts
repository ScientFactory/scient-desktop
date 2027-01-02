import { latexDefinitionEnd } from "@scientfactory/scient-document/latex";
import { type LatexFrontMatterFields, latexFrontMatterFields } from "../latexFrontMatterFields";
import type { InkTitlePart } from "../display";
import { fieldReading, frontMatterOwnNames } from "./frontMatter";
import { macroOrigins } from "./inkBlockMacros";
import type { LatexVisualSetup } from "./model";
import { latexFieldPieces } from "../latexFieldPieces";
import { latexOpensConditional } from "../latexDocumentOwnCommands";
import {
  isLatexMaketitle,
  isLatexTitleBlockCommand,
  latexDocumentCommand,
  latexTitleDeclarationList,
} from "../latexDocumentStructure";
import { latexDisplayWithoutComments, latexFrontMatterText } from "../latexFrontMatter";
import { latexGraphicsOptions } from "../latexGraphics";
import { latexLengthInches } from "../latexVisualLayout";
import { latexSourceArgument, latexSourceCommands } from "../latexSourceSyntax";
import { compileScientex, type LatexVisualSourceBlock } from "../latexVisualDocument";
import type { JSONContent } from "../nodes";

/** A run of kept text and the source it came from. */
interface Slice {
  readonly at: number;
  readonly from: number;
  readonly length: number;
  /** The block whose source it is. Without one, the preamble's. */
  readonly block?: number;
}

/** The source of a range that one slice holds whole. */
function locate(slices: readonly Slice[], from: number, to: number) {
  const slice = slices.find(({ at, length }) => at <= from && to <= at + length);
  return slice && { from: slice.from + from - slice.at, block: slice.block };
}

// Keep the branch an explicitly declared flag selects. A condition Visual cannot decide may
// stay when it has nothing to do with the title, and must never choose an author.
function activeSource(source: string, fields: LatexFrontMatterFields) {
  const slices: Slice[] = [];
  let result = "";
  let start = 0;
  const keep = (to: number) => {
    slices.push({ at: result.length, from: start, length: to - start });
    result += source.slice(start, to);
  };
  const flags = new Map([
    ["true", true],
    ["false", false],
  ]);
  // `\def\ifb{fb}` names a command, and calling it opens nothing.
  const plain = new Set<string>();
  const stack: { known: boolean; active: boolean; otherwise: boolean }[] = [];
  let declaring = false;
  let definition = 0;
  for (const { name, depth, from, to } of source.includes("\\if")
    ? latexSourceCommands(source)
    : []) {
    if (depth || from < definition) continue;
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
    const defined = latexDefinitionEnd(source, to, name);
    if (defined > to) {
      definition = defined;
      const body = source.slice(to, defined);
      const own = /^\*?\s*\{?\s*\\(if[A-Za-z@]*)/u.exec(body);
      if (active && !undecided && own && !body.slice(own[0].length).includes("\\if"))
        plain.add(own[1]!);
      continue;
    }
    const toggle = /^(.+?)(true|false)$/u.exec(name);
    if (toggle && flags.has(toggle[1]!)) {
      if (undecided) flags.delete(toggle[1]!);
      else if (active) flags.set(toggle[1]!, toggle[2] === "true");
      continue;
    }
    if (!plain.has(name) && latexOpensConditional(name, source, to, () => source)) {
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

/** One argument the title block prints, in source order. */
interface TitleLine {
  readonly name: string;
  readonly value: string;
  readonly option: string | null;
  /** An argument after the first (`\author{Name}{Affiliation}`). */
  readonly further?: true;
  /** The block that declares it, or the preamble. */
  readonly block: number | undefined;
}

/** The arguments a declaration takes from `at`: a star, options and groups, in any order. */
function declarationArguments(source: string, at: number) {
  const values: string[] = [];
  const options: string[] = [];
  const range = { from: at, to: at, end: source[at] === "*" ? at + 1 : at };
  for (;;) {
    const option = latexSourceArgument(source, range.end, "[", "]");
    const argument = option ?? latexSourceArgument(source, range.end);
    if (!argument) return { values, options, ...range };
    if (!option && !values.length) Object.assign(range, { from: argument.from, to: argument.to });
    (option ? options : values).push(argument.value);
    range.end = argument.end;
  }
}

const OPENING = "\\begin{frontmatter}";
const CLOSING = "\\end{frontmatter}";

/**
 * Elsevier's `frontmatter` prints a title, an abstract and keywords, each with its own place
 * in the source. Give each its own block, between the lines that open and close it.
 */
export function openFrontMatter(
  blocks: readonly LatexVisualSourceBlock[],
  preamble: string,
  setup: LatexVisualSetup | undefined,
): readonly LatexVisualSourceBlock[] {
  const at = blocks.findIndex(
    ({ source }) => source.startsWith(OPENING) && source.endsWith(CLOSING),
  );
  const block = blocks[at];
  if (!block || !setup || macroOrigins.has(block)) return blocks;
  const end = block.source.length - CLOSING.length;
  const body = compileScientex(block.source.slice(OPENING.length, end), 0, setup);
  if (body.generated) return blocks;
  const part = (from: number, to: number, id: string, node: JSONContent) => ({
    ...block,
    id: block.id + id,
    from: block.from + from,
    to: block.from + to,
    source: block.source.slice(from, to),
    node: { ...node, attrs: { ...node.attrs, sourceId: block.id + id } },
  });
  const line = { type: "latexRawBlock" };
  const opened = [
    ...blocks.slice(0, at),
    part(0, OPENING.length, "", line),
    ...body.blocks.map(({ from, to, id, node }) =>
      part(OPENING.length + from, OPENING.length + to, ":" + id, node),
    ),
    part(end, block.source.length, ":end", line),
    ...blocks.slice(at + 1),
  ];
  return plainTitle(preamble, opened, false) ? opened : blocks;
}

/** Whether an edit removes one of the lines around the front matter and leaves the other. */
export function splitsFrontMatter(
  before: readonly { readonly source: string }[],
  after: readonly { readonly source: string }[],
) {
  const removed = (line: string) =>
    before.some(({ source }) => source === line) && !after.some(({ source }) => source === line);
  return removed(OPENING) !== removed(CLOSING);
}

// The one reading both titles below draw from. The title itself must be certain: declared
// once in force, and not by a macro, an argument or an undecided condition. What stands beside
// it is drawn as the document declares it, or the whole title keeps its source.
function readTitle(preamble: string, blocks: readonly LatexVisualSourceBlock[]) {
  const fields = latexFrontMatterFields(preamble);
  const closing = blocks.findIndex(({ source }) => source === CLOSING);
  const print =
    closing < 0
      ? blocks.findIndex(({ source }) => isLatexMaketitle(source, fields.documentClass))
      : closing;
  if (print < 0) return;
  let input = preamble + "\n\\begin{document}";
  const origins: Slice[] = [{ at: 0, from: 0, length: preamble.length }];
  for (const [block, { source }] of blocks.slice(0, print).entries()) {
    const text = source.trim();
    if (!text) continue;
    origins.push({ at: input.length + 1, from: source.indexOf(text), length: text.length, block });
    input += "\n" + text;
  }
  const active = activeSource(input, fields);
  if (!active) return;
  const { text, slices } = active;
  const source = (from: number, to: number) => {
    const kept = locate(slices, from, to);
    return kept && locate(origins, kept.from, kept.from + to - from);
  };
  const own = frontMatterOwnNames(text);
  if (own.has("maketitle") || own.has("title")) return;
  const listed = latexTitleDeclarationList(text, own).all.filter((item) => !("locked" in item));

  const held = listed.findLastIndex((item) => isLatexTitleBlockCommand(item.name));
  const lines: TitleLine[] = [];
  /** What the declarations leave of each block that holds one. */
  const rest = new Map<number, string>();
  let edit: TitleSource | undefined;
  let next = 0;
  let end = 0;
  let definition = { from: 0, end: 0 };
  for (const { name, depth, from, to } of latexSourceCommands(text)) {
    if (from < end) {
      if (name.startsWith("if") && name !== "iff") return;
      continue;
    }
    // A note in a macro stays with its call.
    if (depth && name === "thanks") continue;
    const found = listed[next];
    const item =
      found?.name === name && latexDocumentCommand(text, from)?.end === found.end
        ? found
        : undefined;
    const field = fields.titleBlock.has(name) || fields.displayOnly.has(name);
    if (
      item ||
      field ||
      isLatexTitleBlockCommand(name) ||
      // Conference styles print `\name` as the author line.
      (name === "name" &&
        !depth &&
        !own.has(name) &&
        (latexSourceArgument(text, to) ?? latexSourceArgument(text, to, "[", "]")))
    ) {
      // `\newcommand{\email}` only names a macro. Its body and later calls still count.
      if (!item && from < definition.end && /^[*{\s]*$/u.test(text.slice(definition.from, from)))
        continue;
      if (!item && (depth || from < definition.end || own.has(name))) return;
      const read = declarationArguments(text, item?.end ?? to);
      // A switch (`\noaffiliation`) has no text. It shows as written.
      const first = item && ("switch" in item ? "\\" + name : item.value);
      const values = first === undefined ? read.values : [first, ...read.values];
      const place = source(from, read.end);
      const body = place?.block;
      const keywords = item !== undefined && !isLatexTitleBlockCommand(name);
      // A class or package this compiler does not list may print a field it does not know.
      if (!values.length || (!fields.extensible && !keywords && (!field || read.values.length)))
        return;
      if (item) next++;
      end = read.end;
      // A keyword list in the body prints where it stands, unless the title block holds it.
      if (keywords && body !== undefined && (!fields.ownPlace.has(name) || next > held)) continue;
      if (body !== undefined) {
        const left = rest.get(body) ?? blocks[body]!.source;
        const tail = blocks[body]!.source.length - place!.from;
        const start = left.length - tail;
        rest.set(body, left.slice(0, start) + left.slice(start + read.end - from));
      }
      if (name === "title") {
        const range = item ?? read;
        const at = source(range.from, range.to);
        const owner = at?.block;
        edit = at && {
          value: values[0]!,
          from: at.from,
          ...(owner === undefined ? {} : { owner: blocks[owner]!.id }),
        };
      }
      const option = item ? item.option : (read.options[0] ?? null);
      lines.push({ name, value: values[0]!, option, block: body });
      for (const value of values.slice(1))
        if (value.trim()) lines.push({ name, value, option: null, further: true, block: body });
      continue;
    }
    const defined = latexDefinitionEnd(text, to, name);
    if (defined > to) definition = { from: to, end: defined };
  }
  if (next !== listed.length || !edit) return;

  // TeX keeps the last title and date, and a standard class the last author. An option or a
  // field the class does not have shows that a package prints each one.
  const appends =
    fields.repeatsAuthors ||
    lines.some(({ name, option }) =>
      name === "author" ? option !== null : !fields.titleBlock.has(name),
    );
  const last = new Map<string, number>();
  for (const [index, { name, further }] of lines.entries())
    if (!further && (name === "title" || name === "date" || (name === "author" && !appends)))
      last.set(name, index);
  const printed = lines.filter(({ name }, index) => index >= (last.get(name) ?? 0));
  /** Blocks that hold nothing but declarations, which print in the title and not in place. */
  const declarations = new Set(
    [...rest].flatMap(([block, left]) => (latexDisplayWithoutComments(left).trim() ? [] : [block])),
  );
  return { fields, setup: text, own, print, lines: printed, declarations, edit };
}
type TitleReading = NonNullable<ReturnType<typeof readTitle>>;

/** What the title block prints, and where the title in it is typed. */
type PrintedTitle = {
  readonly lines: string[];
  readonly noteCount: number;
  readonly artwork: (TitleImage & { id: string; line: number; offset: number })[];
  /** Blocks that print through the title, so nothing shows at their own place. */
  readonly declarations: string[];
  /** Body commands must follow the actual print command, even if the title is drawn earlier. */
  readonly bodyAfter: string;
  readonly printId: string;
  readonly band: { label: string; authors: boolean } | undefined;
  readonly edit: TitleSource | undefined;
} & (
  | { readonly parts: undefined; readonly targets: undefined }
  | { readonly parts: InkTitlePart[][]; readonly targets: (number | undefined)[] }
);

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
  { setup, print, lines: declared, declarations, edit: source }: TitleReading,
  blocks: readonly LatexVisualSourceBlock[],
  ruled: boolean,
): PrintedTitle | undefined {
  // Only a block that is nothing but declarations can give its place to the title.
  if (
    blocks[print]!.source === CLOSING ||
    declared.some(({ block }) => block !== undefined && !declarations.has(block))
  )
    return;
  const today = /\\(?:renewcommand|def|let)\s*\{?\\today\b/u.test(setup)
    ? undefined
    : new Intl.DateTimeFormat("en-US", { dateStyle: "long" }).format();
  const notes: string[] = [];
  const images: TitleImage[] = [];
  const values = new Map<string, string>();
  let edit: TitleSource | undefined;
  for (const entry of declared) {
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
    if (entry.name === "title" && images.length === before.images)
      edit = { ...source, notes: before.notes };
    values.set(entry.name, value);
  }
  const title = values.get("title");
  const date = values.get("date") ?? today;
  if (title === undefined || date === undefined) return;
  const artwork: PrintedTitle["artwork"] = [];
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
    declarations: [...declarations].map((block) => blocks[block]!.id),
    bodyAfter: blocks[print]!.id,
    printId: blocks[print]!.id,
    band,
    edit,
  };
}

// A target is a block number. Keep those no edit can move: a paragraph before the declaration
// could split without the title being read again.
const fixedKinds = new Set<unknown>(["title", "documentCommand", "switch"]);

// A journal can have many authors, affiliations and class-specific marks.
// Keep the declaration order and locked pieces. Never feed these
// generated lines back to a field writer or choose between ambiguous titles.
function journalTitle(
  { fields, own, print, lines: declared, declarations, edit }: TitleReading,
  blocks: readonly LatexVisualSourceBlock[],
): PrintedTitle {
  const printing = blocks[print]!;
  const before = blocks.slice(0, print + 1);
  // The compiler anchors the title block. Where it could not, an abstract declared before
  // `\maketitle` still prints after the title, so the title stands at its first declaration.
  let anchor = before.find(({ node }) => node.attrs?.kind === "title");
  if (!anchor) {
    let run = print;
    while (
      run > 0 &&
      (declarations.has(run - 1) || blocks[run - 1]!.source.startsWith("\\begin{abstract}"))
    )
      run--;
    const first = printing.source === CLOSING ? 0 : run;
    anchor = before.find((_, index) => index >= first && declarations.has(index)) ?? printing;
  }

  const movable = blocks.findIndex((b) => !fixedKinds.has(b.node.attrs?.kind));
  const fixed = (target: number | undefined) =>
    target !== undefined && (movable < 0 || target < movable) ? target : undefined;
  const title = declared.findIndex(({ name }) => name === "title");
  const rows = [declared[title]!, ...declared.toSpliced(title, 1)];
  const lines = rows
    .map(({ name, value, option, block }) => {
      const pieces = latexFieldPieces(value, fieldReading(own, fields, name));
      const line = pieces.map<InkTitlePart>(({ text, editable }) => {
        if (editable || !/[\\${}]/u.test(text)) return { kind: "text", text };
        // Only self-contained math can be interpreted without a macro scope.
        const expression = /^\$([0-9A-Za-z +*=^_{}.,()-]+)\$$/u.exec(text)?.[1];
        return expression ? { kind: "math", expression, text } : { kind: "literal", text };
      });
      // A title's option is its short form for the running head, never printed here.
      if (option?.trim() && !["title", "subtitle", "date"].includes(name)) {
        const mark: InkTitlePart = { text: "[" + option + "]", kind: "literal" };
        if (name === "author") line.push(mark);
        else line.unshift(mark);
      }
      return { line, target: block };
    })
    .filter(({ line }, index) => !index || line.some((piece) => piece.text.trim()));
  const hidden = new Set([...declarations].map((block) => blocks[block]!));
  hidden.add(printing);
  for (const block of before) if (block.source === OPENING) hidden.add(block);
  hidden.delete(anchor);
  return {
    lines: lines.map(({ line }) => line.map((piece) => piece.text).join("") || "Untitled"),
    parts: lines.map(({ line }) => line),
    targets: lines.map(({ target }) => fixed(target)),
    declarations: [...hidden].map(({ id }) => id),
    bodyAfter: printing.id,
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
