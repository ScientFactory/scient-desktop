import {
  latexSourceArgument as arg,
  latexSourceCommands,
  type LatexSourceArgument,
} from "./latexSourceSyntax";
import { latexContentDeclarations } from "./latexContentLayouts";
import { latexLayoutLength } from "./latexPageLayouts";
import {
  latexTableSourceShape,
  latexTableColumns,
  type LatexTableColumnType,
} from "./latexTableAuthoring";
import type { LatexBodyDefinition } from "./latexDocumentMacros";
import { latexColorCss } from "./latexColorBoxes";

/** `short` marks an argument that some macro reads without `\long`: a blank line ends it. */
type Style = Record<string, string | number | boolean>;
interface Context {
  definitions: ReadonlyMap<string, LatexBodyDefinition | null>;
  colors: Record<string, string>;
  columns: ReadonlyMap<string, LatexTableColumnType>;
  preamble: string;
  topLevel: (offset: number) => boolean;
  uncertain: (name: string) => boolean;
}
interface Layout {
  kind: "macroLayout";
  role: "heading" | "callout" | "entry" | "grid" | "panel";
  background?: string;
  after?: string;
  header?: string[];
  tracks?: string;
  points?: number;
  leading?: number;
}
interface Template {
  layout: Layout;
  fields: { range: LatexSourceArgument; style: Style }[];
}

// Only recognize templates whose printed text comes from literal, ordered arguments.
// Keep the source ranges out of node attributes: typing changes offsets, not the layout.
function argumentsAt(source: string, start: number, count: number) {
  const args: LatexSourceArgument[] = [];
  for (let i = 0; i < count; i++) {
    const value = arg(source, start);
    if (!value) return null;
    args.push(value);
    start = value.end;
  }
  return args;
}

// Expand the template, never its user data. Nested calls can forward complete
// parameter tokens, not computed arguments. The final reader checks their order
// and multiplicity and uses the ranges of the *outer* call for every edit.
function layoutDefinition(name: string, ctx: Context) {
  let remaining = 64,
    characters = 16384;
  const stack = new Set<string>();
  let short = false;
  function expand(key: string): string | null {
    const definition = ctx.definitions.get(key);
    if (
      !definition ||
      ctx.uncertain(key) ||
      !definition.args ||
      stack.has(key) ||
      stack.size >= 8 ||
      --remaining < 0 ||
      definition.body.length > 4096 ||
      (characters -= definition.body.length) < 0
    )
      return null;
    stack.add(key);
    short ||= new RegExp(
      String.raw`(?:(?<!\\long\s*)\\def\s*|\\(?:re)?newcommand\s*\*\s*\{?\s*)\\${key}(?![A-Za-z@])`,
      "u",
    ).test(ctx.preamble);
    const body = definition.body;
    let out = "",
      at = 0;
    for (const token of body.matchAll(/\\([A-Za-z@]+|[^\r\n])/gu)) {
      if (token.index < at) continue;
      const command = token[1]!;
      if (ctx.uncertain(command)) return null;
      if (!ctx.definitions.has(command)) continue;
      const helper = ctx.definitions.get(command);
      if (!helper?.args) return null;
      const args = argumentsAt(body, token.index + token[0].length, helper.args);
      if (
        !args ||
        args.some((a, i) => !/^#[1-9]$/u.test(a.value) || (i > 0 && a.value <= args[i - 1]!.value))
      )
        return null;
      const inner = expand(command);
      if (!inner || /\\#|##/u.test(inner)) return null;
      const replacement = inner.replace(/#([1-9])/gu, (_, i: string) => args[Number(i) - 1]!.value);
      const cursor = at;
      at = args.at(-1)!.end;
      if (/\\[a-zA-Z@]+$/u.test(replacement) && /^[a-zA-Z@\s]/u.test(body.slice(at))) return null;
      out += body.slice(cursor, token.index) + replacement;
    }
    stack.delete(key);
    return out + body.slice(at);
  }
  const definition = ctx.definitions.get(name);
  const body = definition && expand(name);
  return definition && body ? { ...definition, body, short } : null;
}

// Peel only complete groups and wrappers. Inner declarations take precedence;
// no field is allowed to consume a sibling's syntax or fixed text.
function styledParameter(source: string, index: number): Style | null {
  let rest = source.trim();
  const style: Style = {};
  for (let depth = 0; depth < 16; depth++) {
    if (rest === "#" + index) return style;
    const group = arg(rest, 0);
    if (group && group.end === rest.length) {
      rest = group.value.trim();
      continue;
    }
    const decl = latexContentDeclarations(rest);
    if (decl.from) {
      Object.assign(style, decl.style);
      rest = rest.slice(decl.from).trim();
      continue;
    }
    const command = /^\\(textbf|textit|textsf|textrm|texttt|textcolor)\b/u.exec(rest);
    if (!command) return null;
    style.short = true;
    const color = command[1] === "textcolor" ? arg(rest, command[0].length) : null;
    if (command[1] === "textcolor" && !color) return null;
    const content = arg(rest, color?.end ?? command[0].length);
    if (!content || content.end !== rest.length) return null;
    if (color) style.color = color.value;
    else if (command[1] === "textbf") style.weight = 700;
    else if (command[1] === "textit") style.fontStyle = "italic";
    else
      Object.assign(style, latexContentDeclarations("\\" + command[1]!.slice(4) + "family").style);
    rest = content.value.trim();
  }
  return null;
}

// A declaration inside a complete local group cannot change following text.
// Keep the grouped invocation atomic, even when its styling has no inline preview.
export function scopedTextTemplate(name: string, ctx: Context): { preview: string | null } | null {
  const def = layoutDefinition(name, ctx);
  if (def?.args !== 1 || /\\(?:par|setlength|centering|noindent)\b/u.test(def.body)) return null;
  const group = arg(def.body, 0);
  if (!group || group.end !== def.body.length) return null;
  const style = styledParameter(group.value, 1);
  if (!style) return null;
  let preview = "#1";
  if (style.weight === 700) preview = "\\textbf{" + preview + "}";
  if (style.fontStyle === "italic") preview = "\\textit{" + preview + "}";
  if (style.color && latexColorCss(String(style.color), ctx.colors))
    preview = "\\textcolor{" + style.color + "}{" + preview + "}";
  if (
    Object.keys(style).some((k) => !["weight", "fontStyle", "color", "short"].includes(k)) ||
    preview === "#1"
  )
    return { preview: null };
  return { preview };
}

function blocks(body: string, args: LatexSourceArgument[]): Template | null {
  if (!/\\par\b/u.test(body)) return null;
  let rest = body
    .replace(/^\\pdfbookmark(?:\[\d+\])?\{#[1-9]\}\{(?:[\w:-]|\\thepage)+\}/u, "")
    .trim();
  const fields: Template["fields"] = [];
  for (const [index, range] of args.entries()) {
    const group = arg(rest, 0);
    const internal = group && /\\par\s*$/u.test(group.value);
    const boundary = internal
      ? null
      : latexSourceCommands(rest).find((c) => !c.depth && c.name === "par");
    if (!internal && !boundary && index + 1 < args.length) return null;
    const value = internal ? group.value.replace(/\\par\s*$/u, "") : rest.slice(0, boundary?.from);
    const style = styledParameter(value, index + 1);
    if (!style) return null;
    rest = rest.slice(internal ? group.end : (boundary?.to ?? rest.length)).trim();
    const gap = /^\\vspace\{([^{}]+)\}/u.exec(rest);
    if (gap) {
      const length = latexLayoutLength(gap[1]!);
      if (!length) return null;
      style.after = length;
      rest = rest.slice(gap[0].length).trim();
    }
    fields.push({ range, style });
  }
  return rest ? null : { layout: { kind: "macroLayout", role: "heading" }, fields };
}

function panels(body: string, args: LatexSourceArgument[]): Template | null {
  const content = body.replace(/^(?:\\par\b|\\noindent\b|\s)+/u, "").replace(/\\par\s*$/u, "");
  const box = /^\\colorbox\{([\w-]+)\}/u.exec(content);
  if (box) {
    const panel = arg(content, box[0].length);
    if (!panel || panel.end !== content.length) return null;
    const inner = panel.value
      .trim()
      .replace(
        /^\\begin\{minipage\}\{(?:\\linewidth|\\dimexpr\\linewidth-\d+\\fboxsep\\relax)\}([\s\S]*)\\end\{minipage\}$/u,
        "$1",
      )
      .replace(/^\s*\\RaggedRight\b\s*/u, "");
    const stack = blocks(inner, args);
    return stack
      ? {
          layout: { kind: "macroLayout", role: "callout", background: box[1]! },
          fields: stack.fields,
        }
      : null;
  }
  // Bibliographic entries have a marker, author, details and a linked title.
  // The URL is metadata; leave it under source ownership, never build a DOM href.
  if (args.length !== 5) return null;
  const first =
    /^(?:\\hypertarget\{[\w:-]*#1\}\{\}\\noindent)?\\begin\{minipage\}(?:\[t\])?\{([\d.]+\w+)\}/u.exec(
      content,
    );
  if (!first) return null;
  const split = content.indexOf("\\end{minipage}", first[0].length);
  if (split < 0) return null;
  const second =
    /^\\end\{minipage\}\\begin\{minipage\}(?:\[t\])?\{\\dimexpr\\linewidth-[\d.]+\w+\\relax\}(?:\\RaggedRight)?\\textbf\{#2\}\\enspace/u.exec(
      content.slice(split),
    );
  const info = second && arg(content, split + second[0].length);
  if (!info) return null;
  const link = /^\\par\\href\{#4\}\{#5\}\\end\{minipage\}\\par(?:\\vspace\{([^{}]+)\})?$/u.exec(
    content.slice(info.end),
  );
  if (!link) return null;
  const marker = styledParameter(content.slice(first[0].length, split), 1),
    details = styledParameter(info.value, 3);
  const width = latexLayoutLength(first[1]!),
    after = latexLayoutLength(link[1] ?? "0pt");
  if (!marker || !details || !width || !after) return null;
  return {
    layout: {
      kind: "macroLayout",
      role: "entry",
      after,
      tracks: width + " fit-content(60%) minmax(0,1fr)",
    },
    fields: [
      { range: args[0]!, style: marker },
      { range: args[1]!, style: { weight: 700, short: true } },
      { range: args[2]!, style: details },
      { range: args[4]!, style: { short: true } },
    ],
  };
}

function grid(source: string, name: string, start: number, ctx: Context): Template | null {
  const end = "\\end{" + name + "}";
  if (!source.endsWith(end) || source.length > 100000) return null;
  if (name === "tabular" || name === "tabularx") {
    const shape = latexTableSourceShape(source, ctx.columns);
    if (
      !shape ||
      shape.openingFrom !== 0 ||
      shape.endingTo !== source.length ||
      (shape.width && !/^\\(?:line|text|column)width$/u.test(shape.width))
    )
      return null;
    return gridRows(source, shape.from, shape.to, shape.columns, ctx, {
      kind: "macroLayout",
      role: "grid",
    });
  }
  let opening = "";
  for (const command of latexSourceCommands(ctx.preamble)) {
    if (command.name !== "newenvironment" && command.name !== "renewenvironment") continue;
    const key = arg(ctx.preamble, command.to);
    if (key?.value !== name) continue;
    if (opening || command.depth || !ctx.topLevel(command.from)) return null;
    const begin = arg(ctx.preamble, key.end);
    if (
      !begin ||
      begin.value.length > 4096 ||
      arg(ctx.preamble, begin.end)?.value.trim() !== "\\endtabularx\\endgroup"
    )
      return null;
    opening = begin.value.trim();
  }
  const prefix =
    /^\\begingroup\s*(?:\\fontsize\{([\d.]+)\}\{([\d.]+)\}\\selectfont)?(?:\\arrayrulecolor\{[\w-]+\}|\\renewcommand\{\\arraystretch\}\{[\d.]+\}|\\setlength\{\\extrarowheight\}\{[\d.]+pt\}|\s)*(?:\\rowcolors\{2\}\{([\w-]+)\}\{white\})?\\tabularx\{\\linewidth\}/u.exec(
      opening,
    );
  if (!prefix) return null;
  const spec = arg(opening, prefix[0].length);
  const columns = spec && latexTableColumns(spec.value, ctx.columns);
  if (!spec || !columns || columns.length < 2 || columns.length > 9) return null;
  const heading = /^\\rowcolor\{([\w-]+)\}(.+)\\\\$/u.exec(opening.slice(spec.end).trim());
  if (!heading) return null;
  const header = heading[2]!
    .split("&")
    .map((cell) => cell.trim().replace(/^\\color\{white\}\\bfseries\s*/u, ""));
  if (
    header.length !== columns.length ||
    header.some((cell) => !cell || /[\\{}%#$^_~]/u.test(cell))
  )
    return null;
  const points = Number(prefix[1]),
    baseline = Number(prefix[2]);
  return gridRows(
    source,
    start,
    source.length - end.length,
    columns,
    ctx,
    {
      kind: "macroLayout",
      role: "grid",
      header,
      background: heading[1]!,
      ...(points > 0 && points <= 100 && baseline > 0 && baseline <= 150
        ? { points, leading: baseline / points }
        : {}),
    },
    prefix[3],
  );
}

// Tables with declared rows have the same argument ownership whether the
// column spec comes from the document or a custom environment.
function gridRows(
  source: string,
  start: number,
  limit: number,
  columns: NonNullable<ReturnType<typeof latexTableColumns>>,
  ctx: Context,
  layout: Layout,
  stripe?: string,
): Template | null {
  if (columns.length < 2 || columns.length > 9) return null;
  const tracks: string[] = [];
  for (const column of columns) {
    if (["l", "c", "r", "X"].includes(column.kind)) tracks.push("minmax(0,1fr)");
    else {
      const width = latexLayoutLength(column.width);
      if (!width) return null;
      tracks.push("calc(" + width + " + 1em)");
    }
  }
  const fields: Template["fields"] = [];
  const rows = new Map<string, Style[]>();
  let at = start;
  while (at < limit) {
    const call = /^\s*\\([A-Za-z]+)\b/u.exec(source.slice(at, limit));
    if (!call) {
      if (source.slice(at, limit).trim()) return null;
      break;
    }
    const name = call[1]!;
    let styles = rows.get(name);
    if (!styles) {
      const row = layoutDefinition(name, ctx);
      if (
        row?.args !== columns.length ||
        row.body.length > 4096 ||
        !row.body.trimEnd().endsWith("\\\\")
      )
        return null;
      const cells = row.body
        .trimEnd()
        .slice(0, -2)
        .replace(/\\rule(?:\[-?[\d.]+pt\])?\{0pt\}\{[\d.]+pt\}$/u, "")
        .split("&");
      if (cells.length !== row.args) return null;
      styles = [];
      for (const [index, cell] of cells.entries()) {
        const style = styledParameter(cell, index + 1);
        if (!style) return null;
        if (row.short) style.short = true;
        styles.push({ alignment: columns[index]!.alignment, ...style });
      }
      rows.set(name, styles);
    }
    const args = argumentsAt(source, at + call[0].length, columns.length);
    if (!args || fields.length + args.length > 512) return null;
    for (const [index, range] of args.entries()) {
      const style = { ...styles[index]! };
      if (stripe && Math.floor(fields.length / columns.length) % 2 === 0) style.background = stripe;
      fields.push({ range, style });
      at = range.end;
    }
  }
  if (at > limit || !fields.length) return null;
  return { layout: { ...layout, tracks: tracks.join(" ") }, fields };
}

export function latexMacroLayout(source: string, ctx: Context): Template | null {
  const call = /^\\([A-Za-z]+)\b/u.exec(source);
  if (!call) return null;
  const env = /^\\begin\{([A-Za-z]+)\}/u.exec(source);
  let template: Template | null;
  if (env) template = grid(source, env[1]!, env[0].length, ctx);
  else {
    const definition = layoutDefinition(call[1]!, ctx);
    if (!definition || definition.args < 2 || definition.body.length > 4096) return null;
    const args = argumentsAt(source, call[0].length, definition.args);
    if (!args || source.slice(args.at(-1)!.end).trim()) return null;
    const body = definition.body.trim();
    template = blocks(body, args) ?? panels(body, args);
    if (definition.short) for (const field of template?.fields ?? []) field.style.short = true;
  }
  if (!template) return null;
  const colors = [
    template.layout.background,
    ...template.fields.map((field) => field.style.background),
    ...template.fields.map((field) => field.style.color),
  ];
  if (colors.some((color) => color && !latexColorCss(String(color), ctx.colors))) return null;
  return template;
}

// A class panel owns its placement options and metadata. Only literal
// titles and body arguments are editable, in source order.
// Each o consumes an optional setting, m a required setting, t a title and b a body.
const classPanels = [
  { classes: ["modernposter"], calls: { posterbox: "tb", doubleposterbox: "otbtb" } },
  { classes: ["baposter", "xebaposter"], calls: { headerbox: "tmb" } },
  { classes: ["tikzposter"], calls: { block: "otb", innerblock: "otb", note: "ob" } },
  {
    classes: ["ffslides"],
    calls: {
      normalpage: "ootb",
      dtext: "oob",
      ctext: "ommmb",
      btext: "oommmb",
      qi: "ob",
      qii: "b",
      qiii: "b",
      makesection: "ot",
      makesubsection: "ot",
    },
  },
  {
    classes: ["dinbrief"],
    calls: {
      Betreff: "t",
      Einrueckung: "b",
      opening: "b",
      closing: "b",
      Anlagen: "b",
      Verteiler: "b",
    },
  },
] satisfies { classes: string[]; calls: Record<string, string> }[];

export function latexClassPanel(source: string, loaded: ReadonlySet<string>) {
  const column = loaded.has("tikzposter")
    ? /^\\(subcolumn|column)\s*\{(?:0?\.\d+|1(?:\.0+)?)\}\s*/u.exec(source)
    : null;
  const prefix = column?.[0].length ?? 0;
  const name = /^\\([A-Za-z]+)(?![A-Za-z@])/u.exec(source.slice(prefix))?.[1];
  if (!name || (column && name !== "block")) return null;
  let signature: string | undefined;
  for (const group of classPanels) {
    const calls: Record<string, string | undefined> = group.calls;
    if (!Object.hasOwn(calls, name) || !group.classes.some((key) => loaded.has(key))) continue;
    if (signature) return null;
    signature = calls[name];
  }
  if (!signature) return null;
  let end = prefix + 1 + name.length;
  const template: Template = {
    layout: { kind: "macroLayout", role: "panel" },
    fields: [],
  };
  for (const slot of signature) {
    if (slot === "o") {
      end = arg(source, end, "[", "]")?.end ?? end;
      continue;
    }
    const range = arg(source, end);
    if (!range) return null;
    if (slot !== "m")
      template.fields.push({ range, style: slot === "t" ? { weight: 700, short: true } : {} });
    end = range.end;
  }
  return { name, column: column?.[1], end, template };
}
