import type { InkNode, InkRowPresentation } from "../display";
import { latexColorCss, latexDocumentColors } from "../latexColorBoxes";
import {
  mathBindings,
  writtenMathDefinitions,
  type DocumentMathMacro,
} from "../latexDocumentMacros";
import { latexSourceArgument, latexWithoutComments } from "../latexSourceSyntax";
import { expansionRange, projectMathExpansion, type MathExpansion } from "./inkMathExpansion";

type Macros = Readonly<Record<string, DocumentMathMacro>>;
type Call = { readonly from: number; readonly to: number };

/** Characters one call in the text may expand to, with every call inside it. */
export const PROSE_EXPANSION_LIMIT = 16_384;

// A note, a list or a display is counted from the source, where these stay hidden.
const COUNTED =
  /\\(?:(?:footnote|footnotemark|item|par|section|label)(?![A-Za-z@])|(?:begin|end)(?![A-Za-z@])(?!\s*\{(?:center|tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|em|(?:bf|md)series|(?:it|sl|up|sc)shape|(?:rm|sf|tt)family)\}))/u;
// Private names such as `\@setfontsize` are not the words their letters spell.
const PRIVATE = /(?:^|[^\\])(?:\\\\)*\\(?:@[A-Za-z]|[A-Za-z]+@)/u;

/** What the author wrote for a macro that prints running text, or undefined when it cannot. */
export function proseDefinition(macro: DocumentMathMacro): string | undefined {
  if (macro.optional || macro.quantity || macro.unit) return;
  const written = writtenMathDefinitions.get(macro) ?? macro.def;
  return COUNTED.test(written) || PRIVATE.test(written) ? undefined : written;
}

/** Whether a word without arguments ends in `\xspace`, itself or through the macro it ends in. */
function endsInXspace(definition: string, macros: Macros, depth = 0): boolean {
  const last = /\\([A-Za-z]+)(?:\{\})?\s*$/u.exec(definition)?.[1];
  if (!last || depth > 8) return false;
  if (!Object.hasOwn(macros, last)) return last === "xspace";
  return !macros[last]!.args && endsInXspace(macros[last]!.def, macros, depth + 1);
}

// The tokens xspace.sty prints no space before, and the end of the group or text.
const NO_SPACE_BEFORE =
  /^(?:$|[{}~.!,:;?/')\r\n-]|\\(?:[/ ]|(?:bgroup|egroup|space|xspace|footnote|footnotemark)(?![A-Za-z]))|%)/u;

/**
 * Where a word without arguments ends. TeX drops the spaces after a control word, so they
 * print only if `\xspace` puts one back, and then they stay in the author's text.
 */
export function proseWordEnd(
  source: string,
  cursor: number,
  end: number,
  definition: string,
  macros: Macros,
): { readonly to: number; readonly space: boolean } {
  if (source.startsWith("{}", cursor) && cursor + 2 <= end) return { to: cursor + 2, space: false };
  const rest = source.slice(cursor, end);
  const gap = /^[ \t]*(?:\r?\n(?![ \t]*(?:\r?\n|$))[ \t]*)?/u.exec(rest)![0].length;
  const spaced =
    endsInXspace(definition, macros) && !NO_SPACE_BEFORE.test(rest.slice(gap, gap + 20));
  return spaced ? { to: cursor, space: !gap } : { to: cursor + gap, space: false };
}

/**
 * Give the printed call its places in the source. An argument the definition prints once
 * stays editable where the author wrote it. The definition's own words belong to the call.
 */
export function projectProseExpansion(
  tree: InkNode,
  expansion: MathExpansion,
  call: Call,
  onDisplay: (before: InkNode, after: InkNode) => void,
): InkNode[] {
  const symbol = (text: string): InkNode => ({ kind: "symbol", prose: true, text, ...call });

  function run(node: Extract<InkNode, { kind: "run" }>): InkNode[] {
    const parts: InkNode[] = [];
    let at = node.from;
    const printed = (to: number) => {
      if (at < to) parts.push(symbol(node.text.slice(at - node.from, to - node.from)));
      at = Math.max(at, to);
    };
    for (const segment of expansion.segments) {
      const from = Math.max(node.from, segment.start);
      const to = Math.min(node.to, segment.end);
      // An empty argument still has a place to write in.
      if (from > to || (from === to && segment.start !== segment.end && node.text)) continue;
      printed(from);
      const start = segment.from + from - segment.start;
      parts.push({
        ...node,
        text: node.text.slice(from - node.from, to - node.from),
        from: start,
        to: start + to - from,
      });
      at = to;
      if (!node.text) break;
    }
    printed(node.to);
    return parts;
  }

  function visit(node: InkNode): InkNode[] {
    if (node.kind === "run" && !node.math) return run(node);
    if (node.kind === "symbol") {
      const own = expansionRange(expansion, node.from, node.to);
      return own || node.text ? [{ ...node, ...(own ?? call) }] : [];
    }
    if (node.kind === "row" && node.presentation !== "math" && node.presentation !== "display") {
      const items = node.items.flatMap(visit);
      return items.length ? [{ ...node, items }] : [];
    }
    const formula = projectMathExpansion(node, expansion, call);
    onDisplay(node, formula);
    return [formula];
  }

  return visit(tree);
}

/** Whether the nodes print anything, or hold text of the author's. */
export function printsProse(nodes: readonly InkNode[]): boolean {
  return nodes.some((node) => {
    if (node.kind === "symbol") return !!node.text.trim();
    if (node.kind === "row") return printsProse(node.items);
    return true;
  });
}

/** What prose needs to know to tell the document's commands from the ones it can read itself. */
export interface ProseCommands {
  readonly macros: Macros;
  readonly colors: Readonly<Record<string, string>>;
  readonly fontScales: Readonly<Record<string, number>>;
  readonly fontSizePt: number;
  /** Whether the document gives this name, a word or one character, a meaning of its own. */
  own(name: string): boolean;
  /** The command a name only stands for, when the document leaves that command alone. */
  standsFor(name: string): string | undefined;
}

const DEFINER =
  /^(?:(?:re)?newcommand|providecommand|DeclareRobustCommand|[gex]?def|let|(?:New|Renew|Provide|Declare)(?:Expandable)?DocumentCommand)$/u;

/** The names `\let` copies from LaTeX, and the accents and other characters the preamble redefines. */
function preambleCopies(preamble: string) {
  const source = latexWithoutComments(preamble);
  const copied = new Map<string, string>();
  const characters = new Set<string>();
  const defined = new Set<string>();
  let depth = 0,
    conditional = 0;
  const token = /\\([A-Za-z@]+|[^])|[{}]/gu;
  for (let match; (match = token.exec(source));) {
    const command = match[1];
    if (!command) depth += match[0] === "{" ? 1 : -1;
    else if (command === "fi") conditional = Math.max(0, conditional - 1);
    else if (command.startsWith("if") && command !== "iff") conditional++;
    if (!command || depth || (command !== "newif" && !DEFINER.test(command))) continue;
    const named = /^\s*\*?\s*\{?\s*\\([A-Za-z@]+|\S)/u.exec(source.slice(token.lastIndex));
    if (!named) continue;
    token.lastIndex += named[0].length;
    const name = named[1]!;
    if (!/^[A-Za-z]/u.test(name)) {
      if (name.length === 1) characters.add(name);
      continue;
    }
    // A copy keeps what its target meant here, whatever the document does to it later.
    const from = copied.get(name);
    copied.delete(name);
    if (command === "let") {
      const copy = /^\s*=?\s*\\([A-Za-z]+)(?![A-Za-z@])/u.exec(source.slice(token.lastIndex));
      if (copy) {
        token.lastIndex += copy[0].length;
        const target = copy[1]!;
        const meaning =
          target === name ? from : (copied.get(target) ?? (defined.has(target) ? "" : target));
        if (meaning && !conditional) copied.set(name, meaning);
      }
    }
    defined.add(name);
  }
  return { copied, characters };
}
let lastCopies: ({ preamble: string } & ReturnType<typeof preambleCopies>) | undefined;

/** Reads the document's own commands once for all the prose that shares a preamble. */
export function proseCommands(
  preamble: string,
  math: { readonly macros: Macros; readonly unsupported: readonly string[] } | undefined,
  page: Pick<ProseCommands, "colors" | "fontScales" | "fontSizePt">,
): ProseCommands {
  if (lastCopies?.preamble !== preamble) lastCopies = { preamble, ...preambleCopies(preamble) };
  const { copied, characters } = lastCopies;
  const macros = math?.macros ?? {};
  const unread = mathBindings(macros)?.unread;
  const own = (name: string) =>
    Object.hasOwn(macros, name) ||
    (unread?.has(name) ?? !!math?.unsupported.includes(name)) ||
    characters.has(name);
  const standsFor = (name: string, depth = 0): string | undefined => {
    if (!own(name)) return name;
    if (!Object.hasOwn(macros, name)) return copied.get(name);
    const macro = macros[name]!;
    const target = !macro.args && /^\s*\\([A-Za-z]+)\s*$/u.exec(proseDefinition(macro) ?? "")?.[1];
    return target && depth < 8 ? standsFor(target, depth + 1) : undefined;
  };
  return { ...page, macros, own, standsFor: (name) => standsFor(name) };
}

/** What a run of font, size and color switches does to the words after it. */
export interface ProseStyle {
  /** From the outermost in. */
  readonly marks: readonly InkRowPresentation[];
  readonly color?: string | undefined;
  readonly scale?: number | undefined;
}

/** The color of `\color{…}` or `\color[model]{…}`, when the page can show it. */
function switchColor(value: string, model: string | undefined, colors: ProseCommands["colors"]) {
  if (model) return latexDocumentColors(`\\definecolor{c}{${model}}{${value}}`).c;
  return latexColorCss(value, colors)?.replace(
    /var\(--scient-color-([A-Za-z0-9-]+)\)/gu,
    (_match, name: string) => colors[name]!,
  );
}

/**
 * Read the switches at `from`, through the macros that stand for them, up to the first thing
 * that is none. `lenient` passes over a color the page cannot show. `limit` counts commands.
 */
export function readProseSwitches(
  source: string,
  from: number,
  to: number,
  commands: ProseCommands,
  { lenient = false, limit = Infinity } = {},
): { readonly style: ProseStyle; readonly end: number; readonly found: boolean } {
  let state = {
    bold: false,
    italic: false,
    family: undefined as "sans" | "code" | "serif" | undefined,
    color: undefined as string | undefined,
    scale: undefined as number | undefined,
    found: false,
  };
  const set = (change: Partial<typeof state>) => {
    state = { ...state, ...change, found: true };
  };
  const plain = { bold: false, italic: false } as const;

  function scan(text: string, at: number, end: number, depth: number): number {
    for (let count = 0; count < limit || depth; count++) {
      while (at < end && /\s/u.test(text[at]!)) at++;
      const written = /^\\([A-Za-z]+)(?![A-Za-z@])/u.exec(text.slice(at, Math.min(end, at + 64)));
      if (!written) return at;
      const after = at + written[0].length;
      const name = commands.standsFor(written[1]!);
      if (!name) {
        const macro = Object.hasOwn(commands.macros, written[1]!)
          ? commands.macros[written[1]!]!
          : undefined;
        const definition = macro && !macro.args ? proseDefinition(macro) : undefined;
        const before = state;
        state = { ...state, found: false };
        if (
          definition === undefined ||
          depth > 8 ||
          scan(definition, 0, definition.length, depth + 1) < definition.length ||
          !state.found
        ) {
          state = before;
          return at;
        }
        at = after;
        continue;
      }
      let next = after;
      if (name === "bfseries") set({ bold: true });
      else if (name === "mdseries") set({ bold: false });
      else if (name === "itshape" || name === "slshape" || name === "em") set({ italic: true });
      else if (name === "upshape") set({ italic: false, family: state.family ?? "serif" });
      else if (name === "scshape") set({ italic: false });
      else if (name === "sffamily") set({ family: "sans" });
      else if (name === "ttfamily") set({ family: "code" });
      else if (name === "rmfamily") set({ family: "serif" });
      // The two-letter switches start again from the normal font.
      else if (name === "normalfont" || name === "rm") set({ ...plain, family: "serif" });
      else if (name === "bf") set({ ...plain, family: undefined, bold: true });
      else if (name === "it" || name === "sl") set({ ...plain, family: undefined, italic: true });
      else if (name === "sf") set({ ...plain, family: "sans" });
      else if (name === "tt") set({ ...plain, family: "code" });
      else if (name === "sc") set({ ...plain, family: undefined });
      else if (Object.hasOwn(commands.fontScales, name)) set({ scale: commands.fontScales[name] });
      else if (name === "fontsize") {
        // The whole size declaration, with the separator after it, stays outside the run.
        const size =
          /^\s*\{\s*(\d+(?:\.\d+)?)(?:pt)?\s*\}\s*\{\s*\d+(?:\.\d+)?(?:pt)?\s*\}\s*\\selectfont(?![A-Za-z])/u.exec(
            text.slice(after, end),
          );
        if (!size || !(Number(size[1]) > 0)) return at;
        set({ scale: Number(size[1]) / commands.fontSizePt });
        next += size[0].length;
      } else if (name === "normalcolor") set({ color: commands.colors.black });
      else if (name === "color") {
        const model = latexSourceArgument(text, after, "[", "]");
        const value = latexSourceArgument(text, model?.end ?? after);
        if (!value || value.end > end) return at;
        const color = switchColor(value.value, model?.value, commands.colors);
        if (!color && (!lenient || depth)) return at;
        set({ color: color ?? state.color });
        next = value.end;
      } else if (!/^(?:leavevmode|protect|relax|ignorespaces|noindent)$/u.test(name)) return at;
      at = next;
    }
    return at;
  }

  const end = scan(source, from, to, 0);
  const { bold, italic, family, color, scale, found } = state;
  const marks: InkRowPresentation[] = [];
  if (bold) marks.push("bold");
  if (italic) marks.push("italic");
  if (family && (family !== "serif" || !marks.length)) marks.push(family);
  return { style: { marks, color, scale }, end, found };
}

/** Put a style around what it applies to. */
export function styledProse({ marks, color, scale }: ProseStyle, body: InkNode): InkNode {
  if (!marks.length && !color && scale === undefined) return body;
  let inner = body;
  for (const presentation of marks.slice(1).toReversed())
    inner = { kind: "row", presentation, items: [inner] };
  return {
    kind: "row",
    ...(marks.length ? { presentation: marks[0]! } : {}),
    ...(color ? { color } : {}),
    ...(scale !== undefined ? { scale } : {}),
    items: [inner],
  };
}

/**
 * The switches a call leaves on for the words after it, or undefined when it leaves none that
 * show. `scoped` is false in running text, where black only ends the call's own color.
 */
export function openProseStyle(
  { text, segments }: MathExpansion,
  commands: ProseCommands,
  scoped: boolean,
): ProseStyle | undefined {
  const token = /\\([A-Za-z]+|[^])|[{}]/gu;
  let depth = 0;
  for (let match; (match = token.exec(text));) {
    const name = match[1];
    if (!name) depth += match[0] === "{" ? 1 : -1;
    else if (name === "begingroup" || name === "bgroup") depth++;
    else if (name === "endgroup" || name === "egroup") depth--;
    if (!name || depth || !/^[A-Za-z]/u.test(name)) continue;
    const { style, end, found } = readProseSwitches(text, match.index, text.length, commands);
    if (!found || end < text.length) continue;
    // An empty argument after the switches is a place to write in, so they have their words.
    if (segments.some(({ start }) => start === text.length)) return;
    const shows =
      (!!style.color && (scoped || style.color !== commands.colors.black)) ||
      (style.scale !== undefined && style.scale !== 1) ||
      style.marks.some((mark) => mark !== "serif");
    return shows ? style : undefined;
  }
  return;
}

const ARGUMENT = "\ue000";
// What these take is a key, a file or a length, or never reaches the page.
const NOT_PRINTED =
  /ref|cite|label|index|gls|phantom|graphic|input|include|space|counter|length|style|bib|^(?:ac|ding$|symbol$|color$)/iu;
const SILENT =
  /^(?:set(?:hl|ul|st)color|setul|selectlanguage|relax|ignorespaces|ignorespacesafterend|unskip|strut|nobreak|allowbreak|null)$/u;
// Commands the prose reader knows, whose arguments it can judge better than this can.
const READ =
  /^(?:begin|end|begingroup|endgroup|bgroup|egroup|par|noindent|indent|leavevmode|protect|centering|ragged(?:right|left)|[hv]space|(?:small|med|big)skip|text[a-z]{2}|textnormal|textcolor|textsuperscript|textsubscript|emph|underline|sout|mbox|text|fbox|href|alert|structure|fontsize|selectfont|normalfont|normalcolor|bf|it|sl|sf|tt|rm|sc|em|(?:bf|md)series|(?:it|sl|up|sc)shape|(?:rm|sf|tt)family)$/u;

/**
 * The definition of a macro that prints its argument inside commands the page cannot draw,
 * with those commands left out. Undefined when one may print or hide something.
 */
function withoutUnreadCommands(
  source: string,
  commands: ProseCommands,
  depth = 0,
): string | undefined {
  let out = "",
    at = 0;
  while (at < source.length) {
    const ch = source[at]!;
    if (ch === "{") {
      const group = latexSourceArgument(source, at);
      const inner = group && withoutUnreadCommands(group.value, commands, depth);
      if (!group || inner === undefined || inner === null) return;
      out += "{" + inner + "}";
      at = group.end;
      continue;
    }
    if (source.startsWith("#1", at)) {
      out += ARGUMENT;
      at += 2;
      continue;
    }
    const word = /^\\([A-Za-z]+)\*?/u.exec(source.slice(at));
    if (!word) {
      const step = ch === "\\" ? 2 : 1;
      out += source.slice(at, at + step);
      at += step;
      continue;
    }
    const name = word[1]!;
    const after = at + word[0].length;
    const macro = Object.hasOwn(commands.macros, name) ? commands.macros[name]! : undefined;
    if (name === "color" && !macro) {
      const model = latexSourceArgument(source, after, "[", "]");
      const value = latexSourceArgument(source, model?.end ?? after);
      if (!value || value.value.includes("#1")) return;
      if (switchColor(value.value, model?.value, commands.colors))
        out += source.slice(at, value.end);
      at = value.end;
      continue;
    }
    const known = READ.test(name) || Object.hasOwn(commands.fontScales, name);
    if (known && !commands.own(name)) {
      out += word[0];
      at = after;
      continue;
    }
    let to = after;
    for (let option; (option = latexSourceArgument(source, to, "[", "]")); to = option.end)
      if (option.value.includes("#1")) return;
    const groups = [];
    for (let group; (group = latexSourceArgument(source, to)); to = group.end) groups.push(group);
    const holder = groups.findIndex(({ value }) => value.includes("#1"));
    if (holder < 0) {
      if (commands.own(name) || !SILENT.test(name)) return;
      at = to;
      continue;
    }
    // An argument with another after it is a setting, such as a color or a language.
    const inner =
      holder === groups.length - 1
        ? withoutUnreadCommands(groups[holder]!.value, commands, depth)
        : undefined;
    if (inner === undefined) return;
    if (commands.own(name)) {
      if (macro?.args !== 1 || macro.optional || groups.length > 1 || depth > 8) return;
      const written = writtenMathDefinitions.get(macro) ?? macro.def;
      const wrapper = withoutUnreadCommands(written, commands, depth + 1);
      if (wrapper?.split(ARGUMENT).length !== 2) return;
      out += "{" + wrapper.replace(ARGUMENT, () => inner) + "}";
    } else {
      if (NOT_PRINTED.test(name)) return;
      out += "{" + inner + "}";
    }
    at = to;
  }
  return out;
}

/** What surrounds the argument a macro prints once, in commands prose can read. */
export function proseWrapper(
  macro: DocumentMathMacro,
  commands: ProseCommands,
): string | undefined {
  if (macro.args !== 1 || macro.optional || macro.quantity || macro.unit) return;
  const written = writtenMathDefinitions.get(macro) ?? macro.def;
  const wrapper = PRIVATE.test(written) ? undefined : withoutUnreadCommands(written, commands);
  return wrapper?.split(ARGUMENT).length === 2 ? wrapper : undefined;
}

/** Put the author's words in their wrapper. Undefined when it prints words of its own. */
export function fillProseWrapper(wrapper: InkNode, body: InkNode): InkNode | undefined {
  let filled = false;
  function visit(node: InkNode): InkNode[] | undefined {
    if (node.kind === "run" && !node.math && node.text.trim() === ARGUMENT) {
      filled = true;
      return [body];
    }
    if (node.kind === "run" || node.kind === "symbol") return node.text.trim() ? undefined : [];
    if (node.kind !== "row") return;
    const items: InkNode[] = [];
    for (const item of node.items) {
      const inner = visit(item);
      if (!inner) return;
      items.push(...inner);
    }
    return items.length ? [{ ...node, items }] : [];
  }
  const nodes = visit(wrapper);
  return filled ? nodes?.[0] : undefined;
}
