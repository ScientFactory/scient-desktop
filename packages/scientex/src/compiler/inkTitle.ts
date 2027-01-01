import { latexFrontMatterFields } from "../latexFrontMatterFields";
import type { InkTitlePart } from "../display";
import type { LatexFrontMatterEntry } from "./frontMatter";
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

// Select simple, explicitly declared boolean branches for display only. Unknown
// conditionals containing title fields must not silently choose an author.
function titleSetup(source: string) {
  if (!source.includes("\\newif")) return source;
  const flags = new Map<string, boolean>();
  const stack: { active: boolean; otherwise: boolean }[] = [];
  let declaring = false;
  let start = 0;
  let result = "";
  for (const { name, depth, from, to } of latexSourceCommands(source)) {
    if (depth) continue;
    const active = stack.at(-1)?.active ?? true;
    if (declaring) {
      declaring = false;
      if (!name.startsWith("if")) return;
      if (active) flags.set(name.slice(2), false);
      continue;
    }
    if (name === "newif") {
      declaring = true;
      continue;
    }
    const toggle = /^(.+?)(true|false)$/u.exec(name);
    if (toggle && flags.has(toggle[1]!)) {
      if (active) flags.set(toggle[1]!, toggle[2] === "true");
      continue;
    }
    if (name.startsWith("if")) {
      const flag = flags.get(name.slice(2));
      if (flag === undefined) return;
      stack.push({ active: active && flag, otherwise: active && !flag });
    } else if (name === "else") {
      const frame = stack.at(-1);
      if (!frame) return;
      frame.active = frame.otherwise;
      frame.otherwise = false;
    } else if (name === "fi") {
      if (!stack.pop()) return;
    } else continue;
    if (active) result += source.slice(start, from) + "\n";
    start = to;
  }
  if (!stack.length) return result + source.slice(start);
}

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
function simpleTitle(preamble: string, blocks: readonly LatexVisualSourceBlock[], ruled: boolean) {
  const print = blocks.findIndex(
    (b) =>
      (b.node.attrs?.kind === "title" || b.node.attrs?.kind === "documentCommand") &&
      b.source.trim() === "\\maketitle",
  );
  if (print < 0) return;
  const setup = titleSetup(preamble);
  if (setup === undefined) return;
  const declarations: string[] = [];
  const body: string[] = [];
  for (let j = 0; j < print; j++) {
    const block = blocks[j]!;
    const source = block.source.trim();
    const name = String(block.node.attrs?.environment);
    if (
      (isLatexTitleBlockCommand(name) && !["title", "author", "date"].includes(name)) ||
      name === "titleBlockEntry" ||
      /\\if[A-Za-z@]*\b/u.test(source)
    )
      return;
    if (
      block.node.attrs?.kind !== "title" &&
      !(block.node.attrs?.kind === "documentCommand" && /^\\(?:title|author|date)\b/u.test(source))
    )
      continue;
    if (latexDocumentCommand(source)?.end !== source.length) return;
    declarations.push(block.id);
    body.push(source);
  }
  const { all } = latexTitleDeclarationList([setup, ...body].join("\n"));
  if (all.filter((entry) => entry.from >= setup.length).length !== body.length) return;
  const today = /\\(?:renewcommand|def|let)\s*\{?\\today\b/u.test(setup)
    ? undefined
    : new Intl.DateTimeFormat("en-US", { dateStyle: "long" }).format();
  const notes: string[] = [];
  const images: TitleImage[] = [];
  const values = new Map<string, string>();
  for (const entry of all) {
    if (
      "locked" in entry ||
      entry.option !== null ||
      !["title", "author", "date"].includes(entry.name) ||
      values.has(entry.name)
    )
      return;
    const value =
      entry.name === "date" && entry.value.trim() === "\\today"
        ? today
        : titleText(entry.value, notes, images);
    if (value === undefined) return;
    values.set(entry.name, value);
  }
  const title = values.get("title");
  const date = values.get("date") ?? today;
  if (title === undefined || date === undefined) return;
  const artwork: (TitleImage & { id: string; line: number; offset: number })[] = [];
  const lines = [title, values.get("author") ?? "", date, ...notes]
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
  };
}

// A journal can have many authors, affiliations and class-specific marks.
// Reuse the compiler's declaration order and locked pieces. Never feed these
// generated lines back to a field writer or choose between ambiguous titles.
export function plainTitle(
  preamble: string,
  blocks: readonly LatexVisualSourceBlock[],
  ruled: boolean,
) {
  const simple = simpleTitle(preamble, blocks, ruled);
  if (simple) return simple;
  const anchors = blocks.filter((b) => b.node.attrs?.kind === "title");
  const anchor = anchors[0];
  if (!anchor || anchors.length !== 1) return;
  const attrs = anchor.node.attrs!;
  if (!Array.isArray(attrs.frontMatter)) return;
  const entries = attrs.frontMatter as readonly LatexFrontMatterEntry[];
  const titles = entries.filter((e) => e.name === "title");
  if (titles.length !== 1 || !titles[0]!.pieces.some((p) => p.editable && p.text.trim())) return;

  // The class-specific metadata can omit declarations. Check the complete
  // prefix and keep a locked block when a title could depend on expansion.
  const end = blocks.findIndex((b) => b.source.trim() === "\\maketitle");
  const prefix = [preamble];
  const starts = new Map<number, number>();
  let offset = preamble.length;
  for (const [index, block] of blocks.entries()) {
    if (index === end) break;
    const text = block.source.trim();
    if (end < 0 && text.startsWith("\\end{frontmatter}")) break;
    if (text) {
      starts.set(offset + 1, index);
      prefix.push(text);
      offset += text.length + 1;
    }
  }
  const input = prefix.join("\n");
  const { all, unread } = latexTitleDeclarationList(input);
  if (unread.size || all.some((item) => "locked" in item)) return;
  const fields = latexFrontMatterFields(preamble);
  const repeats = (key: string) => entries.filter((e) => e.name === key).length > 1;
  if (
    repeats("date") ||
    (repeats("author") &&
      !fields.literalLabels &&
      !/^(?:revtex4(?:-[12])?|elsarticle|cas-sc|cas-dc|acmart|amsart|amsbook|amsproc|aastex6|sn-jnl)$/u.test(
        fields.documentClass,
      ))
  )
    return;
  const positions = new Map<number, number>();
  let declaration = 0;
  for (const cmd of latexSourceCommands(input)) {
    if (cmd.name.startsWith("if")) return;
    if (!isLatexTitleBlockCommand(cmd.name) && cmd.name !== "keywords" && cmd.name !== "ccsdesc")
      continue;
    if (cmd.depth && cmd.name === "thanks") continue;
    const item = all[declaration];
    if (cmd.depth || item?.name !== cmd.name || item.end < cmd.to) return;
    const target = starts.get(cmd.from);
    if (target !== undefined) positions.set(declaration, target);
    declaration++;
  }
  if (
    declaration !== all.length ||
    all.some(
      (item, index) =>
        isLatexTitleBlockCommand(item.name) &&
        !entries.some((entry) => entry.index === index && entry.name === item.name),
    )
  )
    return;
  const lines = [titles[0]!, ...entries.filter((e) => e.name !== "title")]
    .map((entry) => {
      const line = entry.pieces.map<InkTitlePart>(({ text, editable }) => {
        if (editable || !/[\\${}]/u.test(text)) return { kind: "text", text };
        // Only self-contained math can be interpreted without a macro scope.
        const expression = /^\$([0-9A-Za-z +*=^_{}.,()-]+)\$$/u.exec(text)?.[1];
        return expression ? { kind: "math", expression, text } : { kind: "literal", text };
      });
      const option = entry.mark ?? all[entry.index]?.option;
      if (option != null) {
        const mark: InkTitlePart = { text: "[" + option + "]", kind: "literal" };
        if (entry.markAfter || entry.name === "author") line.push(mark);
        else line.unshift(mark);
      }
      return { line, target: positions.get(entry.index) };
    })
    .filter(({ line }) => line.some((piece) => piece.text.trim()));
  const declarations: string[] = [];
  for (const { target } of lines) {
    if (target === undefined) continue;
    const block = blocks[target]!;
    if (block !== anchor && block.node.attrs?.kind === "documentCommand")
      declarations.push(block.id);
  }
  if (end >= 0 && blocks[end] !== anchor) declarations.push(blocks[end]!.id);
  return {
    lines: lines.map(({ line }) => line.map((piece) => piece.text).join("")),
    parts: lines.map(({ line }) => line),
    targets: lines.map(({ target }) => target),
    declarations,
    printId: anchor.id,
    artwork: [],
    noteCount: 0,
    band: undefined,
  };
}
