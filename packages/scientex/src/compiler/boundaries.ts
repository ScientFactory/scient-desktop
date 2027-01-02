import { type LatexVisualSetup } from "./model";
import {
  LATEX_CONTROL_WORD,
  parseInline,
  inlinePiece,
  INLINE_ATOMS,
  latexCitationParts,
} from "./inline";
import {
  latexSavedVerbatimEnd,
  latexSourceCommands,
  latexSpacesEnd,
  maskLatexSource,
} from "../latexSourceSyntax";
import { latexContentDeclarations, latexContentBoundary } from "../latexContentLayouts";
import { latexClassPanel } from "../latexMacroLayouts";
import { latexBeamerBlockEnd, LATEX_SOURCE_PIECE } from "../latexBeamer";
import {
  latexAttachingCommandEnd,
  latexDocumentCommand,
  latexLetterCommand,
} from "../latexDocumentStructure";
import { latexClassCommand } from "../latexDocumentOwnCommands";
import {
  latexLiteralFileInput,
  inlineLatexLiteral,
  activeLatexSource,
  LATEX_LITERAL_BLOCK_ENVIRONMENTS,
} from "../latexLiteral";
import { latexHeadingSource } from "../latexHeadingSource";
import { findDelimiter, matchingEnvironmentEnd, closingBrace } from "./syntax";
import { signaturePackages, visualMathCommandNames, usesOpaqueName } from "./macros";
import { latexDocumentNamesInForce } from "../latexBlockSwitches";
import { latexMinipageSeparator } from "../latexPageLayouts";
import { algorithmKeywords, algorithmBlockPairs } from "../latexAlgorithm";
import { LATEX_FRONT_MATTER_FIELD_NAMES } from "../latexFrontMatterFields";
import { LATEX_INLINE_MARKS, latexTextDeclarationAt } from "../latexTextFormatting";
import { TEXT_SYMBOLS, TEXT_ACCENTS } from "./tokens";
import { type JSONContent } from "../nodes";
import { latexDefinitionSpans, type LatexDocumentNames } from "../latexDocumentRedefinitions";

export const SOURCE_ONLY_INLINE_COMMANDS = new Set([
  "begin",
  "end",
  "input",
  "include",
  "includeonly",
  "documentclass",
  "usepackage",
  "RequirePackage",
  "write",
  "openout",
  "read",
]);

/**
 * Whether a project macro call that ends its line is drawn inline as prose: its definition is
 * literal and inert, so it prints text and starts no block, and TeX reads the line end after
 * it as a space. A heading-style macro is never such a call.
 */
function drawnInlineCall(
  body: string,
  at: number,
  length: number,
  setup: LatexVisualSetup | undefined,
): boolean {
  const name = LATEX_CONTROL_WORD.exec(body.slice(at))?.[1];
  if (!setup || !name || setup.contentHeadings.has(name) || !setup.contentCalls.has(name))
    return false;
  const nodes = parseInline(body.slice(at, at + length), setup);
  return nodes?.length === 1 && nodes[0]!.attrs?.name === "proseMacro";
}

export function nextBlockEnd(
  body: string,
  from: number,
  setup: LatexVisualSetup,
  own: ReadonlySet<string>,
): number {
  if (body[from] === "%") {
    const end = body.indexOf("\n", from);
    return end < 0 ? body.length : end;
  }
  const savedVerbatim = latexSavedVerbatimEnd(body, from);
  if (savedVerbatim !== undefined) return savedVerbatim;
  const declarations = latexContentDeclarations(body.slice(from));
  if (declarations.from > 0 && Object.keys(declarations.style).length > 0) {
    const end = findDelimiter(body, "\\end{document}", from);
    return end < 0 ? body.length : end;
  }
  if (body[from] === "\\" && setup) {
    const panel = latexClassPanel(body.slice(from), signaturePackages(setup));
    if (panel && !own.has(panel.name) && !(panel.column && own.has(panel.column)))
      return from + panel.end;
  }
  const contentBoundary = latexContentBoundary(
    body.slice(from),
    setup?.contentHeadings,
    setup?.contentCalls,
  );
  if (
    contentBoundary !== undefined &&
    contentBoundary !== null &&
    !drawnInlineCall(body, from, contentBoundary, setup)
  )
    return from + contentBoundary;
  const minipages = minipageRowRanges(body.slice(from));
  if (minipages) return from + minipages.at(-1)!.to;
  const beamerEnd = setup ? latexBeamerBlockEnd(body, from, setup.beamer) : null;
  if (beamerEnd !== null) return beamerEnd;
  if (body.startsWith("\\begin{comment}", from)) return commentEnvironmentEnd(body, from, setup);
  if (body.startsWith("\\begin{", from)) return matchingEnvironmentEnd(body, from) ?? body.length;
  if (body.startsWith("\\[", from)) {
    const close = findDelimiter(body, "\\]", from + 2);
    return close < 0 ? body.length : close + 2;
  }
  if (body.startsWith("$$", from)) {
    const close = findDelimiter(body, "$$", from + 2);
    return close < 0 ? body.length : close + 2;
  }
  const columnBreak = /^\\columnbreak\b(?:[\t ]*\[4\])?/u.exec(body.slice(from));
  if (columnBreak && !/^\s*\[/u.test(body.slice(from + columnBreak[0].length)))
    return from + columnBreak[0].length;
  // A command's option and star are the command's own (`\maketitle[3]`, memoir's
  // `\tableofcontents*`), also past a line end or comment.
  const attaching = latexAttachingCommandEnd(body, from);
  if (attaching !== null) {
    const name = LATEX_CONTROL_WORD.exec(body.slice(from, attaching))?.[1];
    if (name && builtInAt(body, from, name)) return attaching;
  }
  // An empty group right after the name only ends it: it is the command's too.
  const standalone =
    /^\\(?:newpage|clearpage|par|smallskip|medskip|bigskip|vfill|hfill)(?![A-Za-z@])(?:\{\})?/u.exec(
      body.slice(from),
    );
  if (standalone && builtInAt(body, from, standalone[0].slice(1).replace(/\{\}$/u, "")))
    return from + standalone[0].length;
  const documentCommand = latexClassCommand(
    latexDocumentCommand(body, from) ?? (setup?.letter ? latexLetterCommand(body, from) : null),
    own,
  );
  if (documentCommand) return documentCommand.end;
  const bibliography =
    /^\\(?:bibliography\s*\{[^{}]+\}|printbibliography(?![A-Za-z@])(?![\t ]*\[))/u.exec(
      body.slice(from),
    );
  if (bibliography) return from + bibliography[0].length;
  const codeFile = latexLiteralFileInput(body, from);
  if (codeFile) return codeFile.end;
  const contentsEntry = contentsEntryRange(body, from);
  if (contentsEntry) return contentsEntry.end;
  const heading = latexHeadingSource(body, from);
  if (heading) return heading.end;
  if (
    /^\\(?:part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?\{/u.test(
      body.slice(from),
    )
  ) {
    const opening = body.indexOf("{", from);
    const close = closingBrace(body, opening);
    if (close === null) return body.length;
    const label = /^\s*\\label\{[^{}\\%\s]+\}/u.exec(body.slice(close + 1));
    return close + 1 + (label?.[0].length ?? 0);
  }
  let depth = 0;
  // Where the last inline formula ended: a `$` right there opens the next one (`$a$$=b$`).
  let formulaEnd = -1;
  for (let index = from; index < body.length; index++) {
    const literal = inlineLatexLiteral(body, index);
    if (literal) {
      index = literal.end - 1;
      continue;
    }
    if (body[index] === "%") {
      const end = body.indexOf("\n", index);
      if (end < 0) return body.length;
      index = end - 1;
      continue;
    }
    // Inline formulas are one paragraph atom. Their environments, row breaks
    // and spacing commands must not become document-level block boundaries.
    if (
      body.startsWith("\\(", index) ||
      (body[index] === "$" &&
        (body[index - 1] !== "$" || index === formulaEnd) &&
        body[index + 1] !== "$")
    ) {
      const math = inlinePiece(body, index, []);
      if (math?.node?.type === "latexInlineMath") {
        formulaEnd = math.end;
        index = math.end - 1;
        continue;
      }
    }
    if (depth === 0 && index > from) {
      if (setup && body[index] === "\\" && /\n[\t ]*$/u.test(body.slice(from, index))) {
        const panel = latexClassPanel(body.slice(index), signaturePackages(setup));
        if (panel && !own.has(panel.name) && !(panel.column && own.has(panel.column))) return index;
      }
      const call = latexContentBoundary(
        body.slice(index),
        setup?.contentHeadings,
        setup?.contentCalls,
      );
      if (call != null && !drawnInlineCall(body, index, call, setup)) return index;
      // Code included from a file on its own line is a block of its own.
      if (
        body[index] === "\\" &&
        /\n[\t ]*$/u.test(body.slice(from, index)) &&
        latexLiteralFileInput(body, index)
      )
        return index;
      if (
        (body[index] === "\\" &&
          Object.keys(latexContentDeclarations(body.slice(index)).style).length > 0) ||
        latexClassCommand(latexDocumentCommand(body, index), own) ||
        (setup?.letter && latexClassCommand(latexLetterCommand(body, index), own)) ||
        /^\\(?:listoffigures|listoftables|bibliography|printbibliography)\b/u.test(
          body.slice(index),
        )
      )
        return index;
      if (body.startsWith("\\end{document}", index)) return index;
      // The next frame or note on its own line is a block of its own.
      if (
        setup &&
        body[index] === "\\" &&
        latexBeamerBlockEnd(body, index, setup.beamer) !== null &&
        /\n[\t ]*$/u.test(body.slice(from, index))
      )
        return index;
      // `$$` display maths inside a paragraph is its own block, like `\[`, once it closes in
      // the same paragraph. The scan below already steps over escaped characters.
      if (body.startsWith("$$", index)) {
        const close = findDelimiter(body, "$$", index + 2);
        if (close >= 0 && !/\r?\n[\t ]*\r?\n/u.test(body.slice(index, close))) return index;
      }
      if (/^\r?\n[\t ]*\r?\n/u.test(body.slice(index))) return index;
      if (body[index] === "\\" && latexHeadingSource(body, index)) return index;
      if (body.startsWith("\\begin", index) && latexSavedVerbatimEnd(body, index) !== undefined)
        return index;
      const structure =
        /^\\(?:begin\{|\[|maketitle\b|tableofcontents\b|newpage\b|clearpage\b|par\b|smallskip\b|medskip\b|bigskip\b|vfill\b|addcontentsline\b|(?:part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?\{)/u.exec(
          body.slice(index),
        );
      const word = structure && /^\\([A-Za-z]+)/u.exec(structure[0])?.[1];
      if (structure && (!word || word === "begin" || builtInAt(body, index, word))) return index;
    }
    if (body[index] === "\\") index++;
    else if (body[index] === "{") depth++;
    else if (body[index] === "}") depth--;
  }
  return body.length;
}

/** Whether `name` keeps its built-in meaning at `at` in `body`: a reader may assume it there. */
function builtInAt(body: string, at: number, name: string): boolean {
  const names = latexDocumentNamesInForce();
  return !names || names.meaning(name, names.body === body ? at : null, body).kind === "builtin";
}

export function contentsEntryRange(source: string, from: number) {
  const command = /^\\addcontentsline(?![A-Za-z])/u.exec(source.slice(from));
  if (!command) return null;
  const arguments_: string[] = [];
  let end = from + command[0].length;
  for (let index = 0; index < 3; index++) {
    while (/\s/u.test(source[end] ?? "")) end++;
    if (source[end] !== "{") return null;
    const close = closingBrace(source, end);
    if (close === null) return null;
    arguments_.push(source.slice(end + 1, close));
    end = close + 1;
  }
  return { end, file: arguments_[0]!, kind: arguments_[1]!, title: arguments_[2]! };
}

/**
 * Where a `comment` environment ends. comment.sty ends it only at a line of its own;
 * verbatim.sty at the next `\\end{comment}` anywhere, which never comes later, and it
 * discards the rest of that line. With verbatim alone the earlier close is the real one;
 * otherwise the line of its own is.
 */
function commentEnvironmentEnd(body: string, from: number, setup?: LatexVisualSetup): number {
  const loaded = setup?.math.packages.loaded;
  const closing =
    loaded?.has("verbatim") && !loaded.has("comment")
      ? /\\end\{comment\}[^\n]*/u.exec(body.slice(from))
      : /\n\\end\{comment\}[\t ]*(?=\r?\n|$)/u.exec(body.slice(from));
  return closing ? from + closing.index + closing[0].length : body.length;
}

/** Adjacent minipages share one editable row and retain their exact glue/comments. */
export function minipageRowRanges(source: string) {
  if (!source.startsWith("\\begin{minipage}")) return null;
  const ranges: { from: number; to: number; gap: string }[] = [];
  let from = 0;
  let gap = "0px";
  for (let count = 0; count < 16; count++) {
    const to = matchingEnvironmentEnd(source, from);
    if (to === null) return null;
    ranges.push({ from, to, gap });
    const separator = latexMinipageSeparator(source.slice(to));
    if (!separator) break;
    gap = separator.gap;
    from = to + separator.end;
  }
  return ranges.length > 1 ? ranges : null;
}

// Commands that change how TeX reads what follows, and definitions Visual must read in place.
const FOLLOWING_SYNTAX = new Set(
  (
    "catcode obeylines obeyspaces obeycr obeytabs endlinechar everypar def gdef edef xdef let " +
    "newcommand renewcommand providecommand DeclareRobustCommand NewDocumentCommand " +
    "RenewDocumentCommand ProvideDocumentCommand DeclareDocumentCommand newenvironment " +
    "renewenvironment"
  ).split(" "),
);

/**
 * Whether source changes what follows from its top level: a syntax change or a definition
 * standing as a statement. A definition nested anywhere makes its name the document's own
 * everywhere (Rule T); a nested syntax change is placed by Rule U.
 */
export function changesFollowingSyntax(source: string): boolean {
  let environments = 0;
  let global = false;
  for (const command of latexSourceCommands(activeLatexSource(source))) {
    if (command.name === "global") {
      global = true;
      continue;
    }
    if (command.depth === 0) {
      if (["begin", "begingroup"].includes(command.name)) environments++;
      if (["end", "endgroup"].includes(command.name)) environments = Math.max(0, environments - 1);
    }
    if (
      FOLLOWING_SYNTAX.has(command.name) &&
      command.depth === 0 &&
      (environments === 0 || (global && !/def|let|command|environment/u.test(command.name)))
    )
      return true;
    global = false;
  }
  return false;
}

// Commands that adapters read directly or that shape what they draw. Redefining one in
// the body keeps today's rule: every later block shows as source.
const VISUAL_STRUCTURE_COMMANDS = new Set(
  (
    "part chapter section subsection subsubsection paragraph subparagraph item begin end " +
    "par newline linebreak maketitle title author date and thanks caption captionof " +
    "subcaption centering noindent indent vspace hspace rule newpage clearpage " +
    "cleardoublepage pagebreak appendix tableofcontents listoffigures listoftables " +
    "bibliography bibliographystyle printbibliography addbibresource bibitem textcolor " +
    "colorbox fcolorbox color protect onecolumn twocolumn addcontentsline footnotemark " +
    "footnotetext multicolumn multirow hline cline toprule midrule bottomrule cmidrule " +
    "arraystretch tabcolsep tabularnewline arraybackslash raggedright raggedleft today " +
    "LaTeX TeX frontmatter mainmatter backmatter pagenumbering pagestyle thispagestyle " +
    "hypersetup newtheorem theoremstyle lstinline mintinline text mathrm mathbf mathit " +
    "mathbb mathcal operatorname displaystyle smallskip medskip bigskip vfill normalfont " +
    "selectfont fontsize linespread setlength setcounter addtocounter stepcounter " +
    "refstepcounter value arabic roman Roman alph Alph fnsymbol State If Else ElsIf EndIf " +
    "For EndFor While EndWhile Require Ensure Return Comment Procedure EndProcedure " +
    "Function EndFunction subfile import subimport"
  ).split(" "),
);

/** Names whose meaning Visual reads, directly or through what it draws. */
/** Whether a reader has a built-in reading of a command: its tables, patterns and structure. */
function readerKnowsCommand(name: string): boolean {
  return (
    visualInterpretsCommand(name) ||
    Object.hasOwn(algorithmKeywords, name) ||
    Object.entries(algorithmBlockPairs).flat().includes(name) ||
    LATEX_FRONT_MATTER_FIELD_NAMES.has(name)
  );
}

export function visualInterpretsCommand(name: string, dimension = false): boolean {
  return (
    VISUAL_STRUCTURE_COMMANDS.has(name) ||
    INLINE_ATOMS.has(name) ||
    SOURCE_ONLY_INLINE_COMMANDS.has(name) ||
    Object.hasOwn(LATEX_INLINE_MARKS, name) ||
    Object.hasOwn(TEXT_SYMBOLS, name) ||
    Object.hasOwn(TEXT_ACCENTS, name) ||
    visualMathCommandNames().has(name) ||
    latexTextDeclarationAt(`\\${name} `) !== null ||
    latexCitationParts(`\\${name}{x}`) !== null ||
    // Counter formats, list labels, fixed names and font defaults shape drawn output.
    /^(?:the|label)[A-Za-z]|(?:name|default|stretch|style|font|sep|skip)$/u.test(name) ||
    (!dimension && /(?:width|height)$/u.test(name))
  );
}

// The definers and primitives Visual's reader relies on to read declarations literally.
export const READER_PRIMITIVES = new Set(
  (
    "def gdef edef xdef let futurelet global long outer protected newcommand renewcommand " +
    "providecommand DeclareRobustCommand NewDocumentCommand RenewDocumentCommand " +
    "ProvideDocumentCommand DeclareDocumentCommand newenvironment renewenvironment catcode " +
    "makeatletter makeatother relax csname endcsname expandafter noexpand string begingroup " +
    "endgroup bgroup egroup input include"
  ).split(" "),
);

// Kernel internals the built-in commands readers draw are made of: headings, captions, lists,
// titles, footnotes, theorems, citations, contents and printed counters.
export const READER_INTERNALS = new Set(
  (
    "@startsection @sect @ssect @xsect @seccntformat @svsec @hangfrom @afterheading " +
    "@makechapterhead @makeschapterhead @chapter @schapter @part @spart @endpart " +
    "@caption @makecaption @float @dblfloat @xfloat fnum@figure fnum@table " +
    "@item @itemlabel @mklab @trivlist @listi @listii @listiii @listiv @listv @listvi " +
    "@maketitle @title @author @date @thanks @footnotetext @makefntext @makefnmark " +
    "@thefnmark @footnotemark @mpfootnotetext @begintheorem @opargbegintheorem @thm " +
    "@xthm @ythm @endtheorem @biblabel @cite @bibitem @lbibitem @starttoc @dottedtocline " +
    "@arabic @roman @Roman @alph @Alph @fnsymbol"
  ).split(" "),
);

// TeX registers and primitives the kernel's own commands read: redefining one may change any call.
export const KERNEL_PRIMITIVES = new Set(
  (
    "count dimen skip muskip toks box setbox hbox vbox vtop advance multiply divide number " +
    "romannumeral the if ifx ifnum ifdim ifcase ifcat else or fi ignorespaces unskip"
  ).split(" "),
);

/** Exact source pieces in document order. */
function sourcePieceRaws(node: JSONContent): string[] {
  return node.type === "latexInlineCommand" && node.attrs?.name === LATEX_SOURCE_PIECE
    ? [String(node.attrs.raw ?? "")]
    : (node.content ?? []).flatMap(sourcePieceRaws);
}

/** Whether every opaque name `source` uses lies inside one of the node's source pieces. */
export function opaqueUsesInPieces(
  source: string,
  node: JSONContent,
  setup: LatexVisualSetup,
): boolean {
  let rest = maskLatexSource(source, { literals: true });
  let cursor = 0;
  for (const raw of sourcePieceRaws(node)) {
    const at = rest.indexOf(raw, cursor);
    if (at < 0) return false;
    rest = rest.slice(0, at) + " ".repeat(raw.length) + rest.slice(at + raw.length);
    cursor = at + raw.length;
  }
  return !usesOpaqueName(rest, setup);
}

// Math environments: their formulas are the math reader's, kept as written.
const MATH_TEXT =
  /\\begin\s*\{((?:equation|align|alignat|flalign|gather|multline|eqnarray|displaymath|math)\*?)\}([\s\S]*?)\\end\s*\{\1\}|\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|(?<!\\)\$(?:\\.|[^$\\])*\$/gu;

/** Calls in masked source: control words, environments begun and ended, literal built names. */
function namedCalls(
  masked: string,
  drawn: (name: string) => boolean,
): { readonly name: string; readonly at: number; readonly environment?: true }[] {
  // A command is checked where a reader may draw it; an environment always, its begin and end
  // commands run by every container reader.
  const commands = [
    ...Array.from(masked.matchAll(/\\([A-Za-z@]+)/gu), (call) => [call[1]!, call.index] as const),
    ...Array.from(
      masked.matchAll(
        /\\(?:csname(?![A-Za-z@])\s*([A-Za-z@]+)\s*\\endcsname|(?:UseName|use:c|@nameuse|csuse)(?![A-Za-z@:_])\s*\{\s*([A-Za-z@]+)\s*\})/gu,
      ),
      (call) => [(call[1] ?? call[2])!, call.index] as const,
    ),
  ];
  return [
    ...commands.filter(([name]) => drawn(name)).map(([name, at]) => ({ name, at })),
    ...Array.from(masked.matchAll(/\\(begin|end)\s*\{([^{}]*)\}/gu), (call) => ({
      name: `${call[1] === "end" ? "end" : ""}${call[2]!.trim()}`,
      at: call.index,
      environment: true as const,
    })),
  ];
}

/** Source with comments and literal text masked, keeping the names literal environments call. */
function callMask(raw: string): string {
  let masked = maskLatexSource(raw, { literals: true });
  for (const head of maskLatexSource(raw).matchAll(/\\(?:begin|end)\s*\{([^{}]*)\}/gu)) {
    const end = head.index + head[0].length;
    if (
      LATEX_LITERAL_BLOCK_ENVIRONMENTS.has(head[1]!.trim()) &&
      !masked.slice(head.index, end).trim()
    )
      masked = masked.slice(0, head.index) + head[0] + masked.slice(end);
  }
  return masked;
}

/** The saved opener forwards the built-in list, but its spacing commands
 * intervene before an optional argument and change what would consume it. */
function forwardedList(names: LatexDocumentNames, name: string, source: string, end: number) {
  return names.forwardsList(name) && source[latexSpacesEnd(source, end)] !== "[";
}

/** Raw containers are read again as prose, outside the document's name scope.
 * Carry the proof for their list delimiters with them. */
export function unprovedListSyntax(raw: string, block: number | null): boolean {
  const names = latexDocumentNamesInForce();
  if (!names) return false;
  const masked = callMask(raw);
  const listCommand = /\\(item(?![A-Za-z@])|(?:begin|end)\s*\{(itemize|enumerate)\})/gu;
  for (const match of masked.matchAll(listCommand)) {
    const opener = match[1]!.startsWith("begin");
    const name = match[2] ? (opener ? "" : "end") + match[2] : "item";
    const at = block === null ? null : block + match.index;
    if (names.meaning(name, at, raw).kind === "builtin") continue;
    if (!opener || !forwardedList(names, name, masked, match.index + match[0].length)) return true;
  }
  return false;
}

/**
 * The block's masked source without what its node keeps as written, or draws from the
 * document's own proved definition: source pieces, raw blocks, formulas, definitions, and the
 * document's macros, headings and environments.
 */
function unaccountedSource(
  raw: string,
  node: JSONContent,
  proved: (name: string, at: number, literal?: string) => boolean,
  names: LatexDocumentNames,
): string {
  // Formulas are drawn by the math reader with the document's macros, and kept as written.
  let masked = callMask(raw).replace(MATH_TEXT, (math, environment?: string) => {
    if (!environment) return " ".repeat(math.length);
    const open = /^\\begin\s*\{[^{}]*\}/u.exec(math)![0];
    const close = /\\end\s*\{[^{}]*\}$/u.exec(math)![0];
    return open + " ".repeat(math.length - open.length - close.length) + close;
  });
  let cursor = 0;
  const blank = (text: string, keep?: (at: number) => boolean) => {
    const at = text ? raw.indexOf(text, cursor) : -1;
    if (at < 0 || (keep && !keep(at))) return;
    masked = masked.slice(0, at) + " ".repeat(text.length) + masked.slice(at + text.length);
    cursor = at + text.length;
  };
  const visit = (item: JSONContent) => {
    const attrs = item.attrs ?? {};
    const name = String(attrs.name ?? "");
    const itemRaw = String(attrs.raw ?? "");
    if (
      item.type === "heading" &&
      typeof attrs.latexCommand === "string" &&
      names.forwardsHeading(
        attrs.latexCommand,
        !!latexHeadingSource(String(attrs.latexSource ?? ""))?.shortTitle,
      )
    ) {
      const command = attrs.latexCommand;
      blank("\\" + command, (at) => !/[A-Za-z@]/u.test(raw[at + command.length + 1] ?? ""));
    }
    // Account for a forwarding opener only where this node actually read
    // it. A containing slide or minipage may also contain an unrelated list.
    if (item.type === "bulletList" || item.type === "orderedList") {
      const env = attrs.sourceMeta?.environment;
      if (typeof env === "string") {
        const opener = `\\begin{${env}}`;
        blank(opener, (at) => forwardedList(names, env, masked, at + opener.length));
      }
    }
    if (item.type === "latexInlineCommand" && name === LATEX_SOURCE_PIECE) return blank(itemRaw);
    if (item.type === "latexInlineCommand" && name === "proseMacro") {
      const call = LATEX_CONTROL_WORD.exec(itemRaw)?.[1] ?? "";
      const literal =
        itemRaw.trimEnd() === `\\${call}` && typeof attrs.linkText === "string"
          ? attrs.linkText
          : undefined;
      return blank(itemRaw, (at) => proved(call, at, literal));
    }
    if (item.type === "latexRawBlock" || isLatexBodyDefinition(item)) return blank(itemRaw);
    // A caption Visual cannot draw is shown as written, unless the image was read from it.
    const meta = attrs.sourceMeta as { captionLocked?: boolean; includeFrom?: number } | undefined;
    const caption = String(attrs.caption ?? "");
    const captionAt = itemRaw.indexOf(caption);
    const include = meta?.includeFrom ?? -1;
    if (meta?.captionLocked && !(include >= captionAt && include < captionAt + caption.length))
      blank(caption);
    const layout = attrs.layout as { kind?: string; environment?: string } | undefined;
    const head = /^\s*\\([A-Za-z@]+)/u.exec(raw.slice(cursor));
    if (item.type === "latexScientific" && layout?.kind === "macroHeading" && head)
      blank(`\\${head[1]!}`, (at) => proved(head[1]!, at));
    const opening = /^\s*\\begin\s*\{([^{}]+)\}/u.exec(raw.slice(cursor));
    const environment = layout?.kind === "environment" ? opening?.[1]?.trim() : undefined;
    if (environment) blank(opening![0].trim(), (at) => proved(environment, at));
    for (const child of item.content ?? []) visit(child);
    if (environment) blank(`\\end{${environment}}`, (at) => proved(`end${environment}`, at));
  };
  visit(node);
  return masked;
}

/**
 * Whether a block reads a name with a meaning Visual has not proved: one the document may
 * define, called outside what `node` keeps as written, with a meaning at the call other than
 * the built-in one (Rule T). `block` is the block's body offset, null where it is not known.
 */
export function readsUnprovedName(
  raw: string,
  node: JSONContent | null,
  block: number | null,
): boolean {
  const names = latexDocumentNamesInForce();
  if (!names) return false;
  const meaning = (name: string, at: number) =>
    names.meaning(name, block === null ? null : block + at, raw);
  const proved = (name: string, at: number, literal?: string) => {
    const current = meaning(name, at);
    if (current.kind !== "defined") return false;
    if (names.count(name) === 1) return true;
    // A later statement may replace a label. Keep an earlier preview only when it shows
    // exactly the literal text of the zero-argument definition in force at this call.
    return (
      current.definition?.args === 0 &&
      current.definition.body === literal &&
      !/[\\{}#$%&^_~\r\n]/u.test(literal)
    );
  };
  const masked = node ? unaccountedSource(raw, node, proved, names) : callMask(raw);
  // A name only ever created by the document has no built-in meaning for a reader to assume.
  // A reader draws a name from its built-in reading or from the document's lasting definition.
  const drawn = (name: string) => readerKnowsCommand(name) || names.names.has(name);
  // One definition in force is the meaning of a name it creates, or of a command no reader
  // or kernel reads as its own; every environment has a container reader.
  const unproved = namedCalls(masked, drawn).filter((call) => {
    if (
      call.environment &&
      call.name === "figure" &&
      (node?.attrs?.kind === "figure" || node?.attrs?.sourceMeta?.pairedImages) &&
      names.forwardsFigure()
    )
      return false;
    const found = meaning(call.name, call.at);
    return (
      found.kind === "unknown" ||
      (found.kind === "defined" &&
        !(
          (found.created || (!call.environment && !builtInReading(call.name))) &&
          names.count(call.name) === 1
        ))
    );
  });
  if (!unproved.length) return false;
  // A definition in the block names what it defines and stores text it does not run there.
  const spans = latexDefinitionSpans(masked);
  return unproved.some((call) => !spans.some(([from, to]) => from <= call.at && call.at < to));
}

/** Whether a reader or the kernel gives `name` a meaning of its own. */
export function builtInReading(name: string): boolean {
  return (
    readerKnowsCommand(name) ||
    READER_PRIMITIVES.has(name) ||
    KERNEL_PRIMITIVES.has(name) ||
    READER_INTERNALS.has(name)
  );
}

/** A body definition block shown as a zero-height control (see `withBodyDefinitions`). */
export function isLatexBodyDefinition(node: {
  type?: string | { name: string } | undefined;
  attrs?: Record<string, unknown> | null | undefined;
}): boolean {
  const type = typeof node.type === "string" ? node.type : node.type?.name;
  return (
    type === "latexRichPreview" &&
    node.attrs?.kind === "documentCommand" &&
    node.attrs.environment === "definition"
  );
}
