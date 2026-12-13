import type { JSONContent } from "@tiptap/core";
import { latexBlockSwitchEnd } from "./latexBlockSwitches";
import { inlineLatexLiteral, LATEX_LITERAL_BLOCK_ENVIRONMENTS } from "./latexLiteral";
import { latexSourceArgument, latexWithoutComments } from "./latexSourceSyntax";

/**
 * An environment Visual has no rule for, shown as a quiet container whose body is ordinary
 * content. The `\begin` line with its arguments and the `\end` line are protected source:
 * they are never rewritten, and only Source changes them. Nothing here evaluates TeX.
 */
export const LATEX_ENVIRONMENT_CONTAINER = "environment";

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
  "answer",
  "answers",
  "solution",
  "solutions",
  "sol",
  "soln",
  "ans",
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
  "letter",
  "CD",
  "prooftree",
  "bprooftree",
  "forest",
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
]);

/** Name fragments that announce mathematics, alignments, pictures, floats or literal text. */
const OWNED_NAME =
  /verbatim|listing|minted|code|comment|filecontents|tabular|tabu$|tblr|array|matrix|table|figure|float|picture|tikz|pgf|plot|axis|circuit|equation|eqn|align|gather|multline|math|split|cases|dmath|dgroup|dseries|ieee|sage|python|luacode|^lua|^py|frame$/iu;

export type LatexEnvironmentDefinition = "plain" | "opaque" | "statement";

/** Macro code that shows a definition is more than a wrapper around ordinary blocks. */
const OPAQUE_CODE =
  /\\(?:verbatim|Verbatim|lstlisting|comment|endcomment|lrbox|endlrbox|sbox|savebox|setbox|BODY|catcode|makeatletter|write|immediate|openout|Collect@Body|collect@body|@gobble|gobble|phantom|hphantom|vphantom|toks|csname|expandafter|tabular|tabularx|array|tikzpicture|picture|equation|align|gather|multline|eqnarray|displaymath|item@|if[A-Za-z@]*|unless|halign|valign|vbox|vtop|hbox|lstset)(?![A-Za-z@])|(?<!\\)\$|\\\[|\\\(|(?<!\\)&|\\begin\s*\{(?:verbatim|Verbatim|lstlisting|minted|comment|tabular|tabularx|tabular\*|array|tikzpicture|picture|equation|align|gather|multline|eqnarray|displaymath|math|lrbox|itemize|enumerate|description|list|trivlist)\*?\}/u;

/** Definition commands whose first braced argument names an environment. */
const DEFINITIONS: Readonly<Record<string, LatexEnvironmentDefinition | "code" | "documentCode">> =
  {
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
    excludecomment: "opaque",
    specialcomment: "opaque",
    generalcomment: "opaque",
    includecomment: "plain",
    newlist: "opaque",
    renewlist: "opaque",
    newfloat: "opaque",
    DeclareFloatingEnvironment: "opaque",
    newtcolorbox: "plain",
    renewtcolorbox: "plain",
    NewTColorBox: "plain",
    RenewTColorBox: "plain",
    DeclareTColorBox: "plain",
    ProvideTColorBox: "plain",
    newmdenv: "plain",
    surroundwithmdframed: "plain",
  };

/** Standard wrappers whose body is ordinary prose, though Visual gives them their own rules. */
const PROSE_WRAPPERS = new Set([
  "quote",
  "quotation",
  "verse",
  "center",
  "flushleft",
  "flushright",
]);

function definitionCode(
  code: string,
  definitions: ReadonlyMap<string, LatexEnvironmentDefinition>,
) {
  if (OPAQUE_CODE.test(code)) return "opaque";
  // A wrapper around another environment is only as plain as that environment.
  for (const nested of code.matchAll(/\\begin\s*\{([^{}]+)\}/gu)) {
    const name = nested[1]!.trim();
    if (PROSE_WRAPPERS.has(name)) continue;
    if (OWNED_ENVIRONMENTS.has(name) || OWNED_NAME.test(name) || definitions.get(name) === "opaque")
      return "opaque";
  }
  return "plain";
}

/**
 * What the preamble shows about each environment it defines. A definition read here is
 * never run; anything beyond a wrapper of ordinary declarations marks the name opaque.
 */
export function latexEnvironmentContainerDefinitions(
  preamble: string,
): ReadonlyMap<string, LatexEnvironmentDefinition> {
  const source = latexWithoutComments(preamble);
  const definitions = new Map<string, LatexEnvironmentDefinition>();
  const pattern = new RegExp(`\\\\(${Object.keys(DEFINITIONS).join("|")})(?![A-Za-z@])\\*?`, "gu");
  for (const match of source.matchAll(pattern)) {
    const kind = DEFINITIONS[match[1]!]!;
    let at = match.index + match[0].length;
    const name = latexSourceArgument(source, at);
    if (!name) continue;
    at = name.end;
    const names = name.value
      .split(",")
      .map((value) => value.trim())
      .filter((value) => /^[A-Za-z@]+\*?$/u.test(value));
    if (!names.length) continue;
    let value: LatexEnvironmentDefinition;
    if (kind === "code" || kind === "documentCode") {
      if (kind === "documentCode") {
        const spec = latexSourceArgument(source, at);
        if (!spec) continue;
        at = spec.end;
        // A `b` argument collects the body as data for code to use.
        if (/(?:^|[^A-Za-z])\+?b/u.test(spec.value.replace(/\{[^{}]*\}/gu, ""))) {
          for (const item of names) definitions.set(item, "opaque");
          continue;
        }
      } else {
        for (let count = 0; count < 2; count++) {
          const optional = latexSourceArgument(source, at, "[", "]");
          if (!optional) break;
          at = optional.end;
        }
      }
      const begin = latexSourceArgument(source, at);
      const end = begin && latexSourceArgument(source, begin.end);
      value = begin && end ? definitionCode(begin.value + end.value, definitions) : "opaque";
    } else value = kind;
    for (const item of names) definitions.set(item, value);
  }
  for (const match of source.matchAll(/\\Newassociation\s*\{[^{}]*\}\s*\{([A-Za-z@]+)\}/gu))
    definitions.set(match[1]!, "opaque");
  // \def\name or \let\name together with \endname defines an environment by hand.
  for (const match of source.matchAll(/\\(?:g|e|x)?(?:def|let)\s*\\end([A-Za-z@]+)/gu))
    definitions.set(match[1]!, "opaque");
  return definitions;
}

/** True when a name belongs to another adapter or announces content that is not prose. */
export function latexEnvironmentIsOwned(environment: string): boolean {
  const name = environment.replace(/\*$/u, "");
  return (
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

/** Commands that change how TeX reads the following characters, or that end the document. */
const SYNTAX_CHANGES =
  /^(?:catcode|makeatletter|makeatother|verbatim|endverbatim|iffalse|iftrue|fi|else|or|csname|endcsname|expandafter|begin@document|enddocument|documentclass|usepackage)$/u;

/**
 * Whether the body is ordinary content at its own level: balanced groups, nested
 * environments, inline or display formulas, but no alignment `&`, no script characters
 * or parameters outside a formula, and no syntax changes.
 */
function ordinaryBody(body: string): boolean {
  let depth = 0;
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
      const command = /^\\([A-Za-z@]+)/u.exec(body.slice(at));
      if (command) {
        if (SYNTAX_CHANGES.test(command[1]!)) return false;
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
  return depth === 0;
}

export interface LatexEnvironmentContainerRange {
  readonly environment: string;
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
 * The generic container for one complete `\begin{name}…\end{name}` block, or null when the
 * name, its definition or its body says it is not a plain wrapper.
 */
export function latexEnvironmentContainer(
  source: string,
  definitions?: ReadonlyMap<string, LatexEnvironmentDefinition>,
): LatexEnvironmentContainerRange | null {
  const opening = /^\\begin\{([A-Za-z@]+\*?)\}/u.exec(source);
  if (!opening) return null;
  const environment = opening[1]!;
  if (latexEnvironmentIsOwned(environment)) return null;
  const definition = definitions?.get(environment);
  if (definition === "opaque" || definition === "statement") return null;
  const closing = `\\end{${environment}}`;
  if (!source.endsWith(closing) || environmentEnd(source, 0) !== source.length) return null;
  const to = source.length - closing.length;
  const from = openingEnd(source, opening[0].length, to);
  if (from === null) return null;
  const body = source.slice(from, to);
  if (!ordinaryBody(body)) return null;
  return {
    environment,
    from,
    to,
    arguments: latexWithoutComments(source.slice(opening[0].length, from)).trim(),
  };
}

const SIZE_COMMAND =
  /\\(tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|fontsize|selectfont)(?![A-Za-z@])/gu;

/**
 * A size is shown only where its scope is certain: a size environment, or a size switch that
 * opens the body and holds to its end because no other size command follows anywhere in it.
 */
function bodySize(body: string): string | null {
  const start = /^(?:\s|%[^\r\n]*(?:\r?\n|$))*/u.exec(body)![0].length;
  const end = latexBlockSwitchEnd(body.slice(start));
  if (end === null) return null;
  const sizes = [...body.slice(start, start + end).matchAll(SIZE_COMMAND)].map(
    (match) => match[1]!,
  );
  const size = sizes.at(-1);
  if (!size || !SIZES.has(size) || sizes.some((name) => !SIZES.has(name))) return null;
  return body.slice(start + end).search(SIZE_COMMAND) < 0 ? size : null;
}

/** Presentation the container can show without evaluating its definition. */
export function latexEnvironmentContainerLayout(environment: string, body = "") {
  const size = bodySize(body) ?? (SIZES.has(environment) ? environment : null);
  return {
    kind: LATEX_ENVIRONMENT_CONTAINER,
    ...(size && size !== "normalsize" ? { size } : {}),
  };
}

function isEnvironmentContainer(node: JSONContent): boolean {
  return (
    node.type === "latexScientific" && node.attrs?.layout?.kind === LATEX_ENVIRONMENT_CONTAINER
  );
}

/** The protected wrapper of a container: its opening and closing source. */
function wrapperKey(node: JSONContent): string | null {
  const raw = String(node.attrs?.raw ?? "");
  const range = latexEnvironmentContainer(raw);
  return range ? `${raw.slice(0, range.from)}\u0000${raw.slice(range.to)}` : null;
}

function protectedPieces(
  nodes: readonly JSONContent[],
  deleted: ReadonlySet<JSONContent>,
): string[] {
  return nodes.flatMap((node) =>
    node.type === "latexRawBlock" ||
    (node.type === "latexRichPreview" && node.attrs?.kind === "switch")
      ? [String(node.attrs?.raw ?? "")]
      : deleted.has(node)
        ? []
        : protectedPieces(node.content ?? [], deleted),
  );
}

/**
 * Exact-source pieces and block switches keep their order through a Visual change. Containers
 * are matched by wrapper source and may only disappear whole; when one does, the rest must be
 * unchanged, so two bodies cannot be joined across a lost `\end`/`\begin` pair.
 */
export function latexProtectedSourceKept(
  before: readonly JSONContent[],
  after: readonly JSONContent[],
  signature: (node: JSONContent) => string,
): boolean {
  const containers = (nodes: readonly JSONContent[]) =>
    nodes.filter(isEnvironmentContainer).map((node) => ({
      node,
      key: wrapperKey(node),
      content: signature({ type: "doc", content: node.content ?? [] }),
    }));
  const previous = containers(before);
  const next = containers(after);
  if (previous.some((item) => item.key === null) || next.some((item) => item.key === null))
    return false;
  const deleted = new Set<JSONContent>();
  if (next.length === previous.length) {
    if (next.some((item, index) => item.key !== previous[index]!.key)) return false;
  } else if (next.length > previous.length) {
    let at = 0;
    for (const item of previous) {
      while (at < next.length && next[at]!.key !== item.key) at++;
      if (at === next.length) return false;
      at++;
    }
  } else {
    let at = 0;
    for (const item of next) {
      while (
        at < previous.length &&
        (previous[at]!.key !== item.key || previous[at]!.content !== item.content)
      )
        deleted.add(previous[at++]!.node);
      if (at === previous.length) return false;
      at++;
    }
    while (at < previous.length) deleted.add(previous[at++]!.node);
  }
  const remaining = protectedPieces(after, new Set());
  let at = 0;
  for (const piece of protectedPieces(before, deleted)) {
    while (at < remaining.length && remaining[at] !== piece) at++;
    if (at === remaining.length) return false;
    at++;
  }
  return true;
}
