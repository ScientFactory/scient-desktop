/** Lossless, bounded argument and command scanning shared by authoring operations. */
export interface LatexSourceRange {
  from: number;
  to: number;
}
export interface LatexSourceArgument extends LatexSourceRange {
  open: number;
  end: number;
  value: string;
}

function skipSourceTrivia(source: string, at: number): number {
  while (at < source.length) {
    if (/\s/u.test(source[at]!)) at++;
    else if (source[at] === "%") {
      const end = source.indexOf("\n", at);
      if (end < 0) return source.length;
      at = end + 1;
    } else break;
  }
  return at;
}

export function latexSourceArgument(
  source: string,
  at: number,
  open = "{",
  close = "}",
): LatexSourceArgument | null {
  return sourceArgument(source, at, open, close, true);
}

/** A classic LaTeX [#1] parameter ends at the first unbraced ]. A second
 * [ is text, unlike a balanced option read by a document command. */
export function latexDelimitedOption(source: string, at: number): LatexSourceArgument | null {
  return sourceArgument(source, at, "[", "]", false);
}

function sourceArgument(
  source: string,
  at: number,
  open: string,
  close: string,
  nested: boolean,
): LatexSourceArgument | null {
  at = skipSourceTrivia(source, at);
  if (source[at] !== open) return null;
  const start = at;
  let depth = 1,
    braces = 0;
  for (at++; at < source.length; at++) {
    const ch = source[at];
    if (ch === "\\") at++;
    else if (ch === "%") {
      const newline = source.indexOf("\n", at);
      if (newline < 0) return null;
      at = newline;
    } else if (open === "[" && ch === "{") braces++;
    else if (open === "[" && ch === "}") {
      if (!braces) return null;
      braces--;
    } else if (nested && !braces && ch === open) depth++;
    else if (!braces && ch === close && --depth === 0)
      return {
        open: start,
        from: start + 1,
        to: at,
        end: at + 1,
        value: source.slice(start + 1, at),
      };
  }
  return null;
}

interface LatexLexicalFacts {
  commands: { name: string; from: number; to: number; depth: number }[];
  comments: LatexSourceRange[];
  literals: LatexSourceRange[];
  /** Inline literal commands whose end cannot be read; their masks are uncertain. */
  uncertain: LatexSourceRange[];
}

/** Definition arguments contain source to execute later, not active environments. */
export function latexDefinitionEnd(source: string, at: number, command: string): number {
  if (
    !/^(?:(?:new|renew|provide)command|DeclareRobustCommand|DeclareMathOperator|(?:new|renew)environment|(?:New|Renew|Provide|Declare)DocumentCommand|[gex]?def)$/u.test(
      command,
    )
  )
    return at;
  at = skipSourceTrivia(source, at);
  if (source[at] === "*") at = skipSourceTrivia(source, at + 1);
  if (/^[gex]?def$/u.test(command)) {
    const parameters = /^\s*\\(?:[A-Za-z@]+|[^\r\n])[^{}]*?(?=\{)/u.exec(source.slice(at));
    return parameters ? (latexSourceArgument(source, at + parameters[0].length)?.end ?? at) : at;
  }
  const name = latexSourceArgument(source, at);
  const unbraced = name ? null : /^\s*\\(?:[A-Za-z@]+|[^\r\n])/u.exec(source.slice(at));
  if (!name && !unbraced) return at;
  at = name?.end ?? at + unbraced![0].length;
  for (let index = 0; index < 2; index++) {
    const option = latexSourceArgument(source, at, "[", "]");
    if (!option) break;
    at = option.end;
  }
  const argumentsCount = /environment|DocumentCommand/u.test(command) ? 2 : 1;
  for (let index = 0; index < argumentsCount; index++) {
    const argument = latexSourceArgument(source, at);
    if (!argument) return at;
    at = argument.end;
  }
  return at;
}

/**
 * The balancing `}` of a brace argument read as typed, on one line, or null: how url and
 * hyperref read a top-level `\url{…}`, so `%` and `#` there are part of the address.
 */
export function latexVerbatimArgumentEnd(source: string, opening: number): number | null {
  for (let index = opening + 1, braces = 1; index < source.length; index++) {
    const ch = source[index];
    if (ch === "\n" || ch === "\r") return null;
    if (ch === "{") braces++;
    else if (ch === "}" && --braces === 0) return index;
  }
  return null;
}

const inlineLiterals = ["verb", "lstinline", "mintinline"];
const environments =
  /verbatim\*?|lstlisting|tcblisting|minted|Verbatim\*?|SaveVerbatim|filecontents\*?/u;
const literalEnvironment = new RegExp("^(?:" + environments.source + ")$", "u");
// With no comments, only whitespace can separate an opener from its name.
// A possible opener (even an escaped one) still goes through the scanner.
const possibleLiteral = new RegExp(
  String.raw`\\(?:url|${inlineLiterals.join("|")}|begin\s*\{(?:comment|alltt|${environments.source})\})`,
  "u",
);

function savedVerbatimOpening(source: string, from: number) {
  if (!source.startsWith("\\begin", from)) return null;
  const environment = latexSourceArgument(source, from + "\\begin".length);
  return environment?.value === "SaveVerbatim" ? environment : null;
}

function savedVerbatimClosingEnd(source: string, afterOpening: number): number {
  // Fancyvrb reads physical lines and checks the first end marker on each line.
  const endMarkers = /^[^\r\n]*?\\end\{/gmu;
  const nameAndBrace = "SaveVerbatim}";
  endMarkers.lastIndex = afterOpening;
  while (endMarkers.exec(source)) {
    if (source.startsWith(nameAndBrace, endMarkers.lastIndex))
      return endMarkers.lastIndex + nameAndBrace.length;
  }
  return source.length;
}

/** The end of a saved example at `from`, or undefined when there is no opener there. */
export function latexSavedVerbatimEnd(source: string, from: number): number | undefined {
  const opening = savedVerbatimOpening(source, from);
  return opening ? savedVerbatimClosingEnd(source, opening.end) : undefined;
}

/** Bounded lexical facts only: alltt retains active TeX unless a display consumer opts out. */
export function latexLexicalFacts(
  source: string,
  literalAlltt = false,
  opaqueEnvironments: readonly string[] = ["comment"],
): LatexLexicalFacts {
  const commands: LatexLexicalFacts["commands"] = [];
  const comments: LatexSourceRange[] = [],
    literals: LatexSourceRange[] = [],
    uncertain: LatexSourceRange[] = [];
  let depth = 0;
  let definitionTo = 0;
  // Skip runs of ordinary prose. A command consumes its escaped character
  // before it can be mistaken for a comment or a brace.
  const syntax = /[%{}]|\\([A-Za-z@]+|[^\r\n])/gu;
  for (let token; (token = syntax.exec(source));) {
    const at = token.index;
    const ch = source[at];
    if (ch === "%") {
      const end = source.slice(at).search(/[\r\n]/u);
      const to = end < 0 ? source.length : at + end;
      comments.push({ from: at, to });
      syntax.lastIndex = to;
    } else if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else {
      const name = token[1]!,
        end = syntax.lastIndex;
      commands.push({ name, from: at, to: end, depth });
      if (at >= definitionTo) {
        const to = latexDefinitionEnd(source, end, name);
        if (to > end) definitionTo = to;
      }
      // At the top level, url and hyperref read `\url{…}` as typed: `%` and `#` there are
      // address characters, not a comment. Inside another argument TeX has already read it.
      if (at >= definitionTo && name === "url" && depth === 0 && source[end] === "{") {
        const close = latexVerbatimArgumentEnd(source, end);
        if (close !== null) {
          literals.push({ from: end + 1, to: close });
          syntax.lastIndex = close + 1;
          continue;
        }
      }
      if (at >= definitionTo && inlineLiterals.includes(name)) {
        // Spaces may precede each argument and the delimiter. listings ends a brace form at
        // the first `}`, minted at the balancing `}`; `\verb` reads `{` as a delimiter.
        const gap = (index: number) => index + /^[\t ]*/u.exec(source.slice(index))![0].length;
        let start = gap(end + Number(name === "verb" && source[end] === "*"));
        const option =
          name !== "verb" && source[start] === "["
            ? latexSourceArgument(source, start, "[", "]")
            : null;
        if (option) start = gap(option.end);
        const language =
          name === "mintinline" && source[start] === "{"
            ? latexSourceArgument(source, start)
            : null;
        if (language) start = gap(language.end);
        const delimiter = source[start];
        let close =
          delimiter && !/\s/u.test(delimiter)
            ? source.indexOf(delimiter === "{" && name === "lstinline" ? "}" : delimiter, start + 1)
            : -1;
        if (delimiter === "{" && name === "mintinline") {
          close = -1;
          for (let index = start + 1, braces = 1; index < source.length; index++) {
            if (source[index] === "{") braces++;
            else if (source[index] === "}" && --braces === 0) {
              close = index;
              break;
            }
          }
        }
        const newline = source.indexOf("\n", start);
        const bounded = close >= 0 && (newline < 0 || close < newline);
        const to = bounded ? close + 1 : newline < 0 ? source.length : newline;
        // Masking to the line end is a guess; operations that need every use refuse it.
        if (!bounded) uncertain.push({ from: at, to });
        literals.push({ from: at, to });
        syntax.lastIndex = to;
        continue;
      }
      if (name === "begin" && at >= definitionTo) {
        const env = latexSourceArgument(source, end);
        if (
          env &&
          (literalEnvironment.test(env.value) ||
            (literalAlltt && env.value === "alltt") ||
            opaqueEnvironments.includes(env.value))
        ) {
          let to: number;
          if (env.value === "SaveVerbatim") to = savedVerbatimClosingEnd(source, env.end);
          else {
            const closing = `\\end{${env.value}}`;
            const close = source.indexOf(closing, env.end);
            to = close < 0 ? source.length : close + closing.length;
          }
          literals.push({ from: at, to });
          syntax.lastIndex = to;
          continue;
        }
      }
    }
  }
  return { commands, comments, literals, uncertain };
}

/** Comments and literal source are never command uses or declaration locations. */
export function latexSourceCommands(source: string) {
  return latexLexicalFacts(source).commands;
}

export function latexCommentRanges(source: string, literalAlltt = false): LatexSourceRange[] {
  return latexLexicalFacts(source, literalAlltt).comments;
}

/** Masks preserve both UTF-16 offsets and line endings. */
export function maskLatexSource(
  source: string,
  options: {
    literals?: boolean;
    literalAlltt?: boolean;
    opaqueEnvironments?: readonly string[];
  } = {},
): string {
  if (
    !source.includes("%") &&
    (!options.literals || (!options.opaqueEnvironments && !possibleLiteral.test(source)))
  )
    return source;
  const facts = latexLexicalFacts(source, options.literalAlltt, options.opaqueEnvironments);
  return maskFacts(source, facts, options.literals);
}

/** Project assembly needs both the mask and whether it can trust the literal boundaries. */
export function scanLatexLiterals(source: string) {
  if (!source.includes("%") && !possibleLiteral.test(source))
    return { masked: source, uncertain: false };
  const facts = latexLexicalFacts(source);
  return { masked: maskFacts(source, facts, true), uncertain: facts.uncertain.length > 0 };
}

function maskFacts(source: string, facts: LatexLexicalFacts, literals = false) {
  return maskLatexRanges(
    source,
    [...facts.comments, ...(literals ? facts.literals : [])].sort(
      (left, right) => left.from - right.from,
    ),
  );
}

/** For readers with their own comment and inline-code handling. */
export function maskLatexSavedVerbatim(source: string): string {
  if (!source.includes("{SaveVerbatim}")) return source;
  return maskLatexRanges(
    source,
    latexLexicalFacts(source).literals.filter(({ from }) => savedVerbatimOpening(source, from)),
  );
}

function maskLatexRanges(source: string, ranges: readonly LatexSourceRange[]): string {
  let result = "",
    cursor = 0;
  for (const range of ranges) {
    result +=
      source.slice(cursor, range.from) +
      source.slice(range.from, range.to).replace(/[^\r\n]/g, " ");
    cursor = range.to;
  }
  return cursor ? result + source.slice(cursor) : source;
}

export function latexWithoutComments(source: string): string {
  return maskLatexSource(source);
}

export function latexCommands(source: string) {
  return [...maskLatexSource(source, { literals: true }).matchAll(/\\([A-Za-z]+|[^\r\n])/gu)];
}

export function latexDocumentBoundary(
  source: string,
  commands = latexSourceCommands(source),
): { from: number; bodyFrom: number; bodyTo: number } | null {
  let boundary: { from: number; bodyFrom: number; bodyTo: number } | null = null;
  for (const command of commands) {
    if (command.depth !== 0) continue;
    if (boundary && command.name === "endinput") {
      boundary.bodyTo = command.from;
      break;
    }
    if (command.name !== "begin" && command.name !== "end") continue;
    const arg = latexSourceArgument(source, command.to);
    if (arg?.value !== "document") continue;
    if (!boundary && command.name === "begin")
      boundary = { from: command.from, bodyFrom: arg.end, bodyTo: source.length };
    else if (boundary && command.name === "end") {
      boundary.bodyTo = command.from;
      break;
    }
  }
  return boundary;
}

export function latexPreambleEnd(source: string): number {
  // Validate only the short prefix for ordinary documents. The full boundary
  // scanner remains the authority for unusual or adversarial preambles.
  let cursor = 0;
  for (let attempt = 0; attempt < 8; attempt++) {
    const at = source.indexOf("\\begin", cursor);
    if (at < 0) return source.length;
    const argument = latexSourceArgument(source, at + 6);
    if (
      argument?.value === "document" &&
      latexSourceCommands(source.slice(0, argument.end)).some(
        (command) => command.from === at && command.name === "begin" && command.depth === 0,
      )
    )
      return at;
    cursor = at + 6;
  }
  return latexDocumentBoundary(source)?.from ?? source.length;
}

/** Standard class font sizes and baselines, in TeX points. */
export function latexVisualFontMetrics(base: 10 | 11 | 12) {
  return {
    tiny: [base === 10 ? 5 : 6, base === 10 ? 6 : 7],
    scriptsize: [base === 10 ? 7 : 8, base === 10 ? 8 : 9.5],
    footnotesize: [
      base === 10 ? 8 : base === 11 ? 9 : 10,
      base === 10 ? 9.5 : base === 11 ? 11 : 12,
    ],
    small: [base === 10 ? 9 : base === 11 ? 10 : 10.95, base === 10 ? 11 : base === 11 ? 12 : 13.6],
    normalsize: [base === 11 ? 10.95 : base, base === 10 ? 12 : base === 11 ? 13.6 : 14.5],
    large: [base === 12 ? 14.4 : 12, base === 12 ? 18 : 14],
    Large: [base === 12 ? 17.28 : 14.4, base === 12 ? 22 : 18],
    LARGE: [base === 12 ? 20.74 : 17.28, base === 12 ? 25 : 22],
    huge: [base === 12 ? 24.88 : 20.74, base === 12 ? 30 : 25],
    Huge: [24.88, 30],
  } as const;
}

export const GUARDED_MAIN_FONT =
  /\\IfFontExistsTF\{([^{}]+)\}\{\\setmainfont(?:\[[^\]{}]*\])?\{\1\}\}\{\}/gu;

/**
 * Where TeX's next token starts when it skips spaces: past spaces, one line end and comments,
 * which end their line without a space; never past a blank line, TeX's `\par`, which a line end
 * right after a comment already is.
 */
export function latexSpacesEnd(source: string, at: number, to = source.length): number {
  let lineStart = false;
  for (;;) {
    while (at < to && (source[at] === " " || source[at] === "\t")) at++;
    if (at < to && source[at] === "%") {
      const end = source.indexOf("\n", at);
      if (end < 0 || end >= to) return to;
      at = end + 1;
      lineStart = true;
      continue;
    }
    if (
      !lineStart &&
      at < to &&
      (source[at] === "\n" || (source[at] === "\r" && source[at + 1] === "\n"))
    ) {
      lineStart = true;
      at += source[at] === "\r" ? 2 : 1;
      continue;
    }
    return at;
  }
}

/**
 * The spelling inside a braced path, before whitespace folding. TeX discards a
 * comment, the line ending and indentation on the next line. Use the original
 * source here, as a comment masked with spaces would select a different file.
 * Callers reject nonliteral paths (including a backslash before a percent sign).
 */
export function latexFileSpelling(raw: string): string {
  return raw.replace(/%[^\r\n]*(?:\r\n?|\n)[ \t]*/gu, "");
}

/**
 * A file name as TeX reads it from an include's argument: each run of spaces, tabs and line ends
 * is one space token, and none is left at either end.
 */
export function latexFileName(raw: string): string {
  return raw.replace(/[ \t\r\n]+/gu, " ").trim();
}

const COPIED_COMMAND = /\\let(?![A-Za-z@])\s*\\([A-Za-z@]+)\s*=?\s*\\([A-Za-z@]+)/gu;
const DEFINER_NAME =
  /^(?:[egx]?def|let|(?:new|renew|provide)command|DeclareRobustCommand|(?:New|Renew|Provide|Declare)(?:Expandable)?DocumentCommand|x?(?:patch|preto|appto)cmd|robustify)$/u;

/** A copy of a definer also accepts a command to change. Follow chains once, including
 * aliases declared in a different part of the project. A cycle alone defines nothing. */
export function latexDefinerAliases(masked: readonly string[]): ReadonlySet<string> {
  const copies = new Map<string, string[]>();
  const aliases = new Set<string>();
  for (const text of masked) {
    if (!text.includes("\\let")) continue;
    for (const match of text.matchAll(COPIED_COMMAND)) {
      const [, alias, original] = match;
      if (DEFINER_NAME.test(original!)) aliases.add(alias!);
      else {
        const list = copies.get(original!) ?? [];
        list.push(alias!);
        copies.set(original!, list);
      }
    }
  }
  for (const alias of aliases) for (const copy of copies.get(alias) ?? []) aliases.add(copy);
  return aliases;
}

/** Locate calls without treating the two names in a copy as calls themselves. */
export function* latexAliasedDefinitions(masked: string, aliases: ReadonlySet<string>) {
  if (aliases.size === 0) return;
  const tokens = /\\([A-Za-z@]+|[^\r\n])/gu;
  const target = /\*?\s*\{?\s*\\([A-Za-z@]+)/uy;
  const copy = new RegExp(COPIED_COMMAND.source, "uy");
  let token: RegExpExecArray | null;
  while ((token = tokens.exec(masked))) {
    if (token[1] === "let") {
      copy.lastIndex = token.index;
      if (copy.test(masked)) tokens.lastIndex = copy.lastIndex;
    } else if (aliases.has(token[1]!)) {
      target.lastIndex = tokens.lastIndex;
      const match = target.exec(masked);
      if (match) yield { index: token.index, end: target.lastIndex, name: match[1]! };
    }
  }
}

const DEFINERS =
  /\\(?:[egx]?def|let|newcommand|renewcommand|providecommand|DeclareRobustCommand|(?:New|Renew|Provide|Declare)(?:Expandable)?DocumentCommand|DeclareMathOperator|DeclarePairedDelimiter[A-Za-z]*|[bh]mdefine|DeclareBoldMathCommand(?:\s*\[[^\]]*\])?|NewCommandCopy|RenewCommandCopy|DeclareCommandCopy|newrobustcmd|renewrobustcmd|providerobustcmd|letcs|x?(?:patch|preto|appto)cmd|robustify|cs_(?:(?:new|set|gset)(?:_protected)?(?:_nopar)?(?::N[A-Za-z]*|_eq:NN)|generate_variant:Nn))\*?\s*\{?\s*\\([A-Za-z@]+)/gu;

// etoolbox and the kernel also name the command as letters: `\csdef{name}`, `\cslet{name}`,
// `\@namedef{name}`, and `\expandafter\def\csname name\endcsname`.
const LITERAL_DEFINERS =
  /\\(?:cs[egx]?def|cslet|csletcs|csundef|@namedef|cs_(?:new|set|gset)(?:_protected)?(?:_nopar)?:c[A-Za-z]*)\s*\{\s*([A-Za-z@]+)\s*\}|\\expandafter\s*(?:\\(?:global|long|protected)\s*)*\\(?:[egx]?def|let|newcommand|renewcommand|providecommand)\*?\s*\{?\s*\\csname\s*([A-Za-z@]+)\s*\\endcsname/gu;

// Forms that error on, or keep, a name already defined never change a built-in command.
const FRESH_DEFINER =
  /^\\(?:newcommand|providecommand|(?:New|Provide)(?:Expandable)?DocumentCommand|DeclareMathOperator|DeclarePairedDelimiter[A-Za-z]*|NewCommandCopy|newrobustcmd|providerobustcmd)|^\\expandafter[^]*\\(?:newcommand|providecommand)/u;

/** Every command name the masked preamble defines, however it is defined. */
export function latexPreambleDefinedNames(maskedPreamble: string): ReadonlySet<string> {
  return new Set(latexDefinitionSites(maskedPreamble).map((site) => site.name));
}

/**
 * Where masked source defines a command, however it is defined, and the name it defines;
 * `overrides` when the form can replace a command already defined, as a built-in one.
 */
export function latexDefinitionSites(
  masked: string,
): { name: string; index: number; overrides: boolean }[] {
  return [
    ...Array.from(latexAliasedDefinitions(masked, latexDefinerAliases([masked])), (site) => ({
      name: site.name,
      index: site.index,
      overrides: true,
    })),
    ...Array.from(
      masked.matchAll(/\\AddToHook(?:Next)?\s*\{\s*cmd\/([A-Za-z@]+)\//gu),
      (match) => ({
        name: match[1]!,
        index: match.index,
        overrides: true,
      }),
    ),
    ...Array.from(masked.matchAll(DEFINERS), (match) => ({
      name: match[1]!,
      index: match.index,
      overrides: !FRESH_DEFINER.test(match[0]),
    })).filter((site) => site.name !== "csname"),
    ...Array.from(masked.matchAll(LITERAL_DEFINERS), (match) => ({
      name: (match[1] ?? match[2])!,
      index: match.index,
      overrides: !FRESH_DEFINER.test(match[0]),
    })),
  ].sort((left, right) => left.index - right.index);
}

const ownNames = new Map<string, ReadonlySet<string>>();

/**
 * Every command name `source` defines or redefines itself, in its preamble or body. Such a
 * name is the document's own command, not the class's: Visual never reads it as a title-block
 * line, a letter line or another class declaration.
 */
export function latexDocumentOwnNames(source: string): ReadonlySet<string> {
  const known = ownNames.get(source);
  if (known) return known;
  const names = latexPreambleDefinedNames(maskLatexSource(source, { literals: true }));
  if (ownNames.size >= 8) ownNames.delete(ownNames.keys().next().value!);
  ownNames.set(source, names);
  return names;
}

// The documented tests of ifthen, etoolbox and xifthen that read their branches as arguments,
// as the manuals list them: no `\fi` closes them.
const ARGUMENT_TESTS = new Set([
  "ifthenelse",
  "ifdef",
  "ifundef",
  "ifcsdef",
  "ifcsundef",
  "ifdefmacro",
  "ifcsmacro",
  "ifdefempty",
  "ifcsempty",
  "ifdefvoid",
  "ifcsvoid",
  "ifdefstring",
  "ifcsstring",
  "ifdefequal",
  "ifcsequal",
  "ifblank",
  "ifstrequal",
  "ifstrempty",
  "ifbool",
  "iftoggle",
  "ifboolexpr",
  "ifboolexpe",
  "ifnumcomp",
  "ifnumequal",
  "ifnumgreater",
  "ifnumless",
  "ifnumodd",
  "ifdimcomp",
  "ifdimequal",
  "ifdimgreater",
  "ifdimless",
]);

/** Whether `\name` is a documented argument test, read as a command before a brace group. */
export function latexArgumentTest(name: string): boolean {
  return ARGUMENT_TESTS.has(name);
}

const flags = new Map<string, ReadonlySet<string>>();

/** The names `\newif` declares in `source`, its target read past spaces and comments. */
function newifNames(source: string): ReadonlySet<string> {
  const known = flags.get(source);
  if (known) return known;
  const names = new Set<string>();
  for (const match of maskLatexSource(source).matchAll(/\\newif(?![A-Za-z@])/gu)) {
    const at = latexSpacesEnd(source, match.index + match[0].length);
    const name = /^\\([A-Za-z@]+)/u.exec(source.slice(at, at + 256));
    if (name) names.add(name[1]!);
  }
  if (flags.size >= 8) flags.delete(flags.keys().next().value!);
  flags.set(source, names);
  return names;
}

/** A test whose missing closing \fi cannot be explained by an unknown text macro. */
export function latexKnownConditional(name: string, source: string): boolean {
  return (
    /^(?:if|if(?:x|cat|num|dim|odd|vmode|hmode|mmode|inner|void|hbox|vbox|eof|true|false|case|defined|csname|fontchar|primitive|incsname|pdf|pdfabsnum|pdfabsdim|xetex|luatex|PDFTeX|XeTeX|LuaTeX|tutex|TUTeX))$/u.test(
      name,
    ) || newifNames(source).has(name)
  );
}

/**
 * Whether `\name`, ending at `at` in `source` (comments kept), opens a conditional closed by
 * `\fi`: every `\if…` but `\iff` and an argument test before a brace group, unless the project's
 * own text (`own`) declares it with `\newif`, defines it or lets it.
 */
export function latexOpensConditional(
  name: string,
  source: string,
  at: number,
  own: () => string,
): boolean {
  if (!/^if[A-Za-z@]*$/u.test(name) || name === "iff") return false;
  if (!ARGUMENT_TESTS.has(name) || source[latexSpacesEnd(source, at)] !== "{") return true;
  const text = own();
  return latexDocumentOwnNames(text).has(name) || newifNames(text).has(name);
}
