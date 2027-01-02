import { latexArgumentTest, latexOpensConditional } from "../latexDocumentOwnCommands";
import { latexSourceArgument, maskLatexSource } from "../latexSourceSyntax";
import { labelArgument, labelsIn, literalLabelKey } from "../latexLabelKeys";
import { declaredClass, HEADING_LEVELS } from "./inkCounterClasses";
import { COPIED } from "./inkCounterConditions";
import { expandMathMacro } from "./inkMathExpansion";
import type { EquationFilter, EquationReferences } from "./inkEquationReferences";
import {
  CAPTION_COMMANDS,
  captionCommandAt,
  captionCounter,
  COUNTER_COMMANDS,
  counterCommandAt,
  type CounterChange,
  type NumberedCaption,
} from "./inkCounterCommands";

export interface NumberedDisplay {
  readonly filter?: EquationFilter | undefined;
  readonly env: string;
  /** Where it opens in the source, or where the author's command that prints it stands. */
  readonly at: number;
  /** What stands between the delimiters, with comments blanked. */
  readonly body: string;
}

/** What bears on numbers in a source, in the order LaTeX meets it. */
export type NumberingPart =
  | { readonly kind: "change"; readonly change: CounterChange }
  | { readonly kind: "appendix"; readonly command: string; readonly starred: boolean }
  | { readonly kind: "matter"; readonly main: boolean }
  | { readonly kind: "heading"; readonly command: string; readonly labels: readonly string[] }
  | { readonly kind: "open" | "close"; readonly env: string }
  | ({ readonly kind: "display" } & NumberedDisplay)
  /** `grouped` in an argument, whose command may number it. */
  | { readonly kind: "label"; readonly key: string; readonly grouped: boolean }
  | ({ readonly kind: "caption" } & NumberedCaption)
  /** `\ContinuedFloat`, after which a float repeats the last number. */
  | { readonly kind: "continued" }
  /** A command that prints a panel with a letter Visual does not read. */
  | { readonly kind: "panel" }
  /** A numbered display Visual does not count. */
  | { readonly kind: "uncounted" };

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
  readonly parameters: readonly Parameter[] | null;
  readonly begin: string;
  readonly end: string;
}

/** What the document has defined so far. Reading its source in order adds to it. */
interface NumberingShorthands extends DisplayShorthands {
  readonly references?: EquationReferences | undefined;
  readonly preamble: string;
  readonly commands: Map<string, Meaning>;
  /** Final definitions alone cannot describe names that changed during the reading. */
  readonly redefined: Set<string>;
  readonly environments: Map<string, OwnEnvironment>;
  /** Names known to have no effect on numbering, including their dependencies. */
  readonly inert: Set<string>;
  /** What an earlier source left open, and the text to read it again from. */
  unclosed?: { readonly env: string; readonly text: string } | undefined;
}
const noShorthands = (preamble = ""): NumberingShorthands => ({
  open: new Map(),
  close: new Map(),
  hidden: new Set(),
  preamble,
  commands: new Map(),
  redefined: new Set(),
  environments: new Map(),
  inert: new Set(),
});

/** The author's own commands and environments, to follow wherever the document calls them. */
export function numberingShorthands(
  preamble: string,
  shorthands: DisplayShorthands,
  references?: EquationReferences,
): NumberingShorthands {
  const source = text(preamble);
  const own: NumberingShorthands = { ...noShorthands(source), ...shorthands, references };
  // Reading the preamble installs its definitions. Its counters belong to `DocumentCounters`.
  for (const _part of numberingParts(declaredClass(source).definitions + source, own));
  own.unclosed = undefined;
  return own;
}

/** A format no number can be printed from. */
export const UNREADABLE = "\\unreadable";

/** What cannot stand inside a display. */
const HEADING = new RegExp(`\\\\(?:${[...HEADING_LEVELS.keys()].join("|")})(?![A-Za-z@])`, "u");
/** The displays that can hold a number. `subequations` is read as an environment of displays. */
const NUMBERED =
  /^(?:equation|align|alignat|xalignat|flalign|eqnarray|gather|multline|dmath|IEEEeqnarray|numcases)\*?$/u;
/** Displays that number in ways of their own. */
const UNFOLLOWED = /^(?:dgroup|dseries|darray)$/u;

const words = (list: string) => new Set(list.split(/\s+/u));
const DEFINERS = words(
  "newcommand renewcommand providecommand DeclareRobustCommand def gdef edef xdef " +
    "NewDocumentCommand RenewDocumentCommand ProvideDocumentCommand DeclareDocumentCommand " +
    "newenvironment renewenvironment NewDocumentEnvironment RenewDocumentEnvironment " +
    "ProvideDocumentEnvironment DeclareDocumentEnvironment",
);
const COPIERS = words("let NewCommandCopy RenewCommandCopy DeclareCommandCopy LetLtxMacro");
const MATTER = words("frontmatter mainmatter backmatter");
const APPENDIX = words("appendix appendices");
/** Every other command read below. */
const STRUCTURE = words(
  "begin end begingroup endgroup bgroup egroup label else or fi setsecnumdepth maxsecnumdepth " +
    "@startsection @ifstar secdef tag nonumber notag cr IEEEnonumber IEEEyesnumber IEEEyessubnumber " +
    "captionsetup ContinuedFloat subfloat subfigure subtable",
);
const READ = new Set([
  ...HEADING_LEVELS.keys(),
  ...COUNTER_COMMANDS,
  ...CAPTION_COMMANDS,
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
// After the one required argument, another group is ordinary document content.
const ONE_ARGUMENT = words("includegraphics vspace hspace subfloat subfigure subtable");
const DEPTHS: Readonly<Record<string, number>> = { book: -2, none: -10, all: 50 };
// Conditions written as arguments are read as if they were written out. No document has these.
const TEST = { if: "scient@if", else: "scient@else", fi: "scient@fi" };

/** Calls one source may expand, and the characters each may become. */
const CALL_LIMIT = 500;
const EXPANSION_LIMIT = 16_384;

const text = (source: string) => maskLatexSource(source, { literals: true });
const endsDisplay = (env: string) =>
  new RegExp(`\\\\end\\s*\\{\\s*${env.replace("*", "\\*")}\\s*\\}`, "u");

const isRead = (name: string, references: boolean) =>
  READ.has(name) ||
  (references && /^(?:mathtoolsset|eqref|refeq|noeqref)$/u.test(name)) ||
  DEFINERS.has(name) ||
  COPIERS.has(name) ||
  ARGUMENT_BRANCHES.test(name) ||
  /^(?:if|scient@)/u.test(name);

// These are inputs to the wider context as well as to the counter scanner.
const affectsContext = (name: string, references: boolean) =>
  isRead(name, references) ||
  /^(?:footnote.*|clearpage|newpage|mathtoolsset|[A-Za-z]*caption[A-Za-z]*)$/u.test(name);

/** Which document commands could change the next reading? Walk from effects
 * back to callers once, after all forward declarations. A scoped or replaced
 * definition stays suspect even if the last definition is harmless. Cycles
 * and shared callees cost at most one visit per edge. Discard the edges. */
export function contextCommands(own: NumberingShorthands): ReadonlySet<string> {
  const affected = own.redefined;
  const callers = new Map<string, string[]>();
  for (const [name, meaning] of own.commands) {
    if (
      meaning.kind === "opaque" ||
      own.hidden.has("\\" + name) ||
      own.open.has(name) ||
      own.close.has(name)
    ) {
      affected.add(name);
      continue;
    }
    const body = meaning.kind === "builtin" ? "\\" + meaning.name : meaning.body;
    for (const [token, child] of body.matchAll(/\\(?:([A-Za-z@]+)|[^])/gu)) {
      if (token === "\\\\" || (child && affectsContext(child, !!own.references))) {
        affected.add(name);
        break;
      }
      if (!child || (!own.commands.has(child) && !affected.has(child))) continue;
      const list = callers.get(child);
      if (list) list.push(name);
      else callers.set(child, [name]);
    }
  }
  // Set iteration visits newly added callers and stops at a fixed point.
  for (const name of affected) for (const caller of callers.get(name) ?? []) affected.add(caller);
  return affected;
}

export function mayAffectContext(
  source: string,
  commands: ReadonlySet<string>,
  references: boolean,
) {
  if (source.includes("showonlyrefs")) return true;
  if (!source.includes("\\")) return false;
  for (const [, name] of source.matchAll(/\\(?:([A-Za-z@]+)|[^])/gu)) {
    if (name && (commands.has(name) || affectsContext(name, references))) return true;
  }
  return false;
}

/** Follow aliases without using the JS call stack. Cache even an unknown name:
 * a later definition of it can change a previously visited command. */
function bearsOnNumbers(name: string, own: NumberingShorthands): boolean {
  if (own.inert.has(name)) return false;
  const pending = [name];
  const seen = new Set<string>();
  while (pending.length) {
    const word = pending.pop()!;
    if (own.inert.has(word) || seen.has(word)) continue;
    seen.add(word);
    const meaning = own.commands.get(word);
    if (meaning?.kind === "builtin") {
      if (isRead(meaning.name, !!own.references)) return true;
      continue;
    }
    if (own.hidden.has("\\" + word)) return true;
    if (!meaning) {
      if (isRead(word, !!own.references)) return true;
      continue;
    }
    for (const [token, child] of meaning.body.matchAll(/\\(?:([A-Za-z@]+)|[^])/gu)) {
      if (token === "\\\\") return true;
      if (child) pending.push(child);
    }
  }
  for (const word of seen) own.inert.add(word);
  return false;
}
function relevant(source: string, own: NumberingShorthands) {
  for (const [token, name] of source.matchAll(/\\(?:([A-Za-z@]+)|[^])/gu))
    if (token === "\\\\" || (name && bearsOnNumbers(name, own))) return true;
  return false;
}

/** Expand only calls that can change a row, including a nested matrix or a
 * counter in an argument. A copied primitive keeps its meaning even if the
 * original name is later redefined. Never count a partially expanded display. */
function displayBody(body: string, own: NumberingShorthands): string | undefined {
  const call = /\\(?:([A-Za-z@]+)|[^])/gu;
  // One limit bounds output growth and another bounds the work of splicing
  // nested calls back onto the unprocessed input, even for a recursive call.
  let budget = EXPANSION_LIMIT + body.length * 4;
  let remainingWork = EXPANSION_LIMIT * CALL_LIMIT;
  let from = 0;
  let result = "";
  for (let match; (match = call.exec(body));) {
    const name = match[1];
    if (!name) continue;
    const meaning = own.commands.get(name);
    if (!meaning) {
      if (COPIERS.has(name)) return;
      if (DEFINERS.has(name)) {
        const def = definitionAt(body, call.lastIndex, name);
        // Do not read row markers out of a definition. When it changes
        // numbering we would need to follow its scope inside the display.
        if (
          !def ||
          def.environment ||
          bearsOnNumbers(def.name, own) ||
          relevant(def.body.value, own)
        )
          return;
        call.lastIndex = def.end;
      }
      continue;
    }
    const affects = isRead(name, !!own.references) || bearsOnNumbers(name, own);
    if (!affects && (meaning.kind !== "macro" || !meaning.parameters.length)) continue;
    if (meaning.kind === "opaque") return;
    const copy = meaning.kind === "builtin";
    const expansion = copy
      ? { text: "\\" + meaning.name, given: "", end: call.lastIndex }
      : expand(body, call.lastIndex, meaning.parameters, meaning.body);
    if (!expansion) {
      if (affects) return;
      continue;
    }
    if (!affects && !relevant(expansion.given, own)) {
      call.lastIndex = expansion.end;
      continue;
    }
    budget -= expansion.text.length + 1;
    if (budget < 0) return;
    result += body.slice(from, match.index);
    const replacement = expansion.text + (/\\[A-Za-z@]+$/u.test(expansion.text) ? " " : "");
    // A nested shorthand may consume arguments that follow the outer call.
    if (!copy && containsOwnCommand(expansion.text, own)) {
      remainingWork -= body.length - match.index;
      if (remainingWork < 0) return;
      body = replacement + body.slice(expansion.end);
      from = call.lastIndex = 0;
    } else {
      result += replacement;
      from = call.lastIndex = expansion.end;
    }
  }
  return from || result ? result + body.slice(from) : body;
}

function containsOwnCommand(body: string, own: NumberingShorthands) {
  for (const [, name] of body.matchAll(/\\(?:([A-Za-z@]+)|[^])/gu)) {
    if (name && (own.commands.has(name) || DEFINERS.has(name) || COPIERS.has(name))) return true;
  }
  return false;
}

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

const uncertain = (name: string): NumberingPart => ({
  kind: "change",
  change: { kind: "uncertain", name, grouped: true },
});
/** A caption LaTeX may not run, or that may be of either kind. */
const UNCERTAIN_CAPTION = [uncertain("figure"), uncertain("table")];

/** What a body LaTeX may or may not run as written could have changed. */
function* uncertainParts(body: string): Generator<NumberingPart> {
  for (const [, name, argument] of body.matchAll(
    /\\([A-Za-z@]+)\*?\s*(?:\[[^\]]*\]\s*)?(?:\{([^{}]*)\})?/gu,
  ))
    if (HEADING_LEVELS.has(name!)) yield uncertain(name!);
    else if (COUNTER_COMMANDS.has(name!) && argument) yield uncertain(argument.trim());
    else if (CAPTION_COMMANDS.has(name!)) yield* UNCERTAIN_CAPTION;
    else if (name === "begin" && argument && /^subequations$/u.test(argument)) yield UNCOUNTED;
    else if (name === "begin" && argument && NUMBERED.test(argument) && !argument.endsWith("*"))
      yield UNCOUNTED;
}
const UNCOUNTED: NumberingPart = { kind: "uncounted" };

interface Group {
  equationSettings?: EquationReferences["settings"];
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
  /** Whether this group has changed the target of a following label. */
  labels?: boolean;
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
  continued = false,
): Generator<NumberingPart> {
  const { unclosed } = own;
  own.unclosed = undefined;
  if (unclosed && continued) value = unclosed.text + "\n" + value;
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
  const inCall = (at: number) => source.length - at > written;
  const position = (at: number) => (inCall(at) ? callAt : length - (source.length - at));
  /** What precedes this source in `value`. A display that opened there has a negative place. */
  const carried = unclosed && continued ? unclosed.text.length + 1 : 0;

  const replace = (from: number, end: number, expansion: string) => {
    if (!inCall(from)) callAt = position(from);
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
  /** A counter advances globally, but \@currentlabel only changes until this group ends.
   * Environments already save the target when they open. Plain groups need it on first use. */
  function* saveLabelTarget(): Generator<NumberingPart> {
    const group = groups.at(-1);
    if (!group || group.labels || (group.of !== "{" && group.of !== "begingroup")) return;
    group.labels = true;
    yield { kind: "open", env: group.of };
  }
  /** Ends the innermost group `of` this kind. An unmatched one may have opened blocks ago. */
  function* close(of: string): Generator<NumberingPart, Group | undefined> {
    const environment = of !== "{" && of !== "begingroup";
    const at = environment ? groups.findLastIndex((group) => group.of === of) : groups.length - 1;
    const group = groups[at];
    if (group ? group.of !== of : groups.length) return;
    const ended = group ? groups.splice(at).toReversed() : [];
    for (const { definitions, equationSettings } of ended) {
      if (own.references && equationSettings) own.references.settings = equationSettings;
      for (const [name, meaning] of definitions ?? []) define(name, meaning);
    }
    if (!group || group.told) yield change({ kind: "scope", open: false, of, grouped: false });
    if (group?.labels) yield { kind: "close", env: of };
    return group;
  }
  function define(name: string, meaning: Meaning | undefined) {
    if (own.commands.has(name)) own.redefined.add(name);
    if (meaning) own.commands.set(name, meaning);
    else own.commands.delete(name);
    // An unrelated local definition need not invalidate all other commands.
    // Replacing any known dependency that could affect numbering still must.
    if (own.inert.delete(name) && bearsOnNumbers(name, own)) own.inert.clear();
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
  function* captions(name: string): Generator<NumberingPart> {
    yield* tell();
    yield change({ kind: "captions", name: name.trim(), grouped: argument() });
  }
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
      if (!inCall(match.index)) callAt = position(match.index);
      source = source.slice(0, match.index) + meaning.body + source.slice(close.lastIndex);
      written = Math.min(written, source.length - match.index - meaning.body.length);
      close.lastIndex = match.index;
    }
    return undefined;
  };
  const abandoned = unclosed && !continued;
  if (abandoned) yield UNCOUNTED;
  const end = abandoned ? closing(unclosed.env, 0) : undefined;
  const inside = source.slice(0, end);
  // The display was not read again with what follows it, so this is its inside, and its labels name
  // rows that were not counted. A heading or another display shows that it was never closed.
  if (
    abandoned &&
    !HEADING.test(inside) &&
    (unclosed.env === "subequations" ||
      !Array.from(inside.matchAll(/\\begin\s*\{([^{}]*)\}/gu)).some(([, env]) =>
        NUMBERED.test(env!),
      ))
  ) {
    if (end === undefined) {
      own.unclosed = { env: unclosed.env, text: "" };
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
      replace(source.length, source.length, "\n" + late);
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
      owner = group && !ONE_ARGUMENT.has(group.owner) ? group.owner : "";
      ownerEnd = end;
      continue;
    }
    if (whole === "\\[") {
      // Without `\tag` such a display has no number, and its labels name what surrounds it.
      const last = source.indexOf("\\]", end);
      const body = last < 0 ? "" : displayBody(source.slice(end, last), own);
      owner = "";
      if (body === undefined) {
        token.lastIndex = last + 2;
        yield UNCOUNTED;
        continue;
      }
      if (!/\\tag(?![A-Za-z])/u.test(body)) continue;
      token.lastIndex = last + 2;
      own.references?.readInside(body);
      yield {
        kind: "display",
        filter: own.references?.filter,
        env: "equation*",
        at: position(at) - carried,
        body,
      };
      continue;
    }

    if (side === "end") {
      const group = groups.findLast((one) => one.of === env);
      const code = own.environments.get(env)?.end;
      if (group && code && !group.closed && relevant(code, own)) {
        group.closed = true;
        const expansion = ++calls <= CALL_LIMIT && expand(source, end, [], code);
        if (expansion) {
          replace(at, end, `${expansion.text}\\end{${env}}`);
          continue;
        }
        yield* uncertainParts(code);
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
        own.unclosed = { env, text: value.slice(position(at)) };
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
        const start = position(at);
        const ending = displayEnd(env, from);
        if (!ending) {
          yield* tell();
          own.unclosed = { env, text: value.slice(start) };
          return;
        }
        token.lastIndex = ending.to;
        let body = displayBody(source.slice(from, ending.from), own);
        // IEEEtran letters these rows without stepping the counter as other rows do.
        if (body === undefined || /\\IEEEyes(?:sub)?number(?![A-Za-z])/u.test(body)) {
          yield UNCOUNTED;
          continue;
        }
        own.references?.readInside(body);
        if (split) {
          open("subequations");
          yield* tell();
          yield { kind: "open", env: "subequations" };
          for (const key of labelsIn(split.value)) yield { kind: "label", key, grouped: false };
        }
        // `subeqnarray` takes one number and letters its rows, which only `\slabel` names.
        if (single)
          body = labelsIn(body)
            .map((key) => `\\label{${key}}`)
            .join("");
        if (
          !display.endsWith("*") ||
          (display === "equation*" && /\\label(?![A-Za-z@])/u.test(body)) ||
          /\\(?:tag(?![A-Za-z@])|(?:set|addto|(?:ref)?step)counter)/u.test(body)
        )
          yield {
            kind: "display",
            filter: own.references?.filter,
            env: display,
            at: start - carried,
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
      if (env === "subequations" || captionCounter(env)) yield* tell();
      if (APPENDIX.has(env)) {
        yield* tell();
        yield { kind: "appendix", command: "appendices", starred: false };
      }
      yield { kind: "open", env };
      const code = !hidden && own.environments.get(env);
      if (code && relevant(code.begin, own)) {
        const expansion =
          code.parameters &&
          ++calls <= CALL_LIMIT &&
          expand(source, end, code.parameters, code.begin);
        if (expansion) replace(at, expansion.end, expansion.text);
        else yield* uncertainParts(code.begin);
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
        replace(at, expansion.end, expansion.text);
      } else {
        token.lastIndex = expansion.end;
        owner = "";
      }
      continue;
    }
    const name = word;

    if (own.references) {
      if (name === "mathtoolsset") {
        const options = latexSourceArgument(source, end);
        if (!options) continue;
        const group = groups.at(-1);
        if (group) group.equationSettings ??= own.references.settings;
        own.references.configure(options.value);
        token.lastIndex = options.end;
        owner = "";
        continue;
      }
      own.references.read(name, source, end);
    }

    if (DEFINERS.has(name)) {
      const definition = definitionAt(source, end, name);
      if (!definition) continue;
      token.lastIndex = definition.end;
      owner = "";
      const { parameters, body, closing } = definition;
      const global = name.startsWith("g") || name.startsWith("x") || precededByGlobal(source, at);
      const counter = /^(?:the(?=[A-Za-z]+$)|(?=p@))([A-Za-z@]+)$/u.exec(definition.name)?.[1];
      if (definition.name === "@captype") yield* captions(body.value);
      else if (definition.environment) {
        own.environments.set(definition.name, {
          parameters,
          begin: body.value,
          end: closing.value,
        });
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
      const argumentRange = labelArgument(source, end);
      if (!argumentRange) continue;
      token.lastIndex = argumentRange.end;
      const key = literalLabelKey(argumentRange.value);
      if (key) yield { kind: "label", key, grouped: !labels() };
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
      if (++calls <= CALL_LIMIT) replace(at, to, use.value);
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
      own.references?.readInside(title.value);
      owner = "";
      if (argument()) yield change({ kind: "uncertain", name: command, grouped: true });
      else {
        yield* saveLabelTarget();
        yield { kind: "heading", command, labels: labelsIn(title.value) };
      }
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
      const command = counterCommandAt(source, name, after, argument(), starred);
      if (!command) continue;
      token.lastIndex = command.end;
      owner = "";
      if (command.change.kind === "step" && command.change.labels) yield* saveLabelTarget();
      yield change(command.change);
      continue;
    }

    if (CAPTION_COMMANDS.has(name)) {
      const caption = captionCommandAt(source, name, after);
      if (!caption) continue;
      token.lastIndex = caption.end;
      own.references?.readInside(caption.text);
      owner = "";
      const inside = labelsIn(caption.text);
      if (argument()) {
        yield* UNCERTAIN_CAPTION;
        for (const key of inside) yield { kind: "label", key, grouped: true };
        continue;
      }
      // \captionof sets \@captype for the rest of its group. Other captions
      // may be inside a custom float that only DocumentCounters knows.
      if (name === "captionof" && caption.name) yield* captions(caption.name);
      else yield* tell();
      yield* saveLabelTarget();
      yield {
        kind: "caption",
        name: caption.name,
        panel: name.includes("sub"),
        starred,
        labels: inside,
      };
      continue;
    }
    if (name === "captionsetup") {
      const settings = latexSourceArgument(source, end);
      if (!settings) continue;
      token.lastIndex = settings.end;
      owner = "";
      const type = /(?:^|,)\s*type\*?\s*=\s*\{?\s*([A-Za-z]+)/u.exec(settings.value)?.[1];
      if (type) yield* captions(type);
      continue;
    }
    if (name === "ContinuedFloat") {
      owner = "";
      yield { kind: "continued" };
      continue;
    }

    if (/^sub(?:float|figure|table)$/u.test(name)) {
      owner = name;
      ownerEnd = after;
      for (let option; (option = latexSourceArgument(source, ownerEnd, "[", "]"));) {
        for (const key of labelsIn(option.value)) yield { kind: "label", key, grouped: true };
        token.lastIndex = ownerEnd = option.end;
      }
      yield { kind: "panel" };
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
