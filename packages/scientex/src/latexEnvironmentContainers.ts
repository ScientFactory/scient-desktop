import type { JSONContent } from "./nodes";
import { latexBlockSwitchRun } from "./latexBlockSwitches";
import { latexContentWrapper } from "./latexContentLayouts";
import type { LatexExamSetup } from "./latexExamLists";
import { latexLanguageDirection } from "./latexLanguage";
import { inlineLatexLiteral, LATEX_LITERAL_BLOCK_ENVIRONMENTS } from "./latexLiteral";
import { latexSourceArgument, latexWithoutComments } from "./latexSourceSyntax";

/**
 * An environment Visual has no rule for, shown as a quiet container whose body is ordinary
 * content. The `\begin` line with its arguments and the `\end` line are protected source:
 * they are never rewritten, and only Source changes them. Nothing here evaluates TeX.
 */
const LATEX_ENVIRONMENT_CONTAINER = "environment";

const SIZES = new Set([
  "tiny",
  "scriptsize",
  "footnotesize",
  "small",
  "normalsize",
  "large",
  "Large",
  "LARGE",
  "huge",
  "Huge",
]);

/**
 * Environments whose body is not a plain run of blocks (mathematics, alignments, pictures,
 * literal text, floats, lists, slides) or whose body TeX does not print where it stands
 * (comments, answers collected for elsewhere, saved boxes). Their own adapters decide;
 * otherwise they stay exact source.
 */
const OWNED_ENVIRONMENTS = new Set([
  "document",
  "abstract",
  "thebibliography",
  "titlepage",
  "minipage",
  "quote",
  "center",
  "flushleft",
  "flushright",
  "itemize",
  "enumerate",
  "description",
  "list",
  "trivlist",
  "compactitem",
  "compactenum",
  "compactdesc",
  "asparaitem",
  "asparaenum",
  "asparadesc",
  "inparaitem",
  "inparaenum",
  "inparadesc",
  "easylist",
  "tasks",
  "dinglist",
  "dingautolist",
  "tabbing",
  "lrbox",
  "alltt",
  "comment",
  "hide",
  "hidden",
  "ignore",
  "frame",
  "block",
  "alertblock",
  "exampleblock",
  "columns",
  "column",
  "onlyenv",
  "altenv",
  "overlayarea",
  "overprint",
  "actionenv",
  "beamercolorbox",
  "beamerboxesrounded",
  "CD",
  "prooftree",
  "bprooftree",
  "forest",
  // Literal examples can look like ordinary prose. Keep the original delimiters
  // and spacing together even if the body happens to parse as a paragraph.
  "forestexample",
  "LTXexample",
  "xy",
  "dot2tex",
  "asy",
  "asydef",
  "gnuplot",
  "mpost",
  "overpic",
  "scope",
  "Highlighting",
  "Sinput",
  "Soutput",
  "Schunk",
  "knitrout",
  "tcolorbox",
  "tcblisting",
  "tcboutputlisting",
  // The exam class's lists of questions, parts and choices.
  "questions",
  "parts",
  "subparts",
  "subsubparts",
  "choices",
  "checkboxes",
  "oneparchoices",
  "oneparcheckboxes",
]);

/**
 * Name fragments that announce mathematics, alignments, pictures, floats or literal text, or
 * answers a class may print, replace with blank lines or a box, or leave out. The solutions
 * `solutionContainer` knows are drawn as solution boxes instead.
 */
const OWNED_NAME =
  /solution|answer|verbatim|listing|minted|code|comment|filecontents|tabular|tabu$|tblr|array|matrix|table|figure|float|picture|tikz|pgf|plot|axis|circuit|equation|eqn|align|gather|multline|math|split|cases|dmath|dgroup|dseries|ieee|sage|python|luacode|^lua|^py|frame$/iu;

/**
 * `elsewhere`: a wrapper whose body TeX writes to a file or skips (`\Newassociation`,
 * `\excludecomment`), so it does not print where it stands.
 */
type DefinitionKind = "plain" | "opaque" | "statement" | "elsewhere";

/** The exam class's solutions: printed with answers, otherwise blank space, lines, a box or a grid. */
const EXAM_SOLUTIONS = new Set([
  "solution",
  "solutionorlines",
  "solutionorbox",
  "solutionordottedlines",
  "solutionorgrid",
]);

/** Names books and classes give solutions and answers. */
const ANSWER_NAMES = new Set(["solution", "solutions", "answer", "answers", "sol", "soln", "ans"]);

/** An opening argument: `o` an optional `[…]`, `m` a mandatory braced group. */
type ArgumentKind = "o" | "m";

export interface LatexEnvironmentDefinition {
  readonly kind: DefinitionKind;
  /** The arguments the opening takes, when the definition states them; null when unknown. */
  readonly signature: readonly ArgumentKind[] | null;
  /** xparse optional arguments must follow without spaces; LaTeX's skip them. */
  readonly spacedOptional: boolean;
}

/** Macro code that shows a definition is more than a wrapper around ordinary blocks. */
const OPAQUE_CODE =
  /\\(?:verbatim|Verbatim|lstlisting|comment|endcomment|lrbox|endlrbox|sbox|savebox|setbox|BODY|catcode|makeatletter|write|immediate|openout|Collect@Body|collect@body|@gobble|gobble|phantom|hphantom|vphantom|toks|csname|expandafter|tabular|tabularx|array|tikzpicture|picture|equation|align|gather|multline|eqnarray|displaymath|item@|if[A-Za-z@]*|unless|halign|valign|vbox|vtop|hbox|lstset|obeylines|obeyspaces|obeycr|obeytabs|everypar|endlinechar|newlinechar|active|lccode|uccode|sfcode|mathcode|scantokens|detokenize|dospecials|@vobeyspaces|@noligs|@sanitize)(?![A-Za-z@])|\\(?:let|g?def|e?def|xdef|(?:re)?newcommand\*?\s*\{?)\s*\\par(?![A-Za-z@])|(?<!\\)\$|\\\[|\\\(|(?<!\\)&|\\begin\s*\{(?:verbatim|Verbatim|lstlisting|minted|comment|tabular|tabularx|tabular\*|array|tikzpicture|picture|equation|align|gather|multline|eqnarray|displaymath|math|lrbox|itemize|enumerate|description|list|trivlist)\*?\}/u;

/**
 * How each definition command states its environment: the argument form after the name
 * (`count` for LaTeX's `[n][default]`, `spec` for an xparse specification, `options` for one
 * optional argument), or a fixed kind.
 */
const DEFINITIONS: Readonly<
  Record<string, DefinitionKind | "code" | "documentCode" | "count" | "spec" | "options" | "none">
> = {
  newenvironment: "code",
  renewenvironment: "code",
  provideenvironment: "code",
  NewDocumentEnvironment: "documentCode",
  RenewDocumentEnvironment: "documentCode",
  ProvideDocumentEnvironment: "documentCode",
  DeclareDocumentEnvironment: "documentCode",
  NewEnviron: "opaque",
  RenewEnviron: "opaque",
  newtheorem: "statement",
  declaretheorem: "statement",
  newmdtheoremenv: "statement",
  newtcbtheorem: "statement",
  spnewtheorem: "statement",
  lstnewenvironment: "opaque",
  DefineVerbatimEnvironment: "opaque",
  CustomVerbatimEnvironment: "opaque",
  RecustomVerbatimEnvironment: "opaque",
  newminted: "opaque",
  newtcblisting: "opaque",
  renewtcblisting: "opaque",
  NewTCBListing: "opaque",
  DeclareTCBListing: "opaque",
  excludecomment: "elsewhere",
  specialcomment: "opaque",
  generalcomment: "opaque",
  includecomment: "none",
  newlist: "opaque",
  renewlist: "opaque",
  newfloat: "opaque",
  DeclareFloatingEnvironment: "opaque",
  newtcolorbox: "count",
  renewtcolorbox: "count",
  NewTColorBox: "spec",
  RenewTColorBox: "spec",
  DeclareTColorBox: "spec",
  ProvideTColorBox: "spec",
  newmdenv: "options",
  surroundwithmdframed: "opaque",
};

/** The commands that `latexEnvironmentContainerDefinitions` reads a definition from. */
export const LATEX_ENVIRONMENT_DEFINERS: ReadonlySet<string> = new Set([
  ...Object.keys(DEFINITIONS),
  "newassociation",
  "Newassociation",
]);

/** Standard wrappers whose body is ordinary prose, though Visual gives them their own rules. */
const PROSE_WRAPPERS = new Set([
  "quote",
  "quotation",
  "verse",
  "center",
  "flushleft",
  "flushright",
]);

/** LaTeX's `[n][default]` after the name: n arguments, the first optional with a default. */
function countSignature(source: string, at: number) {
  const count = latexSourceArgument(source, at, "[", "]");
  if (!count) return { end: at, signature: [] as ArgumentKind[] };
  const value = Number(count.value.trim());
  if (!Number.isInteger(value) || value < 0 || value > 9) return null;
  const optional = latexSourceArgument(source, count.end, "[", "]");
  if (optional && value === 0) return null;
  const signature: ArgumentKind[] = Array.from({ length: value }, (_, index) =>
    optional && index === 0 ? "o" : "m",
  );
  return { end: optional?.end ?? count.end, signature };
}

/**
 * An xparse argument specification as opening arguments: only `m`, `o` and `O{…}`, each
 * optionally long (`+`). Anything else (a collected body `b`, verbatim, stars, tokens,
 * delimiters, embellishments) is beyond a plain wrapper.
 */
function specSignature(spec: string): ArgumentKind[] | null {
  const signature: ArgumentKind[] = [];
  let at = 0;
  for (;;) {
    at += /^\s*\+?\s*/u.exec(spec.slice(at))![0].length;
    if (at >= spec.length) return signature;
    const kind = spec[at]!;
    if (kind === "m") signature.push("m");
    else if (kind === "o") signature.push("o");
    else if (kind === "O") {
      const value = latexSourceArgument(spec, at + 1);
      if (!value) return null;
      signature.push("o");
      at = value.end;
      continue;
    } else return null;
    at++;
  }
}

interface CollectedDefinition {
  readonly kind: DefinitionKind | null;
  readonly code: string;
  readonly signature: readonly ArgumentKind[] | null;
  readonly spacedOptional: boolean;
}

/**
 * What the preamble shows about each environment it defines. A definition read here is
 * never run; anything beyond a wrapper of ordinary declarations marks the name opaque. A
 * wrapper around another environment is classified once every definition is known.
 */
export function latexEnvironmentContainerDefinitions(
  preamble: string,
): ReadonlyMap<string, LatexEnvironmentDefinition> {
  const source = latexWithoutComments(preamble);
  const collected = new Map<string, CollectedDefinition>();
  const opaque: CollectedDefinition = {
    kind: "opaque",
    code: "",
    signature: null,
    spacedOptional: true,
  };
  const pattern = new RegExp(`\\\\(${Object.keys(DEFINITIONS).join("|")})(?![A-Za-z@])\\*?`, "gu");
  for (const match of source.matchAll(pattern)) {
    const form = DEFINITIONS[match[1]!]!;
    let at = match.index + match[0].length;
    // tcolorbox and mdframed take their own options before the name.
    for (let count = 0; count < 2; count++) {
      const leading = latexSourceArgument(source, at, "[", "]");
      if (!leading) break;
      at = leading.end;
    }
    const name = latexSourceArgument(source, at);
    if (!name) continue;
    at = name.end;
    const names = name.value
      .split(",")
      .map((value) => value.trim())
      .filter((value) => /^[A-Za-z@]+\*?$/u.test(value));
    if (!names.length) continue;
    let definition: CollectedDefinition = opaque;
    if (form === "code" || form === "count") {
      const counted = countSignature(source, at);
      const begin = counted && latexSourceArgument(source, counted.end);
      const end = form === "code" && begin ? latexSourceArgument(source, begin.end) : null;
      if (counted && begin && (form === "count" || end))
        definition = {
          kind: null,
          code: form === "code" ? begin.value + end!.value : "",
          signature: counted.signature,
          spacedOptional: true,
        };
    } else if (form === "documentCode" || form === "spec") {
      const spec = latexSourceArgument(source, at);
      const signature = spec && specSignature(spec.value);
      const begin = spec && latexSourceArgument(source, spec.end);
      const end = form === "documentCode" && begin ? latexSourceArgument(source, begin.end) : null;
      if (signature && begin && (form === "spec" || end))
        definition = {
          kind: null,
          code: form === "documentCode" ? begin.value + end!.value : "",
          signature,
          spacedOptional: false,
        };
    } else if (form === "options")
      definition = { kind: "plain", code: "", signature: ["o"], spacedOptional: true };
    else if (form === "none")
      definition = { kind: "plain", code: "", signature: [], spacedOptional: true };
    else definition = { kind: form, code: "", signature: null, spacedOptional: true };
    for (const item of names) collected.set(item, definition);
  }
  // \Newassociation{input}{output}{file}: the first name is the environment in the document,
  // whose body is written to the file; the second is what the file uses.
  for (const match of source.matchAll(
    /\\[Nn]ewassociation\s*\{([A-Za-z@]+\*?)\}\s*\{([A-Za-z@]+\*?)\}/gu,
  )) {
    collected.set(match[1]!, { ...opaque, kind: "elsewhere" });
    collected.set(match[2]!, opaque);
  }
  // \def\name or \let\name together with \endname defines an environment by hand.
  for (const match of source.matchAll(/\\(?:g|e|x)?(?:def|let)\s*\\end([A-Za-z@]+)/gu))
    collected.set(match[1]!, opaque);
  const definitions = new Map<string, LatexEnvironmentDefinition>();
  const resolving = new Set<string>();
  const resolve = (name: string): DefinitionKind | undefined => {
    const known = definitions.get(name);
    if (known) return known.kind;
    const item = collected.get(name);
    if (!item) return undefined;
    // A definition that wraps itself, directly or through others, is not a plain wrapper.
    if (resolving.has(name)) return "opaque";
    resolving.add(name);
    const kind = item.kind ?? definitionCode(item.code, resolve);
    resolving.delete(name);
    definitions.set(name, { kind, signature: item.signature, spacedOptional: item.spacedOptional });
    return kind;
  };
  for (const name of collected.keys()) resolve(name);
  return definitions;
}

function definitionCode(
  code: string,
  resolve: (name: string) => DefinitionKind | undefined,
): DefinitionKind {
  if (OPAQUE_CODE.test(code)) return "opaque";
  // A wrapper around another environment is only as plain as that environment.
  for (const nested of code.matchAll(/\\begin\s*\{([^{}]+)\}/gu)) {
    const name = nested[1]!.trim();
    if (PROSE_WRAPPERS.has(name)) continue;
    if (OWNED_ENVIRONMENTS.has(name) || OWNED_NAME.test(name)) return "opaque";
    // A definition read later in the preamble counts too; one from a package is unknown here.
    const nestedKind = resolve(name);
    if (nestedKind !== undefined && nestedKind !== "plain") return "opaque";
  }
  return "plain";
}

/**
 * Language passages belong to the direction adapter. One it does not open (an option form, an
 * unknown language, a right-to-left language environment) stays source: a generic box would
 * show it left to right.
 */
const LANGUAGE_ENVIRONMENTS = new Set(["otherlanguage", "english", "hebrew", "LTR", "RTL"]);

/** True when a name belongs to another adapter or announces content that is not prose. */
function latexEnvironmentIsOwned(environment: string): boolean {
  const name = environment.replace(/\*$/u, "");
  return (
    LANGUAGE_ENVIRONMENTS.has(name) ||
    latexLanguageDirection(name) === "rtl" ||
    OWNED_ENVIRONMENTS.has(name) ||
    OWNED_ENVIRONMENTS.has(environment) ||
    LATEX_LITERAL_BLOCK_ENVIRONMENTS.has(environment) ||
    OWNED_NAME.test(name)
  );
}

/** The end of `\begin{name}…\end{name}` starting at `from`, by name and nesting. */
function environmentEnd(source: string, from: number, depth = 0): number | null {
  if (depth > 64) return null;
  const opening = /^\\begin\{([^{}]+)\}/u.exec(source.slice(from));
  if (!opening) return null;
  const name = opening[1]!;
  const closing = `\\end{${name}}`;
  if (
    LATEX_LITERAL_BLOCK_ENVIRONMENTS.has(name) ||
    /verbatim|comment|lstlisting|minted/iu.test(name)
  ) {
    const end = source.indexOf(closing, from + opening[0].length);
    return end < 0 ? null : end + closing.length;
  }
  for (let at = from + opening[0].length; at < source.length; at++) {
    const literal = inlineLatexLiteral(source, at);
    if (literal) {
      at = literal.end - 1;
      continue;
    }
    if (source[at] === "%") {
      const newline = source.indexOf("\n", at);
      if (newline < 0) return null;
      at = newline;
    } else if (source.startsWith(closing, at)) return at + closing.length;
    else if (source.startsWith("\\begin{", at)) {
      const end = environmentEnd(source, at, depth + 1);
      if (end === null) return null;
      at = end - 1;
    } else if (source.startsWith("\\end{", at)) return null;
    else if (source[at] === "\\") at++;
  }
  return null;
}

/**
 * Commands that change how TeX reads the following characters or lines, that decide by
 * condition what TeX reads at all (an `\\end` inside a false branch is not the end), that end
 * an alignment row, or that end the document.
 */
const SYNTAX_CHANGES =
  /^(?:catcode|makeatletter|makeatother|verbatim|endverbatim|if[A-Za-z@]*|unless|fi|else|or|csname|endcsname|expandafter|obeylines|obeyspaces|obeycr|obeytabs|everypar|endlinechar|newlinechar|scantokens|cr|crcr|tabularnewline|begin@document|enddocument|documentclass|usepackage)$/u;

/**
 * Whether the body is ordinary content at its own level: balanced groups, explicit groups
 * and nested environments, inline or display formulas, but no alignment `&` or row ending
 * `\\\\`, no script characters or parameters outside a formula, and no syntax changes.
 */
function ordinaryBody(body: string, environment = "", allowLineBreaks = false): boolean {
  let depth = 0;
  let groups = 0;
  const skipTo = (closing: string, from: number) => {
    for (let at = from; at < body.length; at++) {
      if (body[at] === "%") {
        const newline = body.indexOf("\n", at);
        if (newline < 0) return -1;
        at = newline;
      } else if (body.startsWith(closing, at)) return at + closing.length;
      else if (body[at] === "\\") at++;
    }
    return -1;
  };
  for (let at = 0; at < body.length; at++) {
    const character = body[at]!;
    const literal = character === "\\" ? inlineLatexLiteral(body, at) : null;
    if (literal) {
      at = literal.end - 1;
      continue;
    }
    if (character === "%") {
      const newline = body.indexOf("\n", at);
      if (newline < 0) break;
      at = newline;
      continue;
    }
    if (character === "\\") {
      if (body.startsWith("\\begin{", at)) {
        const end = environmentEnd(body, at);
        if (end === null) return false;
        at = end - 1;
        continue;
      }
      if (body.startsWith("\\end{", at)) return false;
      const math = body.startsWith("\\[", at) ? "\\]" : body.startsWith("\\(", at) ? "\\)" : null;
      if (math) {
        const end = skipTo(math, at + 2);
        if (end < 0) return false;
        at = end - 1;
        continue;
      }
      // A row ending: in a wrapper of a grid, the body is cells, not lines of text. Inside a
      // declaration's argument in Elsevier's frontmatter (`\title{…\\…}`) it breaks a line.
      if (
        body[at + 1] === "\\" &&
        !allowLineBreaks &&
        !(environment === "frontmatter" && depth > 0)
      )
        return false;
      const command = /^\\([A-Za-z@]+)/u.exec(body.slice(at));
      if (command) {
        const name = command[1]!;
        if (SYNTAX_CHANGES.test(name)) return false;
        // Underscores in literal keys are data, not unpaired math scripts.
        // Skip only the key and leave the surrounding prose under inspection.
        if (/^(?:label|ref|eqref|pageref|autoref|cref|Cref|cite)$/u.test(name)) {
          const key = latexSourceArgument(body, at + command[0].length);
          if (key && /^[A-Za-z0-9:._,+/-]+$/u.test(key.value)) {
            at = key.end - 1;
            continue;
          }
        }
        if (name === "begingroup" || name === "bgroup") groups++;
        else if ((name === "endgroup" || name === "egroup") && --groups < 0) return false;
        at += command[0].length - 1;
      } else at++;
      continue;
    }
    if (character === "$") {
      const display = body[at + 1] === "$";
      const end = skipTo(display ? "$$" : "$", at + (display ? 2 : 1));
      if (end < 0) return false;
      at = end - 1;
      continue;
    }
    if (character === "{") depth++;
    else if (character === "}" && --depth < 0) return false;
    else if (character === "&" || character === "^" || character === "_" || character === "#")
      return false;
  }
  return depth === 0 && groups === 0;
}

export interface LatexEnvironmentContainerRange {
  readonly environment: string;
  /** A solution or answer, and whether it prints here: null when that is unknown. */
  readonly solution?: { readonly printed: boolean | null; readonly withAnswers?: true };
  /** Body start: the opening line and its arguments end here. */
  readonly from: number;
  /** Body end: the `\end{…}` line starts here. */
  readonly to: number;
  /** The arguments read on the opening line, as written (comments removed). */
  readonly arguments: string;
}

/**
 * The opening's arguments are the balanced `[…]` and `{…}` groups on the `\begin` line. An
 * optional `[…]` may also start the next line, as TeX finds it there; a brace group on a later
 * line is body content. A group that does not close makes the whole block stay source.
 */
function openingEnd(source: string, from: number, limit: number): number | null {
  let at = from;
  let crossed = false;
  for (;;) {
    let next = at + /^[\t ]*/u.exec(source.slice(at))![0].length;
    if (source[next] === "%" || source[next] === "\r" || source[next] === "\n") {
      if (crossed) return at;
      const newline = source.indexOf("\n", next);
      if (newline < 0 || newline >= limit) return at;
      const line = /^[\t ]*/u.exec(source.slice(newline + 1))![0];
      if (source[newline + 1 + line.length] !== "[") return at;
      crossed = true;
      next = newline + 1 + line.length;
    }
    const open = source[next];
    if (open !== "[" && (open !== "{" || crossed)) return at;
    const group = latexSourceArgument(source, next, open, open === "[" ? "]" : "}");
    if (!group || group.end > limit || /\r?\n[\t ]*\r?\n/u.test(group.value)) return null;
    at = group.end;
  }
}

/**
 * Where an argument may start: TeX skips spaces, one line break and comments, but an empty
 * line is a paragraph token, which no plain wrapper takes as an argument.
 */
function argumentStart(source: string, from: number, limit: number) {
  let at = from;
  let spaced = false;
  let lineStart = false;
  while (at < limit) {
    const character = source[at];
    if (character === " " || character === "\t" || character === "\r") at++;
    else if (character === "\n") {
      if (lineStart) return { at, blank: true, spaced: true };
      lineStart = true;
      at++;
    } else if (character === "%") {
      const newline = source.indexOf("\n", at);
      if (newline < 0 || newline >= limit) return { at: limit, blank: true, spaced: true };
      lineStart = true;
      at = newline + 1;
    } else return { at, blank: false, spaced };
    spaced = true;
  }
  return { at, blank: true, spaced };
}

/**
 * The opening's end when the definition states its arguments: exactly those, wherever TeX
 * finds them, and nothing more. Null when TeX might read them differently.
 */
function boundOpening(
  source: string,
  from: number,
  limit: number,
  definition: LatexEnvironmentDefinition,
): number | null {
  let at = from;
  for (const kind of definition.signature ?? []) {
    const start = argumentStart(source, at, limit);
    const open = kind === "o" ? "[" : "{";
    if (start.blank || source[start.at] !== open) {
      if (kind === "o") continue;
      // A mandatory argument without braces is one token TeX takes from the body.
      return null;
    }
    if (kind === "o" && start.spaced && !definition.spacedOptional) return null;
    const group = latexSourceArgument(source, start.at, open, kind === "o" ? "]" : "}");
    if (!group || group.end > limit || /\r?\n[\t ]*\r?\n/u.test(group.value)) return null;
    at = group.end;
  }
  return at;
}

/**
 * The generic container for one complete `\begin{name}…\end{name}` block, or null when the
 * name, its definition or its body says it is not a plain wrapper.
 */
export function latexEnvironmentContainer(
  source: string,
  definitions?: ReadonlyMap<string, LatexEnvironmentDefinition>,
  exam?: LatexExamSetup | null,
  loaded?: ReadonlySet<string>,
): LatexEnvironmentContainerRange | null {
  const opening = /^\\begin\{([A-Za-z@]+\*?)\}/u.exec(source);
  if (!opening) return null;
  const environment = opening[1]!;
  const solution = solutionContainer(environment, definitions, exam);
  const posterColumns =
    (environment === "columns" || environment === "subcolumns") &&
    loaded?.has("tikzposter") &&
    !definitions?.has(environment);
  const letterhead =
    environment === "letterhead" && loaded?.has("uvaletter") && !definitions?.has(environment);
  if (!solution && !posterColumns && latexEnvironmentIsOwned(environment)) return null;
  const letter =
    environment === "letter" &&
    !definitions?.has(environment) &&
    (loaded?.has("letter") || loaded?.has("dinbrief") || loaded?.has("scrlttr2"));
  const poster =
    environment === "poster" &&
    (loaded?.has("xebaposter") || loaded?.has("baposter")) &&
    !definitions?.has(environment);
  const definition: LatexEnvironmentDefinition | undefined = poster
    ? { kind: "plain", signature: ["m", "m", "m", "m", "m"], spacedOptional: false }
    : (solution?.definition ?? definitions?.get(environment));
  if (definition && definition.kind !== "plain") return null;
  const closing = `\\end{${environment}}`;
  if (!source.endsWith(closing) || environmentEnd(source, 0) !== source.length) return null;
  const to = source.length - closing.length;
  const from = definition?.signature
    ? boundOpening(source, opening[0].length, to, definition)
    : openingEnd(source, opening[0].length, to);
  if (from === null) return null;
  const body = source.slice(from, to);
  if (!ordinaryBody(body, environment, letter || letterhead || posterColumns || poster))
    return null;
  let label = latexWithoutComments(source.slice(opening[0].length, from)).trim();
  if (poster) {
    // Options and artwork stay in the protected opening. Use the printed title for the label.
    const options = latexSourceArgument(source, opening[0].length);
    const logo = options && latexSourceArgument(source, options.end);
    const title = logo && latexSourceArgument(source, logo.end);
    if (!title) return null;
    label = title.value.trim();
  }
  return {
    environment,
    ...(solution
      ? {
          solution: {
            printed: solution.printed,
            ...(solution.withAnswers ? { withAnswers: true as const } : {}),
          },
        }
      : {}),
    from,
    to,
    arguments: label,
  };
}

/**
 * A solution or answer Visual can draw as a box: exam's solutions, which print only with
 * answers and take the space they leave; or a common answer name the document declares as a
 * plain wrapper, sends elsewhere, or leaves to its class or a package.
 */
function solutionContainer(
  environment: string,
  definitions: ReadonlyMap<string, LatexEnvironmentDefinition> | undefined,
  exam: LatexExamSetup | null | undefined,
): {
  definition: LatexEnvironmentDefinition;
  printed: boolean | null;
  withAnswers?: true;
} | null {
  const declared = definitions?.get(environment);
  if (exam && EXAM_SOLUTIONS.has(environment) && !declared)
    return {
      definition: { kind: "plain", signature: ["o"], spacedOptional: true },
      printed: exam.answers,
      withAnswers: true,
    };
  if (!ANSWER_NAMES.has(environment)) return null;
  if (!declared)
    return { definition: { kind: "plain", signature: null, spacedOptional: true }, printed: null };
  if (declared.kind === "plain") return { definition: declared, printed: true };
  if (declared.kind === "elsewhere")
    return { definition: { ...declared, kind: "plain" }, printed: false };
  return null;
}

const SIZE_COMMAND =
  /\\(tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|fontsize|selectfont)(?![A-Za-z@])/gu;

/**
 * A size is shown only where its scope is certain: a size environment, or a size switch that
 * opens the body and holds to its end because no other size command follows anywhere in it.
 */
function bodySize(body: string): string | null {
  const start = /^(?:\s|%[^\r\n]*(?:\r?\n|$))*/u.exec(body)![0].length;
  const run = latexBlockSwitchRun(body.slice(start));
  if (!run) return null;
  // Only the run's own commands count, never a size named in a comment or an argument.
  const sizes = run.commands.filter(
    (name) => SIZES.has(name) || /^(?:fontsize|selectfont)$/u.test(name),
  );
  const size = sizes.at(-1);
  if (!size || !SIZES.has(size) || sizes.some((name) => !SIZES.has(name))) return null;
  return latexWithoutComments(body)
    .slice(start + run.end)
    .search(SIZE_COMMAND) < 0
    ? size
    : null;
}

/**
 * Presentation the container can show without evaluating its definition, with the body range
 * and the opening arguments as the definition binds them.
 */
export function latexEnvironmentContainerLayout(
  source: string,
  range: LatexEnvironmentContainerRange,
) {
  const body = source.slice(range.from, range.to);
  const size = bodySize(body) ?? (SIZES.has(range.environment) ? range.environment : null);
  return {
    kind: LATEX_ENVIRONMENT_CONTAINER,
    ...(size && size !== "normalsize" ? { size } : {}),
    // A solution is its own kind of box; one the document does not print here is muted.
    ...(range.solution
      ? {
          solution: true,
          // Exam's solutions print as the answer settings where they stand say.
          ...(range.solution.withAnswers ? { printsWithAnswers: true } : {}),
          ...(range.solution.printed === false ? { hidden: true } : {}),
        }
      : {}),
    // Lengths of the wrapper source, which body edits never change.
    opening: range.from,
    closing: source.length - range.to,
    label: range.arguments,
  };
}

/** Exact-source atoms: locked source, block switches and spacing. Their bytes are the key. */
function pieceKey(node: JSONContent): string | null {
  if (node.type === "latexRawBlock") return `raw\u0000${String(node.attrs?.raw ?? "")}`;
  if (
    node.type === "latexRichPreview" &&
    (node.attrs?.kind === "switch" || node.attrs?.kind === "spacing")
  )
    return `${node.attrs.kind}\u0000${String(node.attrs?.raw ?? "")}`;
  return null;
}

/**
 * The protected wrapper of a container or a declaration group: its source before and after
 * the body. Undefined for any other node; null for a wrapper whose source no longer reads.
 */
function wrapperKey(node: JSONContent): string | null | undefined {
  if (node.type !== "latexScientific") return undefined;
  const kind = node.attrs?.layout?.kind;
  if (kind !== LATEX_ENVIRONMENT_CONTAINER && kind !== "contentGroup") return undefined;
  const raw = String(node.attrs?.raw ?? "");
  const group = kind === "contentGroup" ? latexContentWrapper(raw) : null;
  const { opening, closing } = node.attrs?.layout ?? {};
  const range =
    kind === LATEX_ENVIRONMENT_CONTAINER
      ? typeof opening === "number" &&
        typeof closing === "number" &&
        Number.isInteger(opening) &&
        Number.isInteger(closing) &&
        opening > 0 &&
        closing > 0 &&
        opening + closing <= raw.length
        ? { from: opening, to: raw.length - closing }
        : null
      : group?.layout.kind === "contentGroup"
        ? group
        : null;
  return range ? `${kind}\u0000${raw.slice(0, range.from)}\u0000${raw.slice(range.to)}` : null;
}

interface ProtectedItem {
  readonly key: string | null;
  readonly node: JSONContent;
  readonly wrapper: boolean;
  /** The ordinary nodes between this level and the item, so nesting changes are seen. */
  readonly path: string;
}

function protectedItems(nodes: readonly JSONContent[], path = ""): ProtectedItem[] {
  return nodes.flatMap((node) => {
    const piece = pieceKey(node);
    if (piece !== null) return [{ key: piece, node, wrapper: false, path }];
    const wrapper = wrapperKey(node);
    if (wrapper !== undefined) return [{ key: wrapper, node, wrapper: true, path }];
    return protectedItems(node.content ?? [], `${path}/${node.type ?? ""}`);
  });
}

/**
 * An ordinary node may not move across an exact-source piece at its level: a paragraph
 * dragged past `\raggedright` would silently change its alignment. A node whose count falls
 * in one segment and rises in another has moved.
 */
function segmentsKept(
  before: readonly JSONContent[],
  after: readonly JSONContent[],
  signature: (node: JSONContent) => string,
): boolean {
  const counts = (nodes: readonly JSONContent[]) => {
    const result = new Map<string, number[]>();
    let segment = 0;
    for (const node of nodes) {
      if (pieceKey(node) !== null) {
        segment++;
        continue;
      }
      const key = signature(node);
      const list = result.get(key) ?? [];
      list[segment] = (list[segment] ?? 0) + 1;
      result.set(key, list);
    }
    return result;
  };
  const previous = counts(before);
  const next = counts(after);
  for (const key of new Set([...previous.keys(), ...next.keys()])) {
    const old = previous.get(key) ?? [];
    const now = next.get(key) ?? [];
    let lost = false;
    let gained = false;
    for (let segment = 0; segment < Math.max(old.length, now.length); segment++) {
      const delta = (now[segment] ?? 0) - (old[segment] ?? 0);
      if (delta < 0) lost = true;
      if (delta > 0) gained = true;
    }
    if (lost && gained) return false;
  }
  return true;
}

/** Whole wrappers removed at this level, with every other node here unchanged. */
function wholeWrappersRemoved(
  before: readonly JSONContent[],
  after: readonly JSONContent[],
  signature: (node: JSONContent) => string,
): boolean {
  let at = 0;
  let removed = false;
  for (const node of before) {
    if (at < after.length && signature(node) === signature(after[at]!)) {
      at++;
      continue;
    }
    if (wrapperKey(node) === undefined) return false;
    removed = true;
  }
  return removed && at === after.length;
}

/** The same nodes at this level, with the difference further down. */
function pairedLevels(
  before: readonly JSONContent[],
  after: readonly JSONContent[],
  signature: (node: JSONContent) => string,
): boolean {
  if (before.length !== after.length) return false;
  const changed = before.flatMap((node, index) =>
    signature(node) === signature(after[index]!) ? [] : [index],
  );
  if (changed.length !== 1) return false;
  const node = before[changed[0]!]!;
  const other = after[changed[0]!]!;
  return (
    node.type === other.type &&
    !!node.content &&
    !!other.content &&
    wrapperKey(node) === wrapperKey(other) &&
    protectedSourceKept(node.content, other.content, signature)
  );
}

/** This level with every wrapper's body left out: what changes outside the wrappers. */
function outsideKey(
  nodes: readonly JSONContent[],
  signature: (node: JSONContent) => string,
): string {
  return nodes
    .map((node) => {
      const key = wrapperKey(node);
      if (key !== undefined) return `W${key}`;
      if (!protectedItems(node.content ?? []).some((item) => item.wrapper)) return signature(node);
      return `${signature({ ...node, content: [] })}(${outsideKey(node.content ?? [], signature)})`;
    })
    .join("\u0000");
}

function protectedSourceKept(
  before: readonly JSONContent[],
  after: readonly JSONContent[],
  signature: (node: JSONContent) => string,
): boolean {
  const previous = protectedItems(before);
  const next = protectedItems(after);
  if (previous.some((item) => item.key === null) || next.some((item) => item.key === null))
    return false;
  const same =
    previous.length === next.length &&
    previous.every(
      (item, index) => item.key === next[index]!.key && item.path === next[index]!.path,
    );
  if (same) {
    // One change stays on one side of each wrapper line: inside one body, or outside them all.
    const regions =
      Number(outsideKey(before, signature) !== outsideKey(after, signature)) +
      previous.filter(
        (item, index) => item.wrapper && signature(item.node) !== signature(next[index]!.node),
      ).length;
    return (
      regions <= 1 &&
      previous.every(
        (item, index) =>
          !item.wrapper ||
          protectedSourceKept(item.node.content ?? [], next[index]!.node.content ?? [], signature),
      ) &&
      segmentsKept(before, after, signature)
    );
  }
  return wholeWrappersRemoved(before, after, signature) || pairedLevels(before, after, signature);
}

/** The blocks inside quotes, layouts, boxes, statements and slides, with the box each is in. */
function boxedBlocks(
  nodes: readonly JSONContent[],
  box = "",
): { node: JSONContent; box: string }[] {
  return nodes.flatMap((node, index) =>
    (node.type === "blockquote" || node.type === "latexScientific") && node.content?.length
      ? boxedBlocks(node.content, `${box}/${index}`)
      : [{ node, box }],
  );
}

/**
 * Whether the edit joins text across a box's edge: the changed blocks begin in one box and end in
 * another, and something is left in their place. Moving, wrapping or lifting whole blocks, and
 * deleting a box whole, change no block at both ends.
 */
function crossesBoxEdge(
  before: readonly JSONContent[],
  after: readonly JSONContent[],
  signature: (node: JSONContent) => string,
): boolean {
  const old = boxedBlocks(before);
  const next = boxedBlocks(after);
  let start = 0;
  while (
    start < old.length &&
    start < next.length &&
    signature(old[start]!.node) === signature(next[start]!.node)
  )
    start++;
  let end = 0;
  while (
    end < old.length - start &&
    end < next.length - start &&
    signature(old[old.length - 1 - end]!.node) === signature(next[next.length - 1 - end]!.node)
  )
    end++;
  const changed = old.slice(start, old.length - end);
  return (
    next.length - start - end > 0 && changed.length > 1 && changed[0]!.box !== changed.at(-1)!.box
  );
}

/**
 * Wrappers and exact-source pieces keep one ordered sequence: none added, repeated, moved or
 * re-nested. A wrapper disappears only whole, with everything else at its level unchanged, so
 * no selection crossing its edge drops it while keeping what it held. No edit joins text across
 * the edge of a quote, layout, statement or slide either.
 */
export function latexProtectedSourceKept(
  before: readonly JSONContent[],
  after: readonly JSONContent[],
  signature: (node: JSONContent) => string,
): boolean {
  return protectedSourceKept(before, after, signature) && !crossesBoxEdge(before, after, signature);
}
