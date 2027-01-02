import {
  LATEX_BEAMER_ATOM,
  latexBeamerInlineAtom,
  LATEX_SOURCE_PIECE,
  latexInlineWrapper,
  latexInlineWrapperMark,
  latexEmptyWrapperNode,
  type LatexWrapperRuns,
} from "../latexBeamer";
import { type JSONContent } from "../nodes";
import { type InlineGroup, inlineGroup, inlineTextToken, textNode } from "./tokens";
import {
  latexSourceArgument,
  latexVerbatimArgumentEnd,
  maskLatexSource,
} from "../latexSourceSyntax";
import { latexGraphicsOptions } from "../latexGraphics";
import { inlineLatexLiteral, latexInlineLiteralLocked } from "../latexLiteral";
import { latexTextDeclarationAt, latexMarkNode, withLatexTextMark } from "../latexTextFormatting";
import { latexNoteSource } from "../latexNoteSource";
import {
  findDelimiter,
  closingBrace,
  hasLatexComment,
  trimSourceRange,
  type OptionalArgumentRange,
  optionalArgumentRange,
  requiredArgument,
} from "./syntax";
import {
  latexDocumentDefines,
  latexDocumentDefinition,
  latexDocumentNamesInForce,
} from "../latexBlockSwitches";
import { type LatexVisualSetup } from "./model";
import {
  preambleLiteralDefinitions,
  inertReplacement,
  layoutContext,
  signaturePackages,
  usesOpaqueName,
  containsMathDrawing,
} from "./macros";
import { type LatexBodyDefinition } from "../latexDocumentMacros";
import { scopedTextTemplate } from "../latexMacroLayouts";
import {
  latexCommandSignature,
  readLatexSignature,
  latexFillsOpenSlot,
} from "../latexCommandSignatures";
import { latexExamCommandSignature } from "../latexExamLists";
import { latexOwnTextOf, latexConditionalHere } from "../latexOwnText";
import { latexConditionalEnd } from "../latexConditionalSpans";
import { ownText, documentOwn, ownTextAt } from "./setup";
import { unsupportedMathOption } from "../mathOptionalMacros";

export const INLINE_ATOMS = new Set([
  "footnotemark",
  "footnotetext",
  "marginpar",
  "includegraphics",
  "proseMacro",
  "hfill",
  "columnbreak",
  "verb",
  "cite",
  "citep",
  "citet",
  "citealp",
  "citealt",
  "citenum",
  "parencite",
  "textcite",
  "autocite",
  "footcite",
  "citeauthor",
  "citeyear",
  "Citet",
  "Citep",
  "Citealt",
  "Citealp",
  "Citeauthor",
  "citeyearpar",
  "citefullauthor",
  "Textcite",
  "Parencite",
  "Autocite",
  "Footcite",
  "smartcite",
  "Smartcite",
  "supercite",
  "fullcite",
  "footfullcite",
  "ref",
  "eqref",
  "subref",
  "autoref",
  "cref",
  "Cref",
  "pageref",
  "nameref",
  "label",
  "url",
  "href",
  "hyperref",
  "hyperlink",
  "hypertarget",
  "footnote",
  "index",
  LATEX_BEAMER_ATOM,
]);

/** An inline code atom's `linkText` when TeX may be active in it: shown, never edited. */
export const LATEX_LOCKED_LITERAL = "locked";

/**
 * A control word and where it ends. Digits end it, as in TeX. A Unicode
 * letter is part of the word under XeTeX and LuaTeX, so `\\fooא` is never
 * read as `\\foo`: such source is not a known macro call.
 */
export const LATEX_CONTROL_WORD = /^\\([A-Za-z]+)(?![\p{L}\p{M}])/u;

/** Source ending in a control word; `\\\\Two` ends in a line break and a word. */
export const ENDS_WITH_CONTROL_WORD = /(?:^|[^\\])(?:\\\\)*\\[A-Za-z]+$/u;

export interface InlinePiece {
  readonly end: number;
  readonly node?: JSONContent;
  readonly group?: InlineGroup;
  readonly declaration?: string;
  readonly ignored?: boolean;
}

export function commentEnd(source: string, from: number): number {
  const newline = source.indexOf("\n", from);
  return newline < 0 ? source.length : newline + 1;
}

// Groups flatten into text, so even a one-letter paragraph can exhaust the stack.
// Stop all inline readers at the same depth and let the block retain its source.
export const MAX_INLINE_DEPTH = 64;

/** Maximum size of a replacement template and growth over the written call. */
const MAX_REPLACEMENT_LENGTH = 16_384;

/** Rendering and source mapping use the same supported inline grammar. */
export function inlinePiece(
  source: string,
  at: number,
  marks: readonly string[],
  scoped = false,
  depth = 0,
): InlinePiece | null {
  // Before style groups: `\emph{x}<article>` is one overlay command.
  const overlay = latexBeamerInlineAtom(source, at);
  if (overlay) return { end: overlay.end, node: overlay.node };
  const rest = source.slice(at);
  const image = /^\\includegraphics\b/u.exec(rest);
  if (image) {
    const options = latexSourceArgument(source, at + image[0].length, "[", "]");
    const path = latexSourceArgument(source, options?.end ?? at + image[0].length);
    if (
      !path ||
      !graphicsPathCell(path.value, path.from) ||
      !latexGraphicsOptions(options?.value ?? "")
    )
      return null;
    return {
      end: path.end,
      node: {
        type: "latexInlineCommand",
        attrs: {
          name: "includegraphics",
          argument: path.value,
          linkText: options?.value ?? "",
          raw: source.slice(at, path.end),
        },
      },
    };
  }
  const stretch = /^\\hfill\b/u.exec(rest);
  if (stretch)
    return {
      end: at + stretch[0].length,
      node: { type: "latexInlineCommand", attrs: { name: "hfill", argument: "", raw: stretch[0] } },
    };
  // Protection changes expansion in moving arguments, not the visible command.
  // Keep it attached to the supported command in both projection and source maps.
  const protection = /^(?:\\protect(?![A-Za-z])[\t\r\n ]*)+(?=\\[A-Za-z])/u.exec(rest);
  if (protection) {
    const prefix = protection[0];
    const piece = inlinePiece(source, at + prefix.length, marks, scoped, depth);
    if (!piece || (!piece.node && !piece.group)) return null;
    if (piece.group)
      return { ...piece, group: { ...piece.group, prefix: prefix + piece.group.prefix } };
    const node = piece.node!;
    return {
      ...piece,
      node:
        typeof node.attrs?.raw === "string"
          ? { ...node, attrs: { ...node.attrs, raw: prefix + node.attrs.raw } }
          : node,
    };
  }
  const literal = inlineLatexLiteral(source, at);
  if (literal) {
    return {
      end: literal.end,
      node: {
        type: "latexInlineCommand",
        attrs: {
          name: "verb",
          argument: literal.text,
          raw: source.slice(at, literal.end),
          ...(latexInlineLiteralLocked(literal, source.slice(at, literal.end))
            ? { linkText: LATEX_LOCKED_LITERAL }
            : {}),
        },
      },
    };
  }
  if (rest[0] === "%") {
    const end = commentEnd(source, at);
    const indentation = /^[\t ]*/u.exec(source.slice(end))![0];
    return { end: end + indentation.length, ignored: true };
  }
  const group = inlineGroup(source, at, marks);
  if (group) return { end: group.end, group };
  if (scoped) {
    const declaration = latexTextDeclarationAt(rest);
    if (declaration !== null)
      return { end: at + declaration.length, declaration: declaration.mark };
  }
  const marked = (node: JSONContent): JSONContent => ({
    ...node,
    ...(marks.length ? { marks: marks.map(latexMarkNode) } : {}),
  });
  const columnBreak = /^\\columnbreak\b(?:[\t ]*\[4\])?[\t ]*(?:\r?\n[\t ]*)?/u.exec(rest);
  if (columnBreak) {
    if (/^\s*\[/u.test(rest.slice(columnBreak[0].length))) return null;
    return {
      end: at + columnBreak[0].length,
      node: marked({
        type: "latexInlineCommand",
        attrs: { name: "columnbreak", argument: "", raw: columnBreak[0] },
      }),
    };
  }
  const math = rest.startsWith("\\(")
    ? { open: "\\(", close: "\\)", wrapper: "paren" }
    : rest.startsWith("$") && !rest.startsWith("$$")
      ? { open: "$", close: "$", wrapper: "dollar" }
      : null;
  if (math) {
    const close = findDelimiter(source, math.close, at + math.open.length);
    if (close < 0) return null;
    return {
      end: close + math.close.length,
      node: marked({
        type: "latexInlineMath",
        attrs: { tex: source.slice(at + math.open.length, close), wrapper: math.wrapper },
      }),
    };
  }
  const spaced = /^\\\\\[\s*(\d+(?:\.\d+)?)\s*pt\s*\][\t ]*(?:\r?\n[\t ]*)?/u.exec(rest);
  if (spaced && Number(spaced[1]) <= 72) {
    return {
      end: at + spaced[0].length,
      node: marked({
        type: "latexInlineCommand",
        attrs: {
          name: "spacedBreak",
          argument: spaced[1],
          raw: spaced[0],
        },
      }),
    };
  }
  const lineBreak = /^(?:\\\\|\\newline(?![A-Za-z]))[\t ]*(?:\r?\n[\t ]*)?/u.exec(rest);
  if (lineBreak) {
    // Optional lengths and starred breaks need their own layout support.
    if (/^[*[]/u.test(rest.slice(lineBreak[0].length))) return null;
    return { end: at + lineBreak[0].length, node: marked({ type: "hardBreak" }) };
  }
  const text = inlineTextToken(rest, marks);
  if (text) return { end: at + text.source.length, node: textNode(text.text, marks)! };
  const citation = latexCitationParts(rest);
  if (citation) {
    return {
      end: at + citation.end,
      node: marked({
        type: "latexInlineCommand",
        attrs: {
          name: citation.name,
          argument: citation.argument,
          raw: rest.slice(0, citation.end),
        },
      }),
    };
  }
  // A numbered footnote edits like \footnote; marks and separate note texts
  // are kept whole, so their paragraph stays editable around them.
  const note = latexNoteSource(source, at);
  if (note)
    return {
      end: note.end,
      node: marked({
        type: "latexInlineCommand",
        attrs: {
          name: note.name,
          argument: note.text ? source.slice(note.text.from, note.text.to) : (note.option ?? ""),
          raw: source.slice(at, note.end),
        },
      }),
    };
  const atomCommand = /^\\([A-Za-z]+)[\t\r\n ]*(\{|\[)/u.exec(rest);
  if (!atomCommand || !INLINE_ATOMS.has(atomCommand[1]!) || atomCommand[1] === "proseMacro")
    return null;
  const name = atomCommand[1]!;
  if ((name === "hyperref") !== (atomCommand[2] === "[")) return null;
  const opening = at + atomCommand[0].length - 1;
  const close =
    name === "hyperref"
      ? source.indexOf("]", opening + 1)
      : name === "url" && !scoped && !marks.length
        ? latexVerbatimArgumentEnd(source, opening)
        : closingBrace(source, opening);
  if (close === null || close < 0) return null;
  const argument = source.slice(opening + 1, close);
  if (name === "hyperref" && /[{}\\%\s[\]]/u.test(argument)) return null;
  let end = close + 1;
  let linkText: string | undefined;
  if (["href", "hyperref", "hyperlink", "hypertarget"].includes(name)) {
    const gap = /^[\t\r\n ]*/u.exec(source.slice(end))![0];
    const textOpening = end + gap.length;
    if (source[textOpening] !== "{") return null;
    const textEnd = closingBrace(source, textOpening);
    if (textEnd === null) return null;
    linkText = source.slice(textOpening + 1, textEnd);
    if (parseInline(linkText, undefined, depth + 1) === null) return null;
    end = textEnd + 1;
  }
  return {
    end,
    node: marked({
      type: "latexInlineCommand",
      attrs: {
        name,
        argument,
        ...(linkText === undefined ? {} : { linkText }),
        raw: source.slice(at, end),
      },
    }),
  };
}

export function sourcePieceNode(
  raw: string,
  label: string,
  args: string,
  marks: readonly string[],
): JSONContent {
  return {
    type: "latexInlineCommand",
    attrs: { name: LATEX_SOURCE_PIECE, argument: label, linkText: args, raw },
    ...(marks.length ? { marks: marks.map(latexMarkNode) } : {}),
  };
}

// Calls whose arguments are units or lengths: argument-free names there are units or
// registers the package reads, not commands that run.
const UNIT_ARGUMENT_COMMANDS = new Set(
  "SI si num unit ang qty numrange qtyrange SIrange hspace vspace".split(" "),
);

/**
 * Whether the document defines `name` itself, in its preamble or anywhere in its body: a
 * built-in reader never stands in for it. Body names are known while a document is read.
 */
export function documentDefines(name: string, setup: LatexVisualSetup | undefined): boolean {
  return latexDocumentDefines(name) || (!!setup && preambleLiteralDefinitions(setup).has(name));
}

/**
 * The argument grammar of a command Visual shows as an exact source piece: a body
 * definition's or an inert preamble macro's arity, then a package signature. Null when
 * the grammar is unknown, including any other preamble definition of the name.
 */
function sourcePieceArguments(name: string, setup: LatexVisualSetup): string | null {
  const opaque = setup.opaque?.commands ?? new Map<string, LatexBodyDefinition | null>();
  const body = opaque.get(name);
  if (body) return "m".repeat(body.args);
  const preamble = preambleLiteralDefinitions(setup);
  if (preamble.has(name)) {
    const definition = preamble.get(name);
    if (!definition) return null;
    if (inertReplacement(definition.body, setup, opaque)) return "m".repeat(definition.args);
    return definition.args === 1 &&
      definition.body.startsWith("{") &&
      scopedTextTemplate(name, layoutContext(setup))
      ? "m"
      : null;
  }
  if (opaque.has(name)) return null;
  // A name the document defines elsewhere reads with its own definition, never a package's.
  if (latexDocumentDefines(name)) {
    const definition = latexDocumentDefinition(name);
    return definition && inertReplacement(definition.body, setup, opaque)
      ? "m".repeat(definition.args)
      : null;
  }
  if (name === "qedhere" && signaturePackages(setup).has("amsthm")) return "";
  return (
    latexCommandSignature(name, signaturePackages(setup)) ??
    latexExamCommandSignature(name, setup.exam)
  );
}

/** Whether a macro's replacement draws as prose a small preview can show. */
const drawableProse = (nodes: readonly JSONContent[]) =>
  nodes.every(
    (part) =>
      ["text", "hardBreak", "latexInlineMath"].includes(String(part.type)) ||
      (part.type === "latexInlineCommand" && ["ref", "eqref"].includes(String(part.attrs?.name))),
  );

/**
 * A call of a preamble macro with arguments whose replacement only wraps them in text,
 * formatting or direction Visual reads, such as `\\newcommand{\\en}[1]{\\lr{#1}}`: drawn
 * from its replacement as locked text.
 */
function drawnMacroAt(
  source: string,
  at: number,
  setup: LatexVisualSetup,
  marks: readonly string[],
  depth: number,
): InlinePiece | null {
  const call = LATEX_CONTROL_WORD.exec(source.slice(at));
  const opaque = setup.opaque?.commands ?? new Map<string, LatexBodyDefinition | null>();
  if (!call || opaque.has(call[1]!)) return null;
  const definition = preambleLiteralDefinitions(setup).get(call[1]!);
  // A line break in the read (comment-masked) body may be a comment that joins the lines.
  if (
    !definition?.args ||
    definition.body.length > MAX_REPLACEMENT_LENGTH ||
    /[\r\n]/u.test(definition.body)
  )
    return null;
  const read = readLatexSignature(source, at + call[0].length, "m".repeat(definition.args));
  if (!read) return null;
  const raw = source.slice(at, read.end);
  if (maskLatexSource(raw, { literals: true }) !== raw || /\\verb|\\(?:begin|end)\b/u.test(raw))
    return null;
  // A literal internal-link wrapper prints its label, never its target. Only
  // interpolate a simple key and keep the complete invocation as the source atom.
  const link =
    definition.args === 1 &&
    /^\\hyperlink\{[\w:-]*#1\}\{(\\textcolor\{[\w-]+\}\{\\textbf\{\[#1\]\}\}|\[#1\])\}$/u.exec(
      definition.body,
    );
  let template = link ? link[1]! : definition.body;
  if (!link && !inertReplacement(definition.body, setup, opaque)) {
    const scoped =
      definition.args === 1 &&
      definition.body.startsWith("{") &&
      scopedTextTemplate(call[1]!, layoutContext(setup));
    if (!scoped || !scoped.preview || !inertReplacement(raw.slice(call[0].length), setup, opaque))
      return null;
    template = scoped.preview;
  }
  const values: string[] = [];
  for (let cursor = at + call[0].length; values.length < definition.args;) {
    const argument = latexSourceArgument(source, cursor);
    if (!argument) return null;
    values.push(argument.value);
    cursor = argument.end;
  }
  // Substitution is text joining: every join between the body's parts and the arguments
  // must keep TeX's tokens, or the call stays a piece. A control word before a letter or a
  // space would read on or swallow it, and a lone backslash would start a new command.
  if (definition.body.includes("##")) return null;
  let expansion = "";
  if (link && !/^[A-Za-z0-9:-]+$/u.test(values[0]!)) return null;
  for (const part of template.split(/(#[1-9])/u)) {
    const value = /^#[1-9]$/u.test(part) ? values[Number(part[1]) - 1]! : part;
    if (!value) continue;
    if (
      (ENDS_WITH_CONTROL_WORD.test(expansion) && /^[\p{L}\p{M}\s]/u.test(value)) ||
      (/\\+$/u.exec(expansion)?.[0].length ?? 0) % 2
    )
      return null;
    if (expansion.length + value.length > raw.length + MAX_REPLACEMENT_LENGTH) return null;
    expansion += value;
  }
  const content = readInline(expansion, setup, depth + 1, { replacement: true });
  if (!content || !drawableProse(content)) return null;
  return {
    end: read.end,
    node: {
      type: "latexInlineCommand",
      attrs: { name: "proseMacro", argument: call[1], raw, linkText: expansion },
      ...(marks.length ? { marks: marks.map(latexMarkNode) } : {}),
    },
  };
}

// Names the standard classes print in English; babel and other languages change them.
const LATEX_ENGLISH_NAMES: Readonly<Record<string, string>> = {
  figurename: "Figure",
  tablename: "Table",
  contentsname: "Contents",
  listfigurename: "List of Figures",
  listtablename: "List of Tables",
  abstractname: "Abstract",
  appendixname: "Appendix",
  chaptername: "Chapter",
  partname: "Part",
  indexname: "Index",
};

// Logos, and control symbols that print nothing where they stand (`\@` spacing, `\/`
// italic correction, `\-` a hyphenation point).
const LATEX_KERNEL_TEXT: Readonly<Record<string, string>> = {
  TeX: "TeX",
  LaTeX: "LaTeX",
  LaTeXe: "LaTeX2\u03b5",
  "@": "",
  "/": "",
  "-": "",
};

const ENGLISH_LANGUAGE =
  /^(?:english|american|british|USenglish|UKenglish|canadian|australian|newzealand)$/u;

// Packages and classes that print the names in another language.
const LOCALIZING_PACKAGES = /^(?:xepersian|arabxetex|ctex|ctexart|ctexrep|ctexbook|xeCJK|kotex)$/u;

/**
 * A kernel name or logo the document does not define itself, drawn as locked text (only
 * an explicit source edit changes it). A name in another language stays a source piece.
 */
function kernelTextAt(
  source: string,
  at: number,
  setup: LatexVisualSetup,
  marks: readonly string[],
): InlinePiece | null {
  const call = /^\\(?:([A-Za-z]+)(?![\p{L}\p{M}])|([@/-]))/u.exec(source.slice(at));
  const name = call?.[1] ?? call?.[2];
  if (!call || !name || setup.opaque?.commands.has(name)) return null;
  // A control word's atom holds the spaces TeX skips, so the text after it reads as printed.
  const end = call[1] ? skippedSpacesEnd(source, at + call[0].length) : at + call[0].length;
  const raw = source.slice(at, end);
  if (preambleLiteralDefinitions(setup).has(name) || setup.math.macros[name]) return null;
  let text = Object.hasOwn(LATEX_KERNEL_TEXT, name) ? LATEX_KERNEL_TEXT[name] : undefined;
  if (text === undefined && Object.hasOwn(LATEX_ENGLISH_NAMES, name)) {
    if (
      // Any other declared language can be switched to (\selectlanguage, otherlanguage).
      ![...setup.language.languages].every((language) => ENGLISH_LANGUAGE.test(language)) ||
      [...signaturePackages(setup)].some((loaded) => LOCALIZING_PACKAGES.test(loaded))
    )
      return { end, node: sourcePieceNode(raw, call[0], "", marks) };
    text = LATEX_ENGLISH_NAMES[name];
  }
  if (text === undefined) return null;
  return {
    end,
    node: {
      type: "latexInlineCommand",
      attrs: { name: "proseMacro", argument: name, raw, linkText: text },
      ...(marks.length ? { marks: marks.map(latexMarkNode) } : {}),
    },
  };
}

/** `\\url|…|`, read like `\\verb` up to the same character on its line: a source piece. */
function delimitedUrlAt(
  source: string,
  at: number,
  setup: LatexVisualSetup,
  marks: readonly string[],
): InlinePiece | null {
  const call = /^\\url([^\sA-Za-z{\\%])/u.exec(source.slice(at));
  if (
    !call ||
    !setup.math.packages.loaded.has("url") ||
    preambleLiteralDefinitions(setup).has("url")
  )
    return null;
  const close = source.indexOf(call[1]!, at + call[0].length);
  if (close < 0 || /[\r\n]/u.test(source.slice(at, close))) return null;
  const raw = source.slice(at, close + 1);
  return { end: close + 1, node: sourcePieceNode(raw, "\\url", "", marks) };
}

/** Where TeX resumes after the spaces and one line end it skips past a control word. */
function skippedSpacesEnd(source: string, at: number) {
  return at + /^[\t ]*(?:\r?\n[\t ]*)?/u.exec(source.slice(at))![0].length;
}

// Recognize only literal, one-argument wrappers. Keep their calls intact so
// a paragraph can be edited without expanding a publisher's macros.
function retainedProseCall(
  source: string,
  at: number,
  setup: LatexVisualSetup,
  marks: readonly string[],
): InlinePiece | null {
  const call = LATEX_CONTROL_WORD.exec(source.slice(at));
  if (!call) return null;
  const name = call[1]!;
  if (setup.opaque?.commands.has(name)) return null;
  const definition = preambleLiteralDefinitions(setup).get(name);
  const body = definition?.args === 1 ? definition.body : "";
  const note = body === "\\endnote{#1}";
  const label = /^\\label\{[A-Za-z0-9:.-]*#1\}$/u.test(body);
  const font = /^\{\\protect\\([A-Za-z]+?)(?:\\bslash)?#1\}$/u.exec(body)?.[1];
  const code =
    font && preambleLiteralDefinitions(setup).get(font)?.body === "\\normalfont\\ttfamily";
  const margin =
    name === "footnote" &&
    latexDocumentNamesInForce()?.count(name) === 1 &&
    /\\renewcommand\s*\{\\footnote\}\[1\]\{\\refstepcounter\{([A-Za-z]+)\}\\textsuperscript\{\\the\1\}\\marginpar\{(?:\\color\{[A-Za-z]+\})?\\raggedright\\footnotesize\\textsuperscript\{\\the\1\}#1\}\}/u.test(
      setup.math.packages.preamble,
    );
  if (!note && !label && !code && !margin) return null;
  const arg = latexSourceArgument(source, at + call[0].length);
  if (
    !arg ||
    (label && !/^[A-Za-z0-9:._-]+$/u.test(arg.value)) ||
    (code && !/^[A-Za-z0-9.*@_-]+$/u.test(arg.value)) ||
    /\\(?:verb|begin|end|input|include|catcode|global|[egx]?def|let|newcommand|renewcommand)\b/u.test(
      arg.value,
    )
  )
    return null;
  const raw = source.slice(at, arg.end);
  return { end: arg.end, node: sourcePieceNode(raw, call[0], "m", marks) };
}

// Pandoc templates replace these readers to wrap long code and links. Keep
// the complete call protected instead of interpreting it as standard markup.
function wrappedProseCall(
  source: string,
  at: number,
  setup: LatexVisualSetup,
  marks: readonly string[],
): InlinePiece | null {
  const link = source.startsWith("\\href{", at);
  if (!link && !source.startsWith("\\texttt{", at)) return null;
  const name = link ? "href" : "texttt";
  if (setup.opaque?.commands.has(name)) return null;
  const { preamble, loaded } = setup.math.packages;
  const template = link
    ? /\\def\s*\\href#1#2\{\s*\\IfBeginWith\{#1\}\{https:\/\/doi\.org\}\s*\{\\href@Urllike\{#1\}\{#2\}\}\{\\href@Notdoi\{#1\}\{#2\}\}\}/u
    : /\\def\s*\\texttt#1\{\s*\\expandafter\\textttOrig\{\\seqsplit\{#1\}\}\s*\}/u;
  if (!loaded.has(link ? "hyperref" : "seqsplit") || !template.test(preamble)) return null;
  const first = latexSourceArgument(source, at + name.length + 1);
  const last = link && first ? latexSourceArgument(source, first.end) : first;
  if (
    !first ||
    !last ||
    !/^[^\\{}%$\r\n]+$/u.test(first.value) ||
    !/^[^\\{}%$\r\n]+$/u.test(last.value.replace(/\\texttt\{[^\\{}%$\r\n]+\}/gu, "X"))
  )
    return null;
  return {
    end: last.end,
    node: sourcePieceNode(source.slice(at, last.end), "\\" + name, link ? "mm" : "m", marks),
  };
}

/** A call with a known argument grammar, kept as an exact source piece. */
function sourcePieceAt(
  source: string,
  at: number,
  setup: LatexVisualSetup,
  marks: readonly string[],
): InlinePiece | null {
  const call = LATEX_CONTROL_WORD.exec(source.slice(at));
  if (!call) return null;
  const args = sourcePieceArguments(call[1]!, setup);
  if (args === null) return null;
  const after = at + call[0].length;
  const read = readLatexSignature(source, after, args);
  if (!read) return null;
  // TeX skips the spaces after a control word, and while looking for an optional argument.
  const end =
    read.end === after || read.open.some((slot) => !slot.adjacent)
      ? skippedSpacesEnd(source, read.end)
      : read.end;
  // An argument TeX would still read, past a comment, is one Visual cannot prove.
  if (latexFillsOpenSlot(source.slice(end), read.open)) return null;
  const raw = source.slice(at, end);
  // Comments and verbatim text inside arguments change how their braces read.
  if (maskLatexSource(raw, { literals: true }) !== raw || /\\verb|\\(?:begin|end)\b/u.test(raw))
    return null;
  // A call runs its arguments: they must be as inert as a definition's replacement. Unit
  // and length arguments may also name units and registers, never a call with arguments.
  const opaque = setup.opaque?.commands ?? new Map<string, LatexBodyDefinition | null>();
  const measured =
    UNIT_ARGUMENT_COMMANDS.has(call[1]!) &&
    !opaque.has(call[1]!) &&
    !preambleLiteralDefinitions(setup).has(call[1]!);
  const argumentsSource = raw
    .slice(call[0].length)
    .replace(measured ? /\\[A-Za-z]+(?![A-Za-z])(?!\s*[{[])/gu : /(?!)/u, "");
  if (!inertReplacement(argumentsSource, setup, opaque)) return null;
  return { end, node: sourcePieceNode(raw, call[0], args, marks) };
}

/** A conditional's whole `\if…\fi` span, kept as one exact source piece: which branch runs
 * is not drawn. */
function conditionalPieceAt(
  source: string,
  at: number,
  setup: LatexVisualSetup | undefined,
  marks: readonly string[],
): InlinePiece | null {
  const call = LATEX_CONTROL_WORD.exec(source.slice(at));
  const own = setup
    ? ownText(setup, source)
    : documentOwn
      ? ownTextAt(documentOwn.place)
      : latexOwnTextOf(() => source);
  // One not proved a conditional here is kept as written too.
  if (!call || latexConditionalHere(call[1]!, source, at + call[0].length, own) === false)
    return null;
  const end = latexConditionalEnd(source, at, own);
  return end === null
    ? null
    : { end, node: sourcePieceNode(source.slice(at, end), call[0], "", marks) };
}

export function parseInline(
  source: string,
  setup?: LatexVisualSetup,
  depth = 0,
): JSONContent[] | null {
  return readInline(source, setup, depth) ?? null;
}

/** Projection and source mapping put the same outer mark on each child. An empty
 * wrapper owns a zero-width piece carrying the surrounding text marks. */
export function wrappedInlineNode(
  wrapper: NonNullable<ReturnType<typeof latexInlineWrapper>>,
  marks: readonly string[],
  child?: JSONContent,
): JSONContent {
  const mark = { type: latexInlineWrapperMark(wrapper.attrs), attrs: wrapper.attrs };
  return child
    ? { ...child, marks: [mark, ...(child.marks ?? [])] }
    : latexEmptyWrapperNode(mark, marks.map(latexMarkNode));
}

// Only a syntax miss (null) can be retried as a layout wrapper. On exhaustion
// (undefined), peeling off one group and trying again would restart the same work.
export function readInline(
  source: string,
  setup?: LatexVisualSetup,
  depth = 0,
  {
    marks = [],
    scoped = false,
    runs = new Map(),
    replacement = false,
  }: {
    marks?: readonly string[];
    scoped?: boolean;
    runs?: LatexWrapperRuns;
    replacement?: boolean;
  } = {},
): JSONContent[] | null | undefined {
  if (depth > MAX_INLINE_DEPTH) return undefined;
  const nodes: JSONContent[] = [];
  let currentMarks = marks;
  for (let at = 0; at < source.length;) {
    // A name the document defines, called here or opening a group here, means what the
    // document says: no built-in reader or wrapper reads it, only the document's own
    // definition or a source piece; otherwise the text stays source.
    const own = documentDefines(
      LATEX_CONTROL_WORD.exec(source.slice(source[at] === "{" ? at + 1 : at))?.[1] ?? "",
      setup,
    );
    const wrapper = own ? null : latexInlineWrapper(source, at, runs);
    if (wrapper) {
      const { value, end } = wrapper.body;
      if (!value) nodes.push(wrappedInlineNode(wrapper, currentMarks));
      else {
        const content = readInline(value, setup, depth + 1, {
          marks: currentMarks,
          scoped,
          runs,
          replacement,
        });
        if (!content) return content;
        for (const child of content) nodes.push(wrappedInlineNode(wrapper, currentMarks, child));
      }
      at = end;
      continue;
    }
    let piece = own ? null : inlinePiece(source, at, currentMarks, scoped, depth);
    if (
      setup &&
      piece?.node?.type === "latexInlineMath" &&
      (unsupportedMathOption(source.slice(at, piece.end), setup.math.macros) ||
        usesOpaqueName(source.slice(at, piece.end), setup) ||
        containsMathDrawing(source.slice(at, piece.end), setup))
    )
      piece = {
        end: piece.end,
        node: sourcePieceNode(source.slice(at, piece.end), "", "", currentMarks),
      };
    // The readers below give calls and source pieces, which a drawn replacement cannot hold.
    // Expanding them first would repeat the work for every copy of a nested argument.
    if (!piece && replacement) return null;
    if (!piece) piece = conditionalPieceAt(source, at, setup, currentMarks);
    if (!piece && setup) {
      const call = LATEX_CONTROL_WORD.exec(source.slice(at));
      const macro =
        call && !setup.opaque?.commands.has(call[1]!) ? setup.math.macros[call[1]!] : undefined;
      const body =
        macro?.args === 0 && macro.def.length <= MAX_REPLACEMENT_LENGTH
          ? parseInline(macro.def, undefined, depth + 1)
          : null;
      if (call && macro && body && drawableProse(body)) {
        // TeX prints `\foo test` as "Footest": the skipped spaces belong to the atom.
        const end = skippedSpacesEnd(source, at + call[0].length);
        piece = {
          end,
          node: {
            type: "latexInlineCommand",
            attrs: {
              name: "proseMacro",
              argument: call[1],
              raw: source.slice(at, end),
              linkText: macro.def,
            },
          },
        };
      }
    }
    if (!piece && setup) piece = drawnMacroAt(source, at, setup, currentMarks, depth);
    if (!piece && setup && !own) piece = kernelTextAt(source, at, setup, currentMarks);
    if (!piece && setup && !own) piece = delimitedUrlAt(source, at, setup, currentMarks);
    if (!piece && setup && own)
      piece =
        retainedProseCall(source, at, setup, currentMarks) ??
        wrappedProseCall(source, at, setup, currentMarks);
    if (!piece && setup) piece = sourcePieceAt(source, at, setup, currentMarks);
    if (!piece) return null;
    if (piece.ignored) {
      at = piece.end;
      continue;
    }
    if (piece.declaration) {
      currentMarks = withLatexTextMark(currentMarks, piece.declaration);
      at = piece.end;
      continue;
    }
    const children = piece.group
      ? readInline(source.slice(piece.group.from, piece.group.to), setup, depth + 1, {
          marks: piece.group.marks,
          scoped: true,
          runs,
          replacement,
        })
      : [piece.node!];
    if (!children) return children;
    for (const node of children) {
      const previous = nodes.at(-1);
      if (
        node.type === "text" &&
        previous?.type === "text" &&
        JSON.stringify(node.marks ?? []) === JSON.stringify(previous.marks ?? [])
      )
        nodes[nodes.length - 1] = { ...previous, text: previous.text! + node.text! };
      else nodes.push(node);
    }
    at = piece.end;
  }
  return nodes;
}

export function textWithBreaks(nodes: readonly JSONContent[]) {
  return nodes.map((node) => (node.type === "hardBreak" ? "\n" : (node.text ?? ""))).join("");
}

export function plainInlineText(source: string, allowMarks = false) {
  const nodes = parseInline(source);
  if (
    !nodes ||
    nodes.some(
      (node) =>
        (node.type !== "text" && node.type !== "hardBreak") || (!allowMarks && node.marks?.length),
    )
  )
    return null;
  return textWithBreaks(nodes);
}

/** Decode editable metadata without treating escaped percent signs as comments. */
export function metadataText(value: string): string | null {
  // Plain text cannot carry a comment back to its source.
  if (hasLatexComment(value)) return null;
  return plainInlineText(value);
}

export interface EditableTableCell {
  readonly display: string;
  readonly from: number;
  readonly to: number;
}

export function latexTableInlineContent(source: string): JSONContent[] | null {
  // The nested field drops comments when it writes its content back.
  if (hasLatexComment(source)) return null;
  const content = parseInline(source);
  return content?.every((node) =>
    ["text", "latexInlineMath", "latexInlineCommand"].includes(node.type ?? ""),
  )
    ? content
    : null;
}

/**
 * A literal argument, a file path or a `\label` key, is its exact bytes, as TeX and `\ref` read
 * them: `fig:v_r` keeps its underscore, so the label rename finds the key it shows. One TeX would
 * expand, end early or comment out (a command, brace, `%`, `#`, `$` or line break) is not read.
 */
export function literalArgumentCell(source: string, offset: number): EditableTableCell | null {
  const [from, to] = trimSourceRange(source, 0, source.length);
  const display = source.slice(from, to);
  return /[\\{}%#$\r\n]/u.test(display) ? null : { display, from: offset + from, to: offset + to };
}

export function graphicsPathCell(source: string, offset: number): EditableTableCell | null {
  const cell = literalArgumentCell(source, offset);
  return cell?.display ? cell : null;
}

/** Bounded citation syntax; retain notes verbatim when editing the citation keys. */
export function latexCitationParts(source: string) {
  // natbib and biblatex forms, starred or not. Both packages give \cite a
  // prenote and a postnote; plain LaTeX reads one note, kept verbatim either way.
  const command =
    /^\\(cite|citep|citet|citealp|citealt|citenum|parencite|textcite|autocite|footcite|citeauthor|citeyear|Citet|Citep|Citealt|Citealp|Citeauthor|citeyearpar|citefullauthor|Textcite|Parencite|Autocite|Footcite|smartcite|Smartcite|supercite|fullcite|footfullcite)\b(\*?)\s*/u.exec(
      source,
    );
  if (!command) return null;
  let cursor = command[0].length;
  const notes: string[] = [];
  const noteRanges: OptionalArgumentRange[] = [];
  while (source[cursor] === "[") {
    if (notes.length >= 2) return null;
    const optional = optionalArgumentRange(source, cursor);
    if (!optional || metadataText(optional.source) === null) return null;
    notes.push(optional.source);
    noteRanges.push(optional);
    cursor = optional.end;
    cursor += /^[\t\r\n ]*/u.exec(source.slice(cursor))![0].length;
  }
  const argument = requiredArgument(source, cursor);
  if (!argument || /[{}\\%]/u.test(argument.source)) return null;
  return {
    name: command[1]!,
    /** End of the command word and its star, before any gap. */
    commandEnd: 1 + command[1]!.length + command[2]!.length,
    argument: argument.source,
    argumentFrom: argument.from,
    notes,
    noteRanges,
    prefix: source.slice(0, argument.from - 1),
    end: argument.next,
  };
}
