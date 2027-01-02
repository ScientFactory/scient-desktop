import { latexArgumentTest, latexOpensConditional } from "../latexDocumentOwnCommands";
import { latexSourceArgument, maskLatexSource } from "../latexSourceSyntax";
import { classDefinitions, declaredClass, HEADING_LEVELS } from "./inkCounterClasses";
import { COPIED } from "./inkCounterConditions";
import { expandMathMacro } from "./inkMathExpansion";

export type CounterChange = {
  /** Written in an argument of a command Visual does not know, so LaTeX may never run it. */
  readonly grouped: boolean;
} & (
  | {
      readonly kind: "set" | "add";
      readonly name: string;
      /** Undefined when it is not a literal number. */
      readonly value: number | undefined;
      /** The counter whose value it reads, as in `\setcounter{equation}{\value{saved}}`. */
      readonly from?: string | undefined;
    }
  /** `labels` when a `\label` after it names this counter. */
  | { readonly kind: "step"; readonly name: string; readonly labels: boolean }
  /** `\newcounter`, with the counter that restarts it. */
  | { readonly kind: "new"; readonly name: string; readonly within: string | undefined }
  | {
      readonly kind: "format";
      readonly name: string;
      readonly value: string;
      /** `\gdef` outlives the group it stands in. */
      readonly global: boolean;
    }
  | {
      readonly kind: "within";
      readonly name: string;
      readonly parent: string;
      /** `\counterwithout` takes the parent away. */
      readonly removes: boolean;
      readonly prints: boolean;
      /** The command that prints the counter, as in `\numberwithin[\alph]{…}{…}`. */
      readonly style: string;
    }
  /** memoir's `\setsecnumdepth`, and `\maxsecnumdepth` that `\mainmatter` returns to. */
  | { readonly kind: "depth"; readonly value: number | undefined; readonly lasting: boolean }
  /** Something here may have changed the counter in a way Visual cannot follow. */
  | { readonly kind: "uncertain"; readonly name: string }
  /** A group opens or ends. Counters are global, but formats end with their group. */
  | { readonly kind: "scope"; readonly open: boolean; readonly of: string }
  /** A condition Visual cannot decide. What its branches count alike is still known after it. */
  | { readonly kind: "condition"; readonly at: "if" | "else" | "fi" }
);

export interface NumberedDisplay {
  readonly env: string;
  /** What stands between the delimiters, with comments blanked. */
  readonly body: string;
}

/** What bears on numbers in a source, in the order LaTeX meets it. */
type NumberingPart =
  | { readonly kind: "change"; readonly change: CounterChange }
  | { readonly kind: "appendix"; readonly command: string; readonly starred: boolean }
  | { readonly kind: "matter"; readonly main: boolean }
  | { readonly kind: "heading"; readonly command: string; readonly labels: readonly string[] }
  | { readonly kind: "open" | "close"; readonly env: string }
  | ({ readonly kind: "display" } & NumberedDisplay)
  | { readonly kind: "label"; readonly key: string }
  /** A numbered display Visual does not count. */
  | { readonly kind: "uncounted" }
  /** A display that opens here and closes in a later block. Nothing follows it. */
  | { readonly kind: "unclosed"; readonly at: number };

export interface DisplayShorthands {
  readonly open: ReadonlyMap<string, string>;
  readonly close: ReadonlyMap<string, string>;
  /** Commands and environments that hold a numbered display Visual does not count. */
  readonly hidden: ReadonlySet<string>;
}

/** An argument a definition reads: required, or optional with what stands for it. */
type Parameter = { readonly optional: false } | { readonly optional: true; readonly value: string };
/** What a name of the document's own does. */
type Meaning =
  | { readonly kind: "macro"; readonly parameters: readonly Parameter[]; readonly body: string }
  /** A copy of a command of LaTeX's, as `\let\old\section` makes. */
  | { readonly kind: "builtin"; readonly name: string }
  /** A definition whose calls Visual cannot read. `body` holds what it may run. */
  | { readonly kind: "opaque"; readonly body: string };
interface OwnEnvironment {
  readonly parameters: readonly Parameter[];
  readonly begin: string;
  readonly end: string;
}

/** What the document has defined so far. Reading its source in order adds to it. */
interface NumberingShorthands extends DisplayShorthands {
  readonly preamble: string;
  readonly commands: Map<string, Meaning>;
  readonly environments: Map<string, OwnEnvironment>;
  /** Whether a command of the document's own can bear on a number. */
  readonly relevant: Map<string, boolean>;
  /** What an earlier source left open, and the text to read it again from. */
  unclosed?: { readonly env: string; readonly text: string } | undefined;
}
const noShorthands = (preamble = ""): NumberingShorthands => ({
  open: new Map(),
  close: new Map(),
  hidden: new Set(),
  preamble,
  commands: new Map(),
  environments: new Map(),
  relevant: new Map(),
});

/** The author's own commands and environments, to follow wherever the document calls them. */
export function numberingShorthands(
  preamble: string,
  shorthands: DisplayShorthands,
): NumberingShorthands {
  const source = text(preamble);
  const own: NumberingShorthands = { ...noShorthands(source), ...shorthands };
  // Reading the preamble installs its definitions. Its counters belong to `DocumentCounters`.
  for (const _part of numberingParts(classDefinitions(declaredClass(source).name) + source, own));
  own.unclosed = undefined;
  return own;
}

/** A format no number can be printed from. */
export const UNREADABLE = "\\unreadable";

const LABEL = /\\label\s*\{([^{}\\%#]+)\}/gu;
export const labelsIn = (source: string) =>
  Array.from(source.matchAll(LABEL), (match) => match[1]!.replace(/\s+/gu, " "));

const ROW_MARK =
  /\\\\|\\(?:label|tag|nonumber|notag|IEEEnonumber|IEEEyesnumber|IEEEyessubnumber)(?![A-Za-z])/u;
/** What cannot stand inside a display. */
const HEADING = new RegExp(`\\\\(?:${[...HEADING_LEVELS.keys()].join("|")})(?![A-Za-z@])`, "u");
const ROWS =
  /^(?:align|alignat|xalignat|flalign|eqnarray|gather|IEEEeqnarray|numcases|subnumcases)\*?$/u;
/** The displays that can hold a number. `subequations` is read as an environment of displays. */
const NUMBERED =
  /^(?:equation|align|alignat|xalignat|flalign|eqnarray|gather|multline|dmath|IEEEeqnarray|numcases)\*?$/u;
/** Displays that number in ways of their own. */
const UNFOLLOWED = /^(?:dgroup|dseries|darray)$/u;

/** The rows LaTeX numbers on their own. Row breaks inside `cases` or a matrix are not rows. */
export function numberedRows({ env, body }: NumberedDisplay): string[] {
  if (!ROWS.test(env)) return [body];
  const rows: string[] = [];
  let depth = 0;
  let from = 0;
  for (const match of body.matchAll(/\\begin\s*\{|\\end\s*\{|\\cr(?![a-zA-Z@])|\\[^]|[{}]/gu)) {
    const token = match[0];
    // The brace of `\begin{` and `\end{` is balanced by the one after the name.
    if (token.startsWith("\\begin")) depth += 2;
    else if (token === "{") depth++;
    else if (token === "}") depth--;
    else if (!depth && (token === "\\\\" || token === "\\cr")) {
      rows.push(body.slice(from, match.index));
      from = match.index + token.length;
    }
  }
  rows.push(body.slice(from));
  return rows;
}

const words = (list: string) => new Set(list.split(/\s+/u));
const DEFINERS = words(
  "newcommand renewcommand providecommand DeclareRobustCommand def gdef edef xdef " +
    "NewDocumentCommand RenewDocumentCommand ProvideDocumentCommand DeclareDocumentCommand " +
    "newenvironment renewenvironment NewDocumentEnvironment RenewDocumentEnvironment " +
    "ProvideDocumentEnvironment DeclareDocumentEnvironment",
);
const COPIERS = words("let NewCommandCopy RenewCommandCopy DeclareCommandCopy LetLtxMacro");
const COUNTER_COMMANDS = words(
  "setcounter addtocounter stepcounter refstepcounter newcounter numberwithin counterwithin " +
    "counterwithout @addtoreset @removefromreset",
);
const MATTER = words("frontmatter mainmatter backmatter");
const APPENDIX = words("appendix appendices");
/** Every other command read below. */
const STRUCTURE = words(
  "begin end begingroup endgroup bgroup egroup label else or fi setsecnumdepth maxsecnumdepth " +
    "@startsection @ifstar secdef",
);
const READ = new Set([
  ...HEADING_LEVELS.keys(),
  ...COUNTER_COMMANDS,
  ...MATTER,
  ...APPENDIX,
  ...STRUCTURE,
]);
/** Two-way tests of LaTeX's own that read their branches as arguments. */
const ARGUMENT_BRANCHES =
  /^(?:If(?:Boolean|NoValue|Value|Blank)TF|IfFileExists|@if(?:undefined|packageloaded|classloaded))$/u;
/** Commands that typeset the groups after them, or read none. Any other may drop or keep them. */
const TYPESETS = words(
  "textbf textit texttt textsf textsc textsl textrm textup textmd textnormal emph underline " +
    "textcolor colorbox fcolorbox parbox mbox makebox fbox framebox scalebox resizebox raisebox " +
    "rotatebox adjustbox centerline leftline rightline hbox vbox vtop twocolumn uppercase " +
    "lowercase MakeUppercase MakeLowercase only uncover visible onslide alert " +
    "bfseries mdseries itshape slshape scshape upshape rmfamily sffamily ttfamily normalfont " +
    "bf it rm sf tt sc sl em tiny scriptsize footnotesize small normalsize large Large LARGE huge " +
    "Huge centering raggedright raggedleft par noindent indent leavevmode relax protect item " +
    "boldmath unboldmath hypertarget hyperdef IEEEraisesectionheading " +
    "clearpage cleardoublepage newpage smallskip medskip bigskip hfill vfill newline linebreak " +
    "pagebreak nopagebreak makeatletter makeatother global long protected color",
);
const DEPTHS: Readonly<Record<string, number>> = { book: -2, none: -10, all: 50 };
// Conditions written as arguments are read as if they were written out. No document has these.
const TEST = { if: "scient@if", else: "scient@else", fi: "scient@fi" };

/** Calls one source may expand, and the characters each may become. */
const CALL_LIMIT = 500;
const EXPANSION_LIMIT = 16_384;

const text = (source: string) => maskLatexSource(source, { literals: true });
const endsDisplay = (env: string) =>
  new RegExp(`\\\\end\\s*\\{\\s*${env.replace("*", "\\*")}\\s*\\}`, "u");

const isRead = (name: string) =>
  READ.has(name) ||
  DEFINERS.has(name) ||
  COPIERS.has(name) ||
  ARGUMENT_BRANCHES.test(name) ||
  /^(?:if|scient@)/u.test(name);

/** Whether a command can bear on a number, itself or through the document's own definitions. */
function bearsOnNumbers(name: string, own: NumberingShorthands): boolean {
  const meaning = own.commands.get(name);
  if (!meaning) return own.hidden.has("\\" + name) || isRead(name);
  if (meaning.kind === "builtin") return isRead(meaning.name);
  const known = own.relevant.get(name);
  if (known !== undefined) return known;
  // A definition that names itself adds nothing it does not already say.
  own.relevant.set(name, false);
  const result = own.hidden.has("\\" + name) || relevant(meaning.body, own);
  own.relevant.set(name, result);
  return result;
}
const relevant = (source: string, own: NumberingShorthands) =>
  Array.from(source.matchAll(/\\(?:([A-Za-z@]+)|[^])/gu)).some(
    ([, name]) => !!name && bearsOnNumbers(name, own),
  );

/** One argument of a call: a group, or the single token TeX takes without one. */
function argumentAt(source: string, at: number) {
  const group = latexSourceArgument(source, at);
  if (group) return group;
  const token = /\s*(\\(?:[A-Za-z@]+|[^])|[^\s{}])/uy;
  token.lastIndex = at;
  const match = token.exec(source);
  return match && { value: match[1]!, end: token.lastIndex };
}

/** The text a call stands for, and where it ends. Undefined when an argument is missing. */
function expand(source: string, at: number, parameters: readonly Parameter[], body: string) {
  let end = at;
  let given = "";
  const ranges = [];
  for (const parameter of parameters) {
    const argument = parameter.optional
      ? latexSourceArgument(source, end, "[", "]")
      : argumentAt(source, end);
    if (!argument && !parameter.optional) return;
    const from = given.length;
    given += argument ? argument.value : (parameter as { value: string }).value;
    ranges.push({ from, to: given.length, bare: false });
    end = argument?.end ?? end;
  }
  const expansion = expandMathMacro(body, given, ranges, EXPANSION_LIMIT);
  return expansion && { text: expansion.text, given, end };
}

/** The parameters after a defined name, and where they end. Null when Visual cannot read them. */
function parametersAt(source: string, at: number, definer: string) {
  const parameters: Parameter[] = [];
  const required = (count: number) => {
    for (let index = 0; index < count; index++) parameters.push({ optional: false });
  };
  if (definer.endsWith("def")) {
    const written = /^[^{}]*/u.exec(source.slice(at))![0];
    const count = written.trim().length / 2;
    const plain = Array.from({ length: Math.ceil(count) }, (_, index) => `#${index + 1}`).join("");
    required(Math.floor(count));
    return { parameters: written.trim() === plain ? parameters : null, end: at + written.length };
  }
  if (definer.includes("Document")) {
    const spec = latexSourceArgument(source, at);
    if (!spec) return { parameters: null, end: at };
    let rest = spec.value.replace(/\+|\s/gu, "");
    for (
      let match;
      (match = /^(?:m|o|O\{([^{}]*)\})/u.exec(rest));
      rest = rest.slice(match[0].length)
    )
      if (match[0] === "m") required(1);
      else parameters.push({ optional: true, value: match[1] ?? "" });
    return { parameters: rest ? null : parameters, end: spec.end };
  }
  const count = latexSourceArgument(source, at, "[", "]");
  const fallback = count && latexSourceArgument(source, count.end, "[", "]");
  const total = Number(count?.value ?? 0);
  if (fallback) parameters.push({ optional: true, value: fallback.value });
  if (total <= 9) required(total - parameters.length);
  return {
    parameters: Number.isInteger(total) && total <= 9 ? parameters : null,
    end: fallback?.end ?? count?.end ?? at,
  };
}

/** A definition, from just after the command that makes it. */
function definitionAt(source: string, at: number, definer: string) {
  const environment = definer.toLowerCase().includes("environment");
  const head = (
    environment
      ? /^\s*\*?\s*\{\s*([^{}\\]+?)\s*\}/u
      : /^\s*\*?\s*(?:\{\s*\\([A-Za-z@]+|[^])\s*\}|\\([A-Za-z@]+|[^]))/u
  ).exec(source.slice(at));
  if (!head) return;
  const { parameters, end } = parametersAt(source, at + head[0].length, definer);
  const body = latexSourceArgument(source, end);
  const closing = environment ? body && latexSourceArgument(source, body.end) : body;
  if (!body || !closing) return;
  return { name: (head[1] ?? head[2])!, environment, parameters, body, closing, end: closing.end };
}

/**
 * Whether a definition opens or closes a display and leaves the rest to the document. A display
 * that stands whole in a definition is not drawn, so Visual does not count past it.
 */
function isHalfDisplay(body: string) {
  let depth = 0;
  for (const [, side, env] of body.matchAll(/\\(begin|end)\s*\{([^{}]*)\}/gu)) {
    if (NUMBERED.test(env!) || /^(?:empheq|subequations)$/u.test(env!))
      depth += side === "begin" ? 1 : -1;
  }
  return depth !== 0;
}

const precededByGlobal = (source: string, at: number) =>
  /\\global\s*(?:\\(?:long|protected|outer)\s*)*$/u.test(source.slice(Math.max(0, at - 40), at));

/** What a body LaTeX may or may not run as written could have changed. */
function* uncertainParts(body: string): Generator<NumberingPart> {
  const uncertain = (name: string): NumberingPart => ({
    kind: "change",
    change: { kind: "uncertain", name, grouped: true },
  });
  for (const [, name, argument] of body.matchAll(
    /\\([A-Za-z@]+)\*?\s*(?:\[[^\]]*\]\s*)?(?:\{([^{}]*)\})?/gu,
  ))
    if (HEADING_LEVELS.has(name!)) yield uncertain(name!);
    else if (COUNTER_COMMANDS.has(name!) && argument) yield uncertain(argument.trim());
    else if (name === "begin" && argument && /^subequations$/u.test(argument)) yield UNCOUNTED;
    else if (name === "begin" && argument && NUMBERED.test(argument) && !argument.endsWith("*"))
      yield UNCOUNTED;
}
const UNCOUNTED: NumberingPart = { kind: "uncounted" };

interface Group {
  /** What closes it: `{`, `begingroup` or the environment's name. */
  readonly of: string;
  /** Whether it is an argument of a command that may not typeset it. */
  readonly argument: boolean;
  /** The command it is an argument of. */
  readonly owner: string;
  /** The environment it counts as, where that is not its own name. */
  readonly as?: string;
  /** Whether `DocumentCounters` knows of it. Most groups hold nothing that ends with them. */
  told: boolean;
  /** Whether the closing code of the document's own environment has run. */
  closed?: boolean;
  /** Definitions to restore at its end. */
  definitions?: Map<string, Meaning | undefined>;
}

/**
 * Reads the numbering parts of a source, leaving out every definition and literal. A call to a
 * command of the document's own is read as what it stands for.
 */
export function* numberingParts(
  value: string,
  own: NumberingShorthands = noShorthands(value),
): Generator<NumberingPart> {
  let source = text(value);
  const { length } = source;
  const token = /\\(begin|end)\s*\{([^{}]*)\}|\\([A-Za-z@]+)|\\[^]|[{}]/gu;
  const groups: Group[] = [];
  const deferred: string[] = [];
  let conditions = 0;
  let calls = 0;
  /** The command that may read the next group as its argument, and where it ends. */
  let owner = "";
  let ownerEnd = 0;
  // A call is replaced by its text, so positions are kept from the end. What lies within
  // `written` of it is the author's source. Before that stands the text of the call at `callAt`.
  let written = length;
  let callAt = 0;
  /** Whether Visual draws the displays the call's text holds. */
  let callDrawn = true;
  const inCall = (at: number) => source.length - at > written;
  const position = (at: number) => (inCall(at) ? callAt : length - (source.length - at));

  const replace = (from: number, end: number, expansion: string, drawn: boolean) => {
    if (!inCall(from)) {
      callAt = position(from);
      callDrawn = drawn;
    }
    written = Math.min(written, source.length - end);
    // A space keeps the last name apart from the letter after it, as TeX's tokens are.
    const joint = /\\[A-Za-z@]+$/u.test(expansion) ? " " : "";
    source = source.slice(0, from) + expansion + joint + source.slice(end);
    token.lastIndex = from;
    owner = "";
  };
  const argument = () => groups.some((group) => group.argument);
  /** A label in an argument may belong to a note or caption with a number of its own. */
  const labels = () => {
    for (const group of groups.toReversed()) {
      if (group.argument) return false;
      if (group.of !== "{" && group.of !== "begingroup") return true;
    }
    return true;
  };
  const change = (value: CounterChange): NumberingPart => ({ kind: "change", change: value });
  function* tell(): Generator<NumberingPart> {
    for (const group of groups) {
      if (group.told) continue;
      group.told = true;
      yield change({ kind: "scope", open: true, of: group.of, grouped: false });
    }
  }
  const open = (of: string, rest: Partial<Group> = {}) =>
    groups.push({ of, argument: false, owner: "", told: false, ...rest });
  /** Ends the innermost group `of` this kind. An unmatched one may have opened blocks ago. */
  function* close(of: string): Generator<NumberingPart, Group | undefined> {
    const environment = of !== "{" && of !== "begingroup";
    const at = environment ? groups.findLastIndex((group) => group.of === of) : groups.length - 1;
    const group = groups[at];
    if (group ? group.of !== of : groups.length) return;
    const ended = group ? groups.splice(at).toReversed() : [];
    for (const { definitions } of ended)
      for (const [name, meaning] of definitions ?? []) define(name, meaning);
    if (!group || group.told) yield change({ kind: "scope", open: false, of, grouped: false });
    return group;
  }
  function define(name: string, meaning: Meaning | undefined) {
    if (meaning) own.commands.set(name, meaning);
    else own.commands.delete(name);
    own.relevant.clear();
  }
  /** Installs a definition, for as long as its group lasts. */
  function install(name: string, meaning: Meaning, global: boolean) {
    const before = own.commands.get(name);
    const group = groups.at(-1);
    if (global) for (const { definitions } of groups) definitions?.delete(name);
    else if (group && !group.definitions?.has(name))
      (group.definitions ??= new Map()).set(name, before);
    // The branches of a condition can each give the name a meaning.
    const body = (one: Meaning) => (one.kind === "builtin" ? "\\" + one.name : one.body);
    const unsure = argument() || (conditions > 0 && before && body(before) !== body(meaning));
    define(
      name,
      unsure
        ? { kind: "opaque", body: (before ? body(before) : "") + " " + body(meaning) }
        : meaning,
    );
  }
  function* format(name: string, body: string, global: boolean): Generator<NumberingPart> {
    if (!global) yield* tell();
    yield change({
      kind: "format",
      name,
      // A space after a command ends its name and is not printed.
      value: body
        .replace(/(\\[A-Za-z@]+)\s+/gu, "$1")
        .replace(/\s+/gu, " ")
        .trim(),
      global,
      grouped: argument(),
    });
  }
  /** A display with the calls written out that hold its row breaks, labels or tags. */
  const rowsOf = (body: string) => {
    const call = /\\(?:([A-Za-z@]+)|[^])/gu;
    for (let match, count = 0; (match = call.exec(body)) && count < CALL_LIMIT;) {
      const meaning = match[1] && own.commands.get(match[1]);
      if (!meaning || meaning.kind !== "macro") continue;
      const marks = ROW_MARK.test(meaning.body);
      if (!marks && !meaning.parameters.length) continue;
      const expansion = expand(body, call.lastIndex, meaning.parameters, meaning.body);
      if (!expansion || !(marks || /\\\\/u.test(expansion.given))) continue;
      count++;
      body = `${body.slice(0, match.index)}${expansion.text} ${body.slice(expansion.end)}`;
      call.lastIndex = match.index;
    }
    return body.replace(/\\IEEEnonumber(?![A-Za-z])/gu, "\\nonumber");
  };
  /** Where what opened before `from` ends in this source, in LaTeX's words or the author's. */
  const closing = (env: string, from: number) => {
    const ending = endsDisplay(env);
    const close = /\\(?:end\s*\{([^{}]*)\}|([A-Za-z@]+)|[^])/gu;
    close.lastIndex = from;
    for (let match; (match = close.exec(source));) {
      if (match[1]?.trim() === env) return close.lastIndex;
      const meaning = match[2] && own.commands.get(match[2]);
      if (meaning && meaning.kind === "macro" && ending.test(meaning.body)) return close.lastIndex;
    }
    return undefined;
  };
  /** Finds where a display ends, replacing the author's commands that end it. */
  const displayEnd = (env: string, from: number) => {
    const ending = endsDisplay(env);
    const close = /\\(?:end\s*\{([^{}]*)\}|([A-Za-z@]+)|[^])/gu;
    close.lastIndex = from;
    for (let match; (match = close.exec(source));) {
      if (match[1]?.trim() === env) return { from: match.index, to: close.lastIndex };
      const meaning = match[2] && own.commands.get(match[2]);
      if (!meaning || meaning.kind !== "macro" || meaning.parameters.length) continue;
      if (!ending.test(meaning.body) || ++calls > CALL_LIMIT) continue;
      if (!inCall(match.index)) {
        callAt = position(match.index);
        callDrawn = false;
      }
      source = source.slice(0, match.index) + meaning.body + source.slice(close.lastIndex);
      written = Math.min(written, source.length - match.index - meaning.body.length);
      close.lastIndex = match.index;
    }
    return undefined;
  };
  const leaveOpen = (env: string, at: number): NumberingPart => {
    own.unclosed = { env, text: value.slice(at) };
    return { kind: "unclosed", at };
  };
  const { unclosed } = own;
  own.unclosed = undefined;
  const end = unclosed && closing(unclosed.env, 0);
  const inside = source.slice(0, end);
  // The display was not read again with what follows it, so this is its inside, and its labels name
  // rows that were not counted. A heading or another display shows that it was never closed.
  if (
    unclosed &&
    !value.startsWith(unclosed.text) &&
    !HEADING.test(inside) &&
    (unclosed.env === "subequations" ||
      !Array.from(inside.matchAll(/\\begin\s*\{([^{}]*)\}/gu)).some(([, env]) =>
        NUMBERED.test(env!),
      ))
  ) {
    yield UNCOUNTED;
    if (end === undefined) {
      own.unclosed = unclosed;
      return;
    }
    token.lastIndex = end;
  }
  for (;;) {
    const match = token.exec(source);
    if (!match) {
      // `\AtBeginDocument` runs after everything else in the preamble.
      if (!deferred.length) break;
      const late = deferred.splice(0).join("\n");
      replace(source.length, source.length, "\n" + late, false);
      continue;
    }
    const at = match.index;
    const end = token.lastIndex;
    const [whole, side, env = ""] = match;
    let word = match[3];

    if (whole === "{") {
      const reads = !!owner && end - ownerEnd < 256 && !source.slice(ownerEnd, at).trim();
      open("{", reads ? { argument: true, owner } : {});
      owner = "";
      continue;
    }
    if (whole === "}") {
      const group = yield* close("{");
      owner = group?.owner ?? "";
      ownerEnd = end;
      continue;
    }
    if (whole === "\\[") {
      // Without `\tag` such a display has no number, and its labels name what surrounds it.
      const last = source.indexOf("\\]", end);
      const body = last < 0 ? "" : source.slice(end, last);
      owner = "";
      if (!/\\tag(?![A-Za-z])/u.test(body)) continue;
      token.lastIndex = last + 2;
      yield { kind: "display", env: "equation*", body };
      continue;
    }

    if (side === "end") {
      const group = groups.findLast((one) => one.of === env);
      const code = own.environments.get(env)?.end;
      if (group && code && !group.closed && ++calls <= CALL_LIMIT) {
        group.closed = true;
        replace(at, end, `${code}\\end{${env}}`, false);
        continue;
      }
      const closed = yield* close(env);
      yield { kind: "close", env: closed?.as ?? env };
      owner = "";
      continue;
    }

    if (side === "begin") {
      owner = "";
      if (env === "subequations" && closing(env, end) === undefined) {
        yield* tell();
        yield leaveOpen(env, position(at));
        return;
      }
      const hidden = own.hidden.has("{" + env);
      if (hidden || UNFOLLOWED.test(env)) yield UNCOUNTED;
      // `\begin{empheq}[box=\fbox]{align}` is an `align` with decoration.
      const options = /^empheq\*?$/u.test(env) && latexSourceArgument(source, end, "[", "]");
      const inner =
        options !== false ? latexSourceArgument(source, options ? options.end : end) : undefined;
      const split = env === "subnumcases" ? latexSourceArgument(source, end) : undefined;
      const display = inner
        ? inner.value.split("=")[0]!.trim()
        : split
          ? "numcases"
          : env === "subeqnarray"
            ? "equation"
            : env;
      if (NUMBERED.test(display)) {
        const from = inner?.end ?? split?.end ?? end;
        const single = env === "subeqnarray";
        const drawn = !single && !inner && !split && (!inCall(at) || callDrawn);
        const start = position(at);
        const ending = displayEnd(env, from);
        if (!ending) {
          yield* tell();
          yield leaveOpen(env, start);
          return;
        }
        token.lastIndex = ending.to;
        let body = rowsOf(source.slice(from, ending.from));
        // IEEEtran letters these rows without stepping the counter as other rows do.
        if (/\\IEEEyes(?:sub)?number(?![A-Za-z])/u.test(body)) {
          yield UNCOUNTED;
          continue;
        }
        if (split) {
          open("subequations");
          yield* tell();
          yield { kind: "open", env: "subequations" };
          for (const key of labelsIn(split.value)) yield { kind: "label", key };
        }
        // `subeqnarray` takes one number and letters its rows, which only `\slabel` names.
        if (single)
          body = labelsIn(body)
            .map((key) => `\\label{${key}}`)
            .join("");
        if (
          !display.endsWith("*") ||
          /\\(?:tag(?![A-Za-z@])|(?:set|addto|(?:ref)?step)counter)/u.test(body)
        )
          // Visual pairs the equations it draws with the `equation` displays here. One it does
          // not draw goes by another name that numbers alike.
          yield {
            kind: "display",
            env: !drawn && display === "equation" ? "dmath" : display,
            body,
          };
        if (split) {
          yield* close("subequations");
          yield { kind: "close", env: "subequations" };
        }
        continue;
      }
      // `\begin{restatable}[title]{theorem}{key}` is the theorem, and defines `\key` to repeat it.
      if (/^restatable\*?$/u.test(env)) {
        const title = latexSourceArgument(source, end, "[", "]");
        const statement = latexSourceArgument(source, title?.end ?? end);
        const key = statement && latexSourceArgument(source, statement.end);
        const last = key ? source.indexOf(`\\end{${env}}`, key.end) : -1;
        if (key && last >= 0) {
          const begin = statement.value.trim();
          const body = `\\begin{${begin}}${source.slice(key.end, last)}\\end{${begin}}`;
          // `\key*` repeats the number. `\key` is where `restatable*` takes its own.
          install(
            key.value.trim(),
            { kind: "macro", parameters: [], body: `\\@ifstar{}{${body}}` },
            true,
          );
          if (env.endsWith("*")) token.lastIndex = last + env.length + 6;
          else {
            open(env, { as: begin });
            token.lastIndex = key.end;
            yield { kind: "open", env: begin };
          }
          continue;
        }
      }
      open(env);
      if (env === "subequations") yield* tell();
      if (APPENDIX.has(env)) {
        yield* tell();
        yield { kind: "appendix", command: "appendices", starred: false };
      }
      yield { kind: "open", env };
      const code = !hidden && own.environments.get(env);
      if (code && relevant(code.begin, own) && ++calls <= CALL_LIMIT) {
        const expansion = expand(source, end, code.parameters, code.begin);
        if (expansion) replace(at, expansion.end, expansion.text, false);
      }
      continue;
    }

    if (!word) {
      owner = "";
      continue;
    }
    // The author's own command.
    const meaning = own.commands.get(word);
    const half = meaning?.kind === "macro" && isHalfDisplay(meaning.body);
    if (own.hidden.has("\\" + word) && !half) {
      yield UNCOUNTED;
      if (meaning && meaning.kind !== "builtin") yield* uncertainParts(meaning.body);
      owner = word;
      ownerEnd = end;
      continue;
    }
    if (meaning?.kind === "builtin") word = meaning.name;
    else if (meaning) {
      const expansion =
        meaning.kind === "macro" && expand(source, end, meaning.parameters, meaning.body);
      const counts = bearsOnNumbers(word, own);
      if (!expansion || calls >= CALL_LIMIT) {
        if (counts) yield* uncertainParts(meaning.body);
        owner = word;
        ownerEnd = end;
      } else if (counts || relevant(expansion.given, own)) {
        calls++;
        replace(at, expansion.end, expansion.text, !counts || own.open.has(word));
      } else {
        token.lastIndex = expansion.end;
        owner = "";
      }
      continue;
    }
    const name = word;

    if (DEFINERS.has(name)) {
      const definition = definitionAt(source, end, name);
      if (!definition) continue;
      token.lastIndex = definition.end;
      owner = "";
      const { parameters, body, closing } = definition;
      const global = name.startsWith("g") || name.startsWith("x") || precededByGlobal(source, at);
      const counter = /^the([A-Za-z]+)$/u.exec(definition.name)?.[1];
      if (definition.environment) {
        if (parameters)
          own.environments.set(definition.name, {
            parameters,
            begin: body.value,
            end: closing.value,
          });
        else own.environments.delete(definition.name);
      } else if (counter)
        // `\edef` fixes the number as it stands here.
        yield* format(
          counter,
          /^[ex]def$/u.test(name) && body.value.includes("\\") ? UNREADABLE : body.value,
          global,
        );
      else if (
        !/^[Pp]rovide/u.test(name) ||
        !(own.commands.has(definition.name) || READ.has(definition.name))
      ) {
        // A heading built from LaTeX's internals still numbers, but not in a way read here.
        const internal =
          HEADING_LEVELS.has(definition.name) &&
          /\\(?:@ifnextchar|@dblarg|csname|@sect)(?![A-Za-z@])/u.test(body.value);
        install(
          definition.name,
          internal
            ? { kind: "opaque", body: "\\" + definition.name }
            : parameters
              ? { kind: "macro", parameters, body: body.value }
              : { kind: "opaque", body: body.value },
          global,
        );
      }
      continue;
    }
    if (COPIERS.has(name)) {
      const pair = (
        name === "let" ? COPIED : /^\s*\{?\s*\\([A-Za-z@]+)\s*\}?\s*\{?\s*\\([A-Za-z@]+)\s*\}?/u
      ).exec(source.slice(end, end + 256));
      if (!pair) continue;
      token.lastIndex = end + pair[0].length;
      owner = "";
      const [, copy, original] = pair;
      const counter = /^the([A-Za-z]+)$/u.exec(copy!)?.[1];
      if (counter) yield* format(counter, original ? "\\" + original : UNREADABLE, false);
      else
        install(
          copy!,
          (original && own.commands.get(original)) ||
            (original && original !== "relax" && /^[A-Za-z@]/u.test(original)
              ? { kind: "builtin", name: original }
              : { kind: "macro", parameters: [], body: "" }),
          false,
        );
      continue;
    }
    if (name === "AtBeginDocument" || name === "AtEndPreamble") {
      const body = latexSourceArgument(source, end);
      if (!body) continue;
      deferred.push(body.value);
      token.lastIndex = body.end;
      continue;
    }
    // `\apptocmd{\appendix}{…}{}{}` and `\g@addto@macro\appendix{…}` add to a command without
    // arguments. What they add runs after it.
    if (/^(?:apptocmd|appto|g@addto@macro)$/u.test(name)) {
      const target = /^\s*\{?\s*\\([A-Za-z@]+)\s*\}?/u.exec(source.slice(end, end + 256));
      const added = target && latexSourceArgument(source, end + target[0].length);
      const extended = target?.[1];
      if (added && extended && (MATTER.has(extended) || APPENDIX.has(extended))) {
        token.lastIndex = added.end;
        const first = `scient@${extended}`;
        const before: Meaning = own.commands.get(extended) ?? { kind: "builtin", name: extended };
        if (!own.commands.has(first)) define(first, before);
        const body = before.kind === "macro" ? before.body : "\\" + first;
        install(extended, { kind: "macro", parameters: [], body: `${body} ${added.value}` }, true);
        continue;
      }
    }

    if (name === "begingroup" || name === "bgroup") {
      open(name === "bgroup" ? "{" : name);
      owner = "";
      continue;
    }
    if (name === "endgroup" || name === "egroup") {
      yield* close(name === "egroup" ? "{" : "begingroup");
      owner = "";
      continue;
    }
    if (name === "label") {
      const argumentRange = latexSourceArgument(source, end);
      if (!argumentRange) continue;
      token.lastIndex = argumentRange.end;
      const [key] = labelsIn(source.slice(at, argumentRange.end));
      if (key && labels()) yield { kind: "label", key };
      continue;
    }

    // Conditions Visual cannot decide.
    const branches = latexArgumentTest(name) || ARGUMENT_BRANCHES.test(name);
    if (branches && latexSourceArgument(source, end)) {
      const tests = /comp$/u.test(name) ? 3 : /(?:equal|string|greater|less)$/u.test(name) ? 2 : 1;
      let after: number | undefined = end;
      for (let index = 0; index < tests && after !== undefined; index++)
        after = argumentAt(source, after)?.end;
      const yes = after === undefined ? null : latexSourceArgument(source, after);
      const no = yes && latexSourceArgument(source, yes.end);
      if (!yes) continue;
      if (!relevant(yes.value + (no?.value ?? ""), own)) token.lastIndex = no?.end ?? yes.end;
      else if (++calls <= CALL_LIMIT)
        replace(
          at,
          no?.end ?? yes.end,
          `\\${TEST.if} ${yes.value}\\${TEST.else} ${no?.value ?? ""}\\${TEST.fi} `,
          true,
        );
      owner = "";
      continue;
    }
    if (
      name === TEST.if ||
      (name.startsWith("if") && latexOpensConditional(name, source, end, () => own.preamble))
    ) {
      yield* tell();
      yield change({ kind: "condition", at: "if", grouped: false });
      conditions++;
      owner = "";
      // The names a test compares are not run.
      const operands =
        name === "ifx"
          ? /^\s*(?:\\[A-Za-z@]+|\\?[^])\s*(?:\\[A-Za-z@]+|\\?[^])/u
          : name === "ifdefined"
            ? /^\s*\\[A-Za-z@]+/u
            : undefined;
      token.lastIndex = end + (operands?.exec(source.slice(end, end + 256))?.[0].length ?? 0);
      continue;
    }
    if (/^(?:else|or|fi|scient@else|scient@fi)$/u.test(name)) {
      const last = name.endsWith("fi");
      // Groups a branch opened belong to it.
      yield* tell();
      yield change({ kind: "condition", at: last ? "fi" : "else", grouped: false });
      if (last && conditions) conditions--;
      owner = "";
      continue;
    }

    const star = /\s*\*/uy;
    star.lastIndex = end;
    const starred = star.test(source);
    const after = starred ? star.lastIndex : end;
    if (name === "@ifstar" || name === "secdef") {
      const first = argumentAt(source, end);
      const second = first && argumentAt(source, first.end);
      if (!second) continue;
      star.lastIndex = second.end;
      const chosen = star.test(source);
      const to = chosen ? star.lastIndex : second.end;
      const use = chosen === (name === "@ifstar") ? first : second;
      if (++calls <= CALL_LIMIT) replace(at, to, use.value, !inCall(at) || callDrawn);
      continue;
    }
    if (HEADING_LEVELS.has(name) || name === "@startsection") {
      let command = name;
      let from: number | undefined = after;
      let unnumbered = starred;
      if (name === "@startsection") {
        from = end;
        for (let index = 0; index < 6 && from !== undefined; index++) {
          const part = argumentAt(source, from);
          if (!index) command = part?.value.trim() ?? "";
          from = part?.end;
        }
        if (from === undefined || !HEADING_LEVELS.has(command)) continue;
        star.lastIndex = from;
        unnumbered = star.test(source);
        if (unnumbered) from = star.lastIndex;
      }
      owner = command;
      ownerEnd = from;
      token.lastIndex = from;
      if (unnumbered) continue;
      const short = latexSourceArgument(source, from, "[", "]");
      const title = argumentAt(source, short?.end ?? from);
      // `{\section}` only names the command.
      if (!title || !/^(?:\{|\\[A-Za-z])/u.test(source.slice(short?.end ?? from).trimStart()))
        continue;
      token.lastIndex = title.end;
      owner = "";
      if (argument()) yield change({ kind: "uncertain", name: command, grouped: true });
      else yield { kind: "heading", command, labels: labelsIn(title.value) };
      continue;
    }
    if (APPENDIX.has(name)) {
      if (!argument()) yield { kind: "appendix", command: name, starred };
      owner = name;
      ownerEnd = after;
      continue;
    }
    if (MATTER.has(name)) {
      if (!argument()) yield { kind: "matter", main: name === "mainmatter" };
      owner = "";
      continue;
    }
    if (name === "setsecnumdepth" || name === "maxsecnumdepth") {
      const level = latexSourceArgument(source, end);
      if (!level) continue;
      token.lastIndex = level.end;
      const named = level.value.trim();
      yield change({
        kind: "depth",
        value: HEADING_LEVELS.get(named) ?? DEPTHS[named],
        lasting: name === "maxsecnumdepth",
        grouped: argument(),
      });
      continue;
    }
    if (COUNTER_COMMANDS.has(name)) {
      const option = latexSourceArgument(source, after, "[", "]");
      const counter = latexSourceArgument(source, option?.end ?? after);
      if (!counter) continue;
      token.lastIndex = counter.end;
      owner = "";
      const grouped = argument();
      const named = counter.value.trim();
      if (name.endsWith("stepcounter")) {
        yield change({ kind: "step", name: named, labels: name === "refstepcounter", grouped });
        continue;
      }
      if (name === "newcounter") {
        const within = latexSourceArgument(source, counter.end, "[", "]");
        token.lastIndex = within?.end ?? counter.end;
        yield change({ kind: "new", name: named, within: within?.value.trim(), grouped });
        continue;
      }
      const second = latexSourceArgument(source, counter.end);
      if (!second) continue;
      token.lastIndex = second.end;
      const written = second.value.trim();
      yield change(
        name.endsWith("counter")
          ? {
              kind: name === "setcounter" ? "set" : "add",
              name: named,
              value: /^[+-]?\d{1,9}$/u.test(written) ? Number(written) : undefined,
              from: /^\\value\s*\{\s*([A-Za-z@]+)\s*\}$/u.exec(written)?.[1],
              grouped,
            }
          : {
              kind: "within",
              name: named,
              parent: written,
              removes: name === "counterwithout" || name === "@removefromreset",
              prints: !name.startsWith("@") && !starred,
              style: option?.value.trim() || "\\arabic",
              grouped,
            },
      );
      continue;
    }

    // Any other command. It may read the groups after it.
    const option = latexSourceArgument(source, after, "[", "]");
    ownerEnd = after;
    if (option && !relevant(option.value, own)) ownerEnd = token.lastIndex = option.end;
    owner = TYPESETS.has(name) ? "" : name;
  }
  yield* tell();
}
