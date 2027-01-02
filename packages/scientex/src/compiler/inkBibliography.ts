import type { InkNode, InkRowPresentation } from "../display";
import { withoutMathNames } from "../latexDocumentMacros";
import { latexSourceArgument, latexSourceCommands, maskLatexSource } from "../latexSourceSyntax";
import {
  latexClassOptions,
  maskAddresses,
  maskedAddressCharacter,
  unmaskAddresses,
} from "./bibliography";
import { type BlockState, registerCell, unsafe, withTypedSpaces } from "./inkFields";
import { parseMath, scoped } from "./inkParse";
import { type InkContext, inkProse } from "./inkProse";
import { proseWordEnd } from "./inkProseExpansion";
import { slideMathOptions } from "./inkSlideMath";
import { plainInlineText } from "./inline";
import type { BibliographyEntry } from "./rich";
import { isBalancedLatexSlice } from "./syntax";
import { textAccent } from "./tokens";

const CHIP = "\u2b1a";

// Commands of LaTeX itself that the prose reader leaves to its caller. A page break or a
// vertical-fill declaration prints no text of its own.
const KERNEL_TEXT: Readonly<Record<string, string>> = {
  lq: "\u2018",
  rq: "\u2019",
  texttimes: "\u00d7",
  textpm: "\u00b1",
  textmu: "\u00b5",
  textrightarrow: "\u2192",
  textleftarrow: "\u2190",
  textasciimacron: "\u00af",
  newpage: "",
  clearpage: "",
  raggedbottom: "",
  flushbottom: "",
};

// Journal names the astronomy classes define alike. Names they abbreviate differently from
// one release to the next, such as \apjl, \aapr and \prl, stay visible as source.
const ASTRONOMY_JOURNALS: Readonly<Record<string, string>> = {
  aj: "AJ",
  araa: "ARA&A",
  apj: "ApJ",
  apjs: "ApJS",
  apss: "Ap&SS",
  aap: "A&A",
  aaps: "A&AS",
  mnras: "MNRAS",
  nat: "Nature",
  pasj: "PASJ",
  pasp: "PASP",
};

// From iopart.cls, which sets each in italics and ends it with a space.
const IOP_JOURNALS: Readonly<Record<string, string>> = {
  AP: "Ann. Phys., Lpz.",
  APNY: "Ann. Phys., NY",
  CQG: "Class. Quantum Grav.",
  EPL: "EPL",
  etal: "et al",
  JCP: "J. Chem. Phys.",
  JMP: "J. Math. Phys.",
  JOB: "J. Opt. B: Quantum Semiclass. Opt.",
  JOSA: "J. Opt. Soc. Am.",
  JPA: "J. Phys. A: Math. Gen.",
  JPB: "J. Phys. B: At. Mol. Phys.",
  JPC: "J. Phys. C: Solid State Phys.",
  NC: "Nuovo Cimento",
  NJP: "New J. Phys.",
  NP: "Nucl. Phys.",
  PL: "Phys. Lett.",
  PR: "Phys. Rev.",
  PRL: "Phys. Rev. Lett.",
  PRS: "Proc. R. Soc.",
  RMP: "Rev. Mod. Phys.",
  ZP: "Z. Phys.",
};

interface ClassText {
  readonly names: Readonly<Record<string, string>>;
  readonly italic?: true;
}

function classText(context: InkContext): ClassText {
  const { name } = latexClassOptions(context.setup?.math.packages.preamble ?? "");
  if (/^(?:aastex(?:6\d*|7\d*)?|aa|mn2e|mnras|emulateapj|raa)$/u.test(name))
    return { names: ASTRONOMY_JOURNALS };
  return name === "iopart" ? { names: IOP_JOURNALS, italic: true } : { names: {} };
}

/** The marks around a number when the preamble redefines them, as `\renewcommand{\@biblabel}[1]{#1.}`. */
function labelMarks(preamble: string): readonly [string, string] {
  const definition =
    /\\(?:(?:re)?newcommand\*?\s*\{?\s*\\@biblabel\s*\}?\s*\[1\]|def\s*\\@biblabel\s*#1)\s*\{(?:\\quad(?![A-Za-z@])\s*)?([^\\{}#$%&_^~]*)#1([^\\{}#$%&_^~]*)\}/u.exec(
      preamble,
    );
  return definition ? [definition[1]!, definition[2]!] : ["[", "]"];
}

// Font declarations outside any group hold for the rest of the list, so they carry from one
// entry to the next.
interface ListFont {
  readonly bold: boolean;
  readonly italic: boolean;
}
const PLAIN: ListFont = { bold: false, italic: false };
const FONT_DECLARATIONS: Readonly<Record<string, (font: ListFont) => ListFont>> = {
  rm: () => PLAIN,
  normalfont: () => PLAIN,
  it: () => ({ bold: false, italic: true }),
  sl: () => ({ bold: false, italic: true }),
  bf: () => ({ bold: true, italic: false }),
  em: (font) => ({ ...font, italic: !font.italic }),
  itshape: (font) => ({ ...font, italic: true }),
  slshape: (font) => ({ ...font, italic: true }),
  upshape: (font) => ({ ...font, italic: false }),
  bfseries: (font) => ({ ...font, bold: true }),
  mdseries: (font) => ({ ...font, bold: false }),
};

function withFont(font: ListFont, items: InkNode[]): InkNode[] {
  if (font.italic) items = [{ kind: "row", presentation: "italic", items }];
  return font.bold ? [{ kind: "row", presentation: "bold", items }] : items;
}

interface EntryPart {
  readonly from: number;
  readonly to: number;
  readonly font: ListFont;
  /** An accent over more than one letter: its print depends on the font encoding. */
  readonly protected?: true;
}

/** Splits an entry at the font declarations outside its groups and formulas. */
function entryParts(text: string, context: InkContext, initial: ListFont) {
  const syntax = maskLatexSource(text);
  const token = /\\(?:([A-Za-z@]+)|[^])|[{}$]/gu;
  const parts: EntryPart[] = [];
  let font = initial,
    from = 0,
    depth = 0,
    math = false;
  const split = (to: number, next: number) => {
    if (to > from) parts.push({ from, to, font });
    from = token.lastIndex = next;
  };
  for (let match; (match = token.exec(syntax));) {
    const [value, name] = match;
    if (value === "{") depth++;
    else if (value === "}") depth--;
    else if (value === "$" || /^\\[()]$/u.test(value))
      math = value === "$" ? !math : value === "\\(";
    else if (depth || math) continue;
    else if (name && Object.hasOwn(FONT_DECLARATIONS, name) && !ownCommand(context, name)) {
      // TeX drops the space after the name. A character typed before it would extend the name.
      const space = /^[\t ]*(?:\r?\n[\t ]*)?/u.exec(syntax.slice(token.lastIndex))![0];
      split(match.index, token.lastIndex + space.length);
      font = FONT_DECLARATIONS[name]!(font);
    } else if (/^\\['"`^~=.]$/u.test(value) && !textAccent(syntax.slice(match.index))) {
      const group = latexSourceArgument(syntax, token.lastIndex);
      const end =
        group?.end ??
        token.lastIndex +
          (/^\s*(?:\\(?:[A-Za-z]+|[^])|[^\\{}$])/u.exec(syntax.slice(token.lastIndex))?.[0]
            .length ?? 0);
      split(match.index, end);
      parts.push({ from: match.index, to: end, font, protected: true });
    }
  }
  if (from < text.length || !parts.length) parts.push({ from, to: text.length, font });
  return { parts, font, balanced: depth === 0 && !math };
}

/** Whether the document gives a command a meaning of its own. */
function ownCommand(context: InkContext, name: string) {
  const math = context.setup?.math;
  return !!math && (Object.hasOwn(math.macros, name) || math.unsupported.includes(name));
}

const MARKS: Readonly<Record<string, InkRowPresentation | undefined>> = {
  textit: "italic",
  emph: "italic",
  textsl: "italic",
  it: "italic",
  itshape: "italic",
  em: "italic",
  sl: "italic",
  textbf: "bold",
  bf: "bold",
  bfseries: "bold",
  texttt: "code",
  tt: "code",
  ttfamily: "code",
  textsf: "sans",
  sf: "sans",
  sffamily: "sans",
  // The macro reader rewrites an old font switch into its math equivalent.
  mathit: "italic",
  mathbf: "bold",
  mathtt: "code",
  mathsf: "sans",
};

/** What a one-argument macro prints around its argument, or null when that is not plain text. */
function printedFrame(definition: string) {
  const presentations: InkRowPresentation[] = [];
  let body = definition.trim();
  for (;;) {
    const wrapper =
      /^\\(textit|emph|textsl|textbf|texttt|textsf|textrm|textnormal|mbox|math(?:it|bf|tt|sf|rm))\s*\{([^]*)\}$/u.exec(
        body,
      ) ??
      /^\{()([^]*)\}$/u.exec(body) ??
      /^\\(rm|rmfamily|it|itshape|em|sl|bf|bfseries|tt|ttfamily|sf|sffamily)(?![A-Za-z@])\s*([^]*)$/u.exec(
        body,
      );
    const link =
      /^\\href\s*\{[^{}]*\}\s*\{([^]*)\}$/u.exec(body) ?? /^\\url\s*\{(\s*#1\s*)\}$/u.exec(body);
    const inner = link?.[1] ?? wrapper?.[2];
    if (inner === undefined || !isBalancedLatexSlice(inner)) break;
    const presentation = link ? "link" : MARKS[wrapper![1]!];
    if (presentation) presentations.push(presentation);
    body = inner.trim();
  }
  return /[\\{}$%&_^]/u.test(body) ? null : { body: body.replace(/~/gu, "\u00a0"), presentations };
}

const symbol = (text: string, from: number, to: number, chip = false): InkNode => ({
  kind: "symbol",
  prose: true,
  text,
  from,
  to,
  ...(chip ? { chip: true } : {}),
});

const chipText = (source: string) => `${CHIP} ${source.replace(/\s+/gu, " ").trim()}`.trim();

/**
 * Reads one entry's text. Everything printed keeps its place in the source. A command whose
 * print is not known stays visible as source, and only that command is protected.
 */
class EntryReader {
  private readonly value: string;
  private readonly text: string;
  private readonly context: InkContext;
  private readonly classText: ClassText;
  /** The document's macros, including those hidden from the prose reader. */
  private readonly macros: NonNullable<InkContext["setup"]>["math"]["macros"];
  /** Where the last command's name ends, past the spaces TeX drops after it. */
  private wordEnd = 0;
  opaque = false;
  unresolved = false;

  constructor(value: string, context: InkContext, names: ClassText) {
    this.value = value;
    this.text = maskAddresses(value);
    this.classText = names;
    this.context = context;
    // The prose reader shows a macro's argument without the words the macro adds to it.
    const math = context.setup?.math;
    const used = math
      ? latexSourceCommands(this.text.replace(/\$[^$]*\$/gu, "")).filter(
          ({ name }) =>
            Object.hasOwn(math.macros, name) &&
            (math.macros[name]!.args > 0 || math.macros[name]!.optional),
        )
      : [];
    if (math && used.length) {
      const names = new Set(used.map(({ name }) => name));
      this.context = {
        ...context,
        setup: {
          ...context.setup!,
          math: {
            ...math,
            macros: withoutMathNames(math.macros, names),
            unsupported: [...math.unsupported, ...names],
          },
        },
      };
    }
    this.macros = math?.macros ?? {};
  }

  read(font: ListFont): { tree: InkNode; font: ListFont } {
    const { parts, font: last, balanced } = entryParts(this.text, this.context, font);
    if (!balanced) return { tree: this.protect(0, this.value.length), font };
    return {
      tree: {
        kind: "row",
        items: parts.flatMap((part) =>
          withFont(part.font, [
            part.protected ? this.protect(part.from, part.to) : this.prose(part.from, part.to),
          ]),
        ),
      },
      font: last,
    };
  }

  /** A piece that stays as written, with its source in view. */
  protect(from: number, to: number): InkNode {
    this.opaque = true;
    return symbol(chipText(this.value.slice(from, to)), from, to, true);
  }

  private prose(from: number, to: number): InkNode {
    const tree = inkProse(this.text, this.context, from, to, 0, false, {
      allowProtectedChips: true,
      onProtectedChip: (kind) => {
        if (kind === "reference") this.unresolved = true;
      },
    });
    return tree ? this.print(tree) : this.protect(from, to);
  }

  private print(node: InkNode): InkNode {
    if (node.kind === "row") {
      if (node.presentation !== "math" && node.presentation !== "display")
        return { ...node, items: node.items.flatMap((item) => this.leaf(item)) };
      this.nameChips(node);
      return node;
    }
    const leaves = this.leaf(node);
    return leaves.length === 1 ? leaves[0]! : { kind: "row", items: leaves };
  }

  /** Names each command a formula could not draw, in place: the nodes carry selection scopes. */
  private nameChips(node: InkNode): void {
    switch (node.kind) {
      case "symbol":
        if (!node.chip) return;
        this.opaque = true;
        node.text = chipText(this.value.slice(node.from, node.to));
        return;
      case "row":
        node.items.forEach((item) => this.nameChips(item));
        if (node.annotation) this.nameChips(node.annotation);
        return;
      case "grid":
        node.rows.flat().forEach((item) => this.nameChips(item));
        return;
      case "frac":
        this.nameChips(node.top);
        this.nameChips(node.bottom);
        return;
      case "root":
        this.nameChips(node.body);
        if (node.index) this.nameChips(node.index);
        return;
      case "script":
        for (const part of [node.base, node.sub, node.sup]) if (part) this.nameChips(part);
    }
  }

  private leaf(node: InkNode): InkNode[] {
    if ((node.kind === "run" || node.kind === "symbol") && node.from < this.wordEnd) {
      if (node.to <= this.wordEnd) return [];
      if (node.kind === "run")
        node = { ...node, text: node.text.slice(this.wordEnd - node.from), from: this.wordEnd };
    }
    if (node.kind === "run") return node.math ? [node] : this.run(node);
    if (node.kind !== "symbol") return [this.print(node)];
    if (!node.chip) return [{ ...node, text: this.unmask(node.text) }];
    if (node.text.startsWith(CHIP)) return this.command(node.from, node.to);
    this.opaque = true;
    return [{ ...node, text: this.unmask(node.text) }];
  }

  private unmask(text: string) {
    return this.text === this.value ? text : unmaskAddresses(text);
  }

  /** An address keeps its special characters. They are fixed, and the text between is editable. */
  private run(node: Extract<InkNode, { kind: "run" }>): InkNode[] {
    const items: InkNode[] = [];
    let from = 0;
    const literal = (to: number) => {
      if (to > from || !items.length)
        items.push({
          ...node,
          text: node.text.slice(from, to),
          from: node.from + from,
          to: node.from + to,
        });
    };
    for (let at = 0; at < node.text.length; at++) {
      const ch = node.text[at]!;
      const address = this.text === this.value ? undefined : maskedAddressCharacter(ch);
      if (address === undefined && !unsafe.test(ch)) continue;
      literal(at);
      items.push(
        address === undefined
          ? this.protect(node.from + at, node.from + at + 1)
          : symbol(address, node.from + at, node.from + at + 1),
      );
      from = at + 1;
    }
    literal(node.text.length);
    return items;
  }

  /** Prints a command the prose reader left alone, where its definition is known. */
  private command(from: number, to: number): InkNode[] {
    const source = this.text.slice(from, to);
    const name = /^\\([A-Za-z]+)/u.exec(source)?.[1];
    if (!name) return [this.protect(from, to)];
    const end = from + name.length + 1;
    const own = ownCommand(this.context, name);
    if (own) return this.macro(name, from, end, to) ?? [this.protect(from, to)];
    if (name === "ensuremath") {
      const argument = latexSourceArgument(this.text, end);
      const math =
        argument &&
        argument.end <= to &&
        parseMath(
          this.text,
          argument.from,
          argument.to,
          this.context.setup?.math.macros ?? {},
          slideMathOptions(this.context),
        );
      if (!math) return [this.protect(from, to)];
      return [
        { kind: "row", presentation: "math", items: [scoped(math, from, argument.end)] },
        ...this.rest(argument.end, to),
      ];
    }
    const { names, italic } = this.classText;
    const journal = Object.hasOwn(names, name) ? names[name] : undefined;
    const text = journal ?? (Object.hasOwn(KERNEL_TEXT, name) ? KERNEL_TEXT[name] : undefined);
    if (text === undefined) return [this.protect(from, to)];
    const after = proseWordEnd(this.text, end, this.text.length, "", {}).to;
    this.wordEnd = after;
    if (journal === undefined || !italic)
      return [symbol(text, from, after), ...this.rest(after, to)];
    // The definition ends in a space. After `{}` the source may show one of its own.
    const space = /^(?:\s|$)/u.test(this.text.slice(after)) ? "" : " ";
    return [
      { kind: "row", presentation: "italic", items: [symbol(text + space, from, after)] },
      ...this.rest(after, to),
    ];
  }

  /** The prose reader takes a group after an unknown command for its argument. */
  private rest(from: number, to: number): InkNode[] {
    return from < to ? [this.prose(from, to)] : [];
  }

  private macro(name: string, from: number, at: number, to: number): InkNode[] | null {
    const macro = Object.hasOwn(this.macros, name) ? this.macros[name]! : undefined;
    if (!macro || !macro.args || macro.optional) return null;
    const frame = printedFrame(macro.def);
    if (!frame) return null;
    const values: NonNullable<ReturnType<typeof latexSourceArgument>>[] = [];
    let end = at;
    for (let index = 0; index < macro.args; index++) {
      const argument = latexSourceArgument(this.text, end);
      if (!argument || argument.end > to) return null;
      values.push(argument);
      end = argument.end;
    }
    let items: InkNode[];
    const around = frame.body.split("#1");
    if (macro.args === 1 && around.length === 2 && !around.join("").includes("#")) {
      const [before, after] = around as [string, string];
      const { from: start, to: stop } = values[0]!;
      items = [
        ...(before ? [symbol(before, from, start)] : []),
        this.prose(start, stop),
        ...(after ? [symbol(after, stop, end)] : []),
      ];
    } else {
      // Arguments can print out of source order, or twice, so the whole call is one object.
      let known = true;
      const text = frame.body.replace(/#(\d?)/gu, (_, digit: string) => {
        const value = values[Number(digit) - 1];
        const printed = value && plainInlineText(this.unmask(value.value));
        known &&= typeof printed === "string";
        return printed || "";
      });
      if (!known) return null;
      items = [symbol(text, from, end)];
    }
    for (const presentation of frame.presentations.toReversed())
      items = [{ kind: "row", presentation, items }];
    return [...items, ...this.rest(end, to)];
  }
}

export function readManualBibliography(
  state: BlockState,
  header: string | undefined,
  entries: readonly BibliographyEntry[] | undefined,
  from = 0,
): InkNode | null {
  if (!entries?.length || header === undefined || !state.source.startsWith(header, from))
    return null;
  const names = classText(state.context);
  const [open, close] = labelMarks(state.context.setup?.math.packages.preamble ?? "");
  const items: InkNode[] = [];
  const labels: string[] = [];
  let at = from + header.length;
  let font = PLAIN;
  for (const [index, entry] of entries.entries()) {
    if (
      !state.source.startsWith(entry.source, at) ||
      entry.source.slice(entry.bodyFrom, entry.bodyTo) !== entry.body
    )
      return null;
    const marker =
      entry.displayLabel && state.context.resolveLabel(entry.displayLabel, index).label;
    if (!marker) {
      // Its citations stay unresolved too, rather than taking a number LaTeX would not print.
      const label = latexSourceArgument(entry.source, "\\bibitem".length, "[", "]");
      labels.push(open + chipText(label?.value ?? "") + close);
      state.protect(at + (label?.open ?? 0), at + (label?.end ?? entry.bodyFrom));
    } else labels.push(open + marker + close);
    const range = withTypedSpaces(state, { from: at + entry.bodyFrom, to: at + entry.bodyTo });
    const value = state.source.slice(range.from, range.to);
    const reader = new EntryReader(value, state.context, names);
    const read = reader.read(font);
    font = read.font;
    let { tree } = read;
    const restore = state.mark();
    registerCell(state, tree, value, range.from, true);
    if (state.invalid) {
      restore();
      tree = reader.protect(0, value.length);
      registerCell(state, tree, value, range.from, true);
    }
    if (reader.opaque) state.protect(range.from, range.to);
    if (reader.unresolved) state.hasProtectedChip = true;
    items.push(tree);
    at += entry.source.length;
  }
  const end = "\\end{thebibliography}";
  if (state.source.slice(at, at + end.length) !== end) return null;
  state.rich = true;
  state.list = "ordered";
  state.listMarkers = { labels, style: "normal" };
  return { kind: "row", items };
}
