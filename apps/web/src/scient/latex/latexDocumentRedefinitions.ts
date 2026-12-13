import { latexBodyDefinitionRun, type LatexBodyDefinition } from "./latexDocumentMacros";
import { latexSourceArgument, maskLatexSource } from "./latexSourceSyntax";

// Forms that define or change the control word after them, braced or not.
const NAMED_FORMS =
  "[egx]?def|let|futurelet|(?:new|renew|provide)command|DeclareRobustCommand|" +
  "(?:New|Renew|Provide|Declare)(?:Expandable)?DocumentCommand|(?:New|Renew|Declare)CommandCopy|" +
  "DeclareMathOperator|DeclarePairedDelimiter[A-Za-z]*|(?:new|renew|provide)robustcmd|robustify|" +
  "x?patchcmd|x?(?:ap|pre)tocmd|[gex]?(?:appto|preto)|alg(?:new|renew)command|newif|letcs|" +
  "new(?:length|savebox|count|dimen|skip|muskip|toks|box)|(?:set|addto)length|advance|multiply|" +
  "divide|cs_(?:new|set|gset)(?:_protected)?(?:_nopar)?(?::N[A-Za-z]*|_eq:NN)";
const NAMED_TARGET = new RegExp(
  String.raw`\\(${NAMED_FORMS})(?![A-Za-z@:_])\*?\s*\{?\s*(?:\\expandafter\s*)*\\([A-Za-z@]+)(?![\p{L}@_:])`,
  "gu",
);
// Forms that name what they define in a braced text: environments, hooks, built names, counters.
const TEXT_TARGET =
  /\\((?:new|renew|provide)environment|(?:New|Renew|Provide|Declare)DocumentEnvironment|(?:AtBegin|AtEnd|BeforeBegin|AfterEnd)Environment|AddToHook(?:Next)?|@namedef|cs[gex]?def|csundef|cslet|csletcs|cs[gex]?(?:appto|preto)|cspatchcmd|cs(?:new|renew|provide)robustcmd|cs_(?:new|set|gset)(?:_protected)?(?:_nopar)?:c[A-Za-z]*|(?:set|addto|step|refstep)counter)(?![A-Za-z@:_])\*?\s*\{([^{}]*)\}/gu;
const DEFINER = "[egx]?def|let|futurelet|(?:new|renew|provide)command|DeclareRobustCommand";
// A definer whose name TeX builds: `\expandafter\def\csname …\endcsname`.
const BUILT_TARGET = new RegExp(
  String.raw`\\(${DEFINER})(?![A-Za-z@])\*?\s*\{?\s*(?:\\expandafter\s*)*\\csname((?:(?!\\endcsname)[^{}]){0,200})\\endcsname`,
  "gu",
);
// A definer whose name is an argument: `\def#1`, `\let#1\relax`.
const ARGUMENT_TARGET = new RegExp(String.raw`\\(${DEFINER})(?![A-Za-z@])\*?\s*\{?\s*#\d`, "gu");
// The algorithm packages' forms that name block and text words.
const ALGORITHM_WORDS =
  /\\(alg(?:c?block|c?loop|setc?block|c?blockdefx|c?loopdefx|c?blockx|c?loopx|def|text|notext|renewtext))(?![A-Za-z@])\*?((?:\s*(?:\[[^\]]*\]|\{[A-Za-z]*\}))*)/gu;
// Forms that can only create a name; with a built name they redefine nothing.
const CREATING =
  /^(?:newcommand|(?:New|NewExpandable)DocumentCommand|newrobustcmd|newenvironment|NewDocumentEnvironment|algnewcommand|NewCommandCopy|DeclareMathOperator|DeclarePairedDelimiter[A-Za-z]*|new(?:length|savebox|count|dimen|skip|muskip|toks|box))$/u;
// Counter and length changes are statements Visual reads in place; nested, they hide a value.
const NESTED_ONLY =
  /^(?:(?:set|addto)length|advance|multiply|divide|(?:set|addto|step|refstep)counter)$/u;
const COPY_FORM = /^(?:let|(?:New|Renew|Declare)CommandCopy|cslet|csletcs|letcs|cs_[a-z]+_eq:NN)$/u;
const STORES_NOTHING =
  /^(?:futurelet|newif|new(?:length|savebox|count|dimen|skip|muskip|toks|box)|robustify|csundef|DeclarePairedDelimiter[A-Za-z]*|(?:set|addto)length|advance|multiply|divide|(?:set|addto|step|refstep)counter|alg[a-z]+)$/u;
// A definer's own target is never a call reading arguments.
const DEFINER_WORD = new RegExp(
  `^(?:${NAMED_FORMS}|(?:new|renew|provide)environment|(?:New|Renew|Provide|Declare)DocumentEnvironment)$`,
  "u",
);
// Names the kernel and the standard classes call themselves, which a built name may match.
const IMPLICIT_NAMES = [
  ..."part chapter section subsection subsubsection paragraph subparagraph figure table equation footnote mpfootnote page enumi enumii enumiii enumiv"
    .split(" ")
    .flatMap((counter) => [`the${counter}`, `p@${counter}`]),
  ..."abstractname appendixname bibname chaptername contentsname figurename indexname listfigurename listtablename partname refname tablename proofname today".split(
    " ",
  ),
  ..."labelitemi labelitemii labelitemiii labelitemiv labelenumi labelenumii labelenumiii labelenumiv".split(
    " ",
  ),
];
// Commands a replacement may run before a saved built-in without changing what it draws.
const PAGE_ONLY =
  /^(?:\s*\\(?:clearpage|cleardoublepage|newpage|FloatBarrier|phantomsection|relax)(?![A-Za-z@]))*\s*/u;

type Target = { readonly name: string } | { readonly pattern: RegExp } | null;
type Where = "standing" | "local" | "stored";

interface Site {
  readonly segment: 0 | 1;
  readonly at: number;
  /** Where the site's head, stored text and copied name end. */
  readonly end: number;
  readonly form: string;
  readonly target: Target;
  readonly where: Where;
  readonly global: boolean;
  readonly environment: boolean;
  /** The text the definition stores and runs when the name is called. */
  readonly stored: readonly [number, number] | null;
  readonly copies?: string;
}

interface Reading {
  readonly segments: readonly [string, string];
  readonly arities: ReadonlyMap<string, number | null>;
  readonly sites: readonly Site[];
}

/** A literal name, a pattern for a name with a literal part, or null for a fully open one. */
function classify(text: string): Target {
  const trimmed = text.trim();
  // An environment's name may end in a star: `verbatim*`.
  if (/^[A-Za-z@]+\*?$/u.test(trimmed)) return { name: trimmed };
  const parts = trimmed.split(/#\d|\\[A-Za-z@]+\s*|[^A-Za-z@]/u);
  if (!parts.some((part) => part.length)) return null;
  return { pattern: new RegExp(`^${parts.join("[A-Za-z@]*")}$`, "u") };
}

/**
 * Reads masked source in order and tells where increasing offsets stand: at the top level, in
 * place inside a group or an environment, or in text stored for later: a replacement, an
 * argument, a hook or a conditional branch.
 */
function contexts(masked: string, arities: ReadonlyMap<string, number | null>) {
  let at = 0;
  const stack: ("plain" | "owned" | "group" | "if")[] = [];
  let previous = "";
  let prior = "";
  const close = (kinds: readonly ("plain" | "owned" | "group" | "if")[]) => {
    const index = Math.max(...kinds.map((kind) => stack.lastIndexOf(kind)));
    if (index >= 0) stack.splice(index);
  };
  return (offset: number): Where => {
    for (; at < offset && at < masked.length; at++) {
      const character = masked[at]!;
      if (character === "{") stack.push(braceOwned(masked, at, arities) ? "owned" : "plain");
      else if (character === "}") close(["plain", "owned"]);
      else if (character === "\\") {
        const word = /^[A-Za-z@]+/u.exec(masked.slice(at + 1))?.[0];
        if (!word) {
          at++;
          continue;
        }
        // What `\let` copies opens and closes nothing.
        if (prior === "let" || previous === "let") {
          // Neither a group nor a conditional.
        } else if (["begingroup", "bgroup", "begin"].includes(word)) stack.push("group");
        else if (["endgroup", "egroup", "end"].includes(word)) close(["group"]);
        else if (word === "fi") close(["if"]);
        else if (
          /^if/u.test(word) &&
          word !== "ifthenelse" &&
          !/^(?:newif|[egx]?def|let|(?:re|provide|new)command)$/u.test(previous)
        )
          stack.push("if");
        prior = previous;
        previous = word;
        at += word.length;
      }
    }
    // A group opened inside the innermost stored text keeps a definition inside the call.
    const stored = stack.lastIndexOf("owned");
    if (stack.slice(stored + 1).some((entry) => entry === "plain" || entry === "group"))
      return "local";
    return stack.length ? "stored" : "standing";
  };
}

/** Whether the brace at `at` holds a command's argument or replacement, which may be stored. */
function braceOwned(
  masked: string,
  at: number,
  arities: ReadonlyMap<string, number | null>,
): boolean {
  let index = at;
  while (index > 0 && /\s/u.test(masked[index - 1]!)) index--;
  const last = masked[index - 1];
  if (last === undefined) return false;
  if ((last === "}" || last === "]") && masked[index - 2] !== "\\") return true;
  if (/[A-Za-z@*]/u.test(last)) {
    let start = index;
    while (start > 0 && /[A-Za-z@]/u.test(masked[start - 1]!)) start--;
    if (masked[start - 1] === "\\" || last === "*") return true;
  }
  return mayBeArgument(masked, at, arities);
}

function openingBefore(masked: string, close: number): number {
  const [open, shut] = masked[close] === "}" ? ["{", "}"] : ["[", "]"];
  let depth = 0;
  for (let index = close; index >= 0; index--) {
    if (masked[index - 1] === "\\") continue;
    if (masked[index] === shut) depth++;
    else if (masked[index] === open && --depth === 0) return index;
  }
  return -1;
}

/** Whether a document command before `at` may still be reading its arguments there. */
function mayBeArgument(
  masked: string,
  at: number,
  arities: ReadonlyMap<string, number | null>,
): boolean {
  let index = at;
  let pending = -1;
  for (let step = 0; step < 12; step++) {
    while (index > 0 && /\s/u.test(masked[index - 1]!)) index--;
    if (index === 0) break;
    const last = masked[index - 1]!;
    let word: string | null = null;
    if ((last === "}" || last === "]") && masked[index - 2] !== "\\") {
      const open = openingBefore(masked, index - 1);
      if (open < 0) return true;
      index = open;
    } else if (/[A-Za-z@]/u.test(last)) {
      let start = index;
      while (start > 0 && /[A-Za-z@]/u.test(masked[start - 1]!)) start--;
      if (masked[start - 1] === "\\") {
        word = masked.slice(start, index);
        index = start - 1;
      } else index--;
    } else index--;
    if (word !== null) {
      if (DEFINER_WORD.test(word)) return false;
      if (pending < 0 && arities.has(word)) {
        const count = arities.get(word);
        if (count === null || count! > step) pending = step;
      }
    }
    if (pending >= 0 && step - pending >= 2) return true;
  }
  return pending >= 0;
}

/** The span of the text a form stores, from just after its head, or null when it stores none. */
function storedSpan(masked: string, after: number, form: string): [number, number] | null {
  let at = after + (/^\s*\}/u.exec(masked.slice(after))?.[0].length ?? 0);
  const groups = (open: string, close: string, count: number) => {
    for (let index = 0; index < count; index++) {
      const group = latexSourceArgument(masked, at, open, close);
      if (!group) return;
      at = group.end;
    }
  };
  const take = (count: number): [number, number] | null => {
    const first = latexSourceArgument(masked, at);
    if (!first) return null;
    groups("{", "}", count);
    return [first.open, at];
  };
  if (COPY_FORM.test(form) || STORES_NOTHING.test(form)) return null;
  if (/^(?:[egx]?def|cs[gex]?def|@namedef|cs_)/u.test(form)) {
    at += /^[^{}]*/u.exec(masked.slice(at))![0].length;
    return take(1);
  }
  if (/^AddToHook/u.test(form)) groups("[", "]", 1);
  if (/DocumentCommand$/u.test(form)) groups("{", "}", 1);
  if (/DocumentEnvironment$/u.test(form)) {
    groups("{", "}", 1);
    return take(2);
  }
  if (/patchcmd$/u.test(form)) return take(4);
  if (/tocmd$/u.test(form)) return take(3);
  groups("[", "]", 2);
  return take(/^(?:new|renew|provide)environment$/u.test(form) ? 2 : 1);
}

const readings = new Map<string, Reading>();

/** Every definition-like site in the preamble and the body, with where it stands. */
function readDocument(preamble: string, body: string): Reading {
  const key = `${preamble}\u0000${body}`;
  const cached = readings.get(key);
  if (cached) return cached;
  const segments = [
    maskLatexSource(preamble, { literals: true }),
    maskLatexSource(body, { literals: true }),
  ] as const;
  const arities = new Map<string, number | null>();
  for (const masked of segments)
    for (const match of masked.matchAll(NAMED_TARGET)) {
      const form = match[1]!;
      const name = match[2]!;
      const after = masked.slice(match.index + match[0].length, match.index + match[0].length + 40);
      let count: number | null = null;
      // A copy reads what its original reads; a copy of a built-in reads as a built-in.
      const original = COPY_FORM.test(form)
        ? /^\s*=?\s*\\([A-Za-z@]+)/u.exec(after)?.[1]
        : undefined;
      if (original !== undefined && !arities.has(original)) continue;
      if (original !== undefined) count = arities.get(original)!;
      else if (
        /^(?:(?:new|renew|provide)command|DeclareRobustCommand|alg(?:new|renew)command)$/u.test(
          form,
        )
      )
        count = Number(/^\s*\}?\s*\[\s*(\d)/u.exec(after)?.[1] ?? 0);
      else if (/^[egx]?def$/u.test(form))
        count = (/^[^{]*/u.exec(after)![0].match(/#/gu) ?? []).length;
      else if (
        /^(?:DeclareMathOperator|newif|new(?:length|savebox|count|dimen|skip|toks|box))$/u.test(
          form,
        )
      )
        count = 0;
      arities.set(name, arities.has(name) && arities.get(name) !== count ? null : count);
    }
  const sites: Site[] = [];
  segments.forEach((masked, index) => {
    const segment = index as 0 | 1;
    const where = contexts(masked, arities);
    const found: Omit<Site, "segment" | "where" | "global">[] = [];
    const add = (
      at: number,
      head: number,
      form: string,
      target: Target,
      environment = false,
      copied?: RegExpExecArray | null,
    ) => {
      const stored = storedSpan(masked, head, form);
      const copies = copied?.[1];
      found.push({
        at,
        end: Math.max(head, stored?.[1] ?? 0, copied ? head + copied[0].length : 0),
        form,
        target,
        environment,
        stored,
        ...(copies === undefined ? {} : { copies }),
      });
    };
    for (const match of masked.matchAll(NAMED_TARGET)) {
      const head = match.index + match[0].length;
      const copied = COPY_FORM.test(match[1]!)
        ? /^\s*\}?\s*=?\s*\{?\s*\\([A-Za-z@]+)\}?/u.exec(masked.slice(head))
        : null;
      add(match.index, head, match[1]!, { name: match[2]! }, false, copied);
    }
    for (const match of masked.matchAll(TEXT_TARGET)) {
      const form = match[1]!;
      let text = match[2]!;
      let environment = /nvironment$/u.test(form);
      if (/^AddToHook/u.test(form)) {
        const hook = /^\s*(cmd|env)\/([^/]*)\//u.exec(text);
        if (!hook) continue;
        environment = hook[1] === "env";
        text = hook[2]!;
      }
      const head = match.index + match[0].length;
      const copied =
        form === "cslet"
          ? /^\s*\\([A-Za-z@]+)/u.exec(masked.slice(head))
          : form === "csletcs"
            ? /^\s*\{\s*([A-Za-z@]+)\s*\}/u.exec(masked.slice(head))
            : null;
      const target = classify(/counter$/u.test(form) ? `the${text.trim()}` : text);
      add(match.index, head, form, target, environment, copied);
    }
    for (const match of masked.matchAll(BUILT_TARGET))
      add(match.index, match.index + match[0].length, match[1]!, classify(match[2]!));
    for (const match of masked.matchAll(ARGUMENT_TARGET))
      add(match.index, match.index + match[0].length, match[1]!, null);
    for (const match of masked.matchAll(ALGORITHM_WORDS))
      for (const word of match[2]!.matchAll(/\{([A-Za-z]+)\}/gu))
        add(match.index, match.index + match[0].length, match[1]!, { name: word[1]! });
    found.sort((left, right) => left.at - right.at);
    for (const site of found) {
      const context = where(site.at);
      const global =
        /^(?:[gx]def|cs[gx]def|cs_gset)/u.test(site.form) ||
        /\\global\s*(?:\\(?:long|protected|outer)\s*)*$/u.test(
          masked.slice(Math.max(0, site.at - 40), site.at),
        );
      sites.push({
        ...site,
        segment,
        global,
        where:
          context === "standing" && mayBeArgument(masked, site.at, arities) ? "stored" : context,
      });
    }
  });
  const reading = { segments, arities, sites };
  if (readings.size >= 8) readings.delete(readings.keys().next().value!);
  readings.set(key, reading);
  return reading;
}

/** Whether a site defines something past its place: not a local definition in a group. */
const lasting = (site: Site) =>
  site.where !== "local" || site.global || /AddToHook|Environment$/u.test(site.form);

/** The names a site defines: an environment's begin and end, a conditional's switches. */
function definedNames(site: Site): string[] {
  if (!site.target || !("name" in site.target)) return [];
  const { name } = site.target;
  if (site.form === "newif") return [name, `${name.slice(2)}true`, `${name.slice(2)}false`];
  return site.environment ? [name, `end${name}`] : [name];
}

/** What a name means at a place: its built-in meaning, a definition Visual reads, or unknown. */
export type LatexNameMeaning =
  | { readonly kind: "builtin" }
  | {
      readonly kind: "defined";
      readonly definition: LatexBodyDefinition | null;
      /** Made by a form that fails on a name already defined: it has no built-in meaning. */
      readonly created: boolean;
    }
  | { readonly kind: "unknown" };

type Value =
  | { readonly builtin: string }
  | { readonly definition: LatexBodyDefinition | null; readonly created: boolean }
  | null;

export interface LatexDocumentNames {
  /** The body text whose offsets `meaning` reads. */
  readonly body: string;
  /** Every name the text may define, mapped to whether each definition stands as a statement. */
  readonly names: ReadonlyMap<string, boolean>;
  /** How many definitions of `name` last past their place. */
  count(name: string): number;
  /**
   * The meaning of `name` at a body offset, after a block starting at `block`; at `null`, the
   * one meaning it has at every call, or unknown.
   */
  meaning(name: string, at: number | null, block?: number, text?: string): LatexNameMeaning;
}

const namesCache = new Map<string, LatexDocumentNames>();

/** The spans of the definition sites in `text`: what they mention is not called there. */
export function latexDefinitionSpans(text: string): (readonly [number, number])[] {
  return readDocument("", text).sites.map((site) => [site.at, site.end] as const);
}

/**
 * Every name the document's text may define or change (Rule T), in its preamble or body at any
 * depth, and the meaning in force at each place: the last definition before it when every
 * definition of the name stands as a statement, otherwise unknown everywhere.
 */
export function latexDocumentNames(preamble: string, body: string): LatexDocumentNames {
  const key = `${preamble}\u0000${body}`;
  const cached = namesCache.get(key);
  if (cached) return cached;
  const { segments, sites } = readDocument(preamble, body);
  const names = new Map<string, boolean>();
  const patterns: RegExp[] = [];
  const standing = new Map<string, Site[]>();
  const local = new Map<string, Site[]>();
  for (const site of sites) {
    if (site.target === null) continue;
    if (!lasting(site)) {
      for (const name of definedNames(site)) local.set(name, [...(local.get(name) ?? []), site]);
      continue;
    }
    const statement = site.where === "standing";
    if (statement && NESTED_ONLY.test(site.form)) continue;
    if ("pattern" in site.target) {
      patterns.push(site.target.pattern);
      if (site.environment)
        patterns.push(new RegExp(`^end${site.target.pattern.source.slice(1)}`, "u"));
      continue;
    }
    for (const name of definedNames(site)) {
      names.set(name, (names.get(name) ?? true) && statement);
      standing.set(name, [...(standing.get(name) ?? []), site]);
    }
  }
  if (patterns.length) {
    const mentioned = new Set(IMPLICIT_NAMES);
    for (const text of segments) {
      for (const use of text.matchAll(/\\([A-Za-z@]+)/gu)) mentioned.add(use[1]!);
      for (const use of text.matchAll(/\\begin\s*\{([A-Za-z@*]+)\}/gu)) {
        mentioned.add(use[1]!);
        mentioned.add(`end${use[1]!}`);
      }
    }
    for (const name of mentioned)
      if (patterns.some((pattern) => pattern.test(name))) names.set(name, false);
  }
  const before = (site: Site, segment: number, at: number) =>
    site.segment < segment || (site.segment === segment && site.at < at);
  const value = (name: string, segment: number, at: number): Value => {
    if (!names.has(name)) return { builtin: name };
    if (!names.get(name)) return null;
    const last = standing
      .get(name)
      ?.filter((site) => before(site, segment, at))
      .at(-1);
    if (!last) return { builtin: name };
    const masked = segments[last.segment];
    if (last.copies !== undefined) return value(last.copies, last.segment, last.at);
    const created = CREATING.test(last.form);
    if (last.environment)
      return /^(?:(?:new|renew)environment|(?:New|Renew)DocumentEnvironment)$/u.test(last.form)
        ? { definition: null, created }
        : null;
    // Another form that creates the name gives it a meaning of its own, read by its reader.
    if (!/^(?:newcommand|renewcommand|def)$/u.test(last.form))
      return created ? { definition: null, created } : null;
    const definition = latexBodyDefinitionRun(masked, last.at)?.definitions[0];
    // A created name read or not has no built-in meaning; its own reader draws it or keeps it.
    if (definition?.name !== name) return created ? { definition: null, created } : null;
    // `\renewcommand{\section}{\clearpage\oldsection}` with `\oldsection` the saved built-in.
    const call = definition.args
      ? null
      : /^\\([A-Za-z@]+)\s*$/u.exec(definition.body.replace(PAGE_ONLY, ""));
    const saved = call ? value(call[1]!, last.segment, last.at) : null;
    if (saved && "builtin" in saved && saved.builtin === name) return saved;
    return { definition, created };
  };
  const meaning = (found: Value): LatexNameMeaning =>
    found === null
      ? { kind: "unknown" }
      : "builtin" in found
        ? { kind: "builtin" }
        : { kind: "defined", definition: found.definition, created: found.created };
  const result: LatexDocumentNames = {
    body,
    names,
    count: (name) => standing.get(name)?.length ?? 0,
    meaning(name, at, block = 0, text) {
      // A definition local to a group ends with it: inside its block the name is unknown. Read
      // at no known place, `text` meets a local one only if it holds it.
      const holds = (site: Site) =>
        text === undefined || text.includes(body.slice(site.at, site.end));
      if (
        at === null
          ? !!standing.get(name)?.some((site) => site.segment === 1) ||
            !!local.get(name)?.some((site) => site.segment === 1 && holds(site))
          : !!local
              .get(name)
              ?.some((site) => site.segment === 1 && site.at >= block && site.at < at)
      )
        return { kind: "unknown" };
      const found = value(name, 1, at ?? 0);
      return found && "builtin" in found && found.builtin !== name
        ? { kind: "unknown" }
        : meaning(found);
    },
  };
  if (namesCache.size >= 8) namesCache.delete(namesCache.keys().next().value!);
  namesCache.set(key, result);
  return result;
}

// Changes to how TeX reads characters and paragraphs, which Visual never follows.
const SYNTAX_CHANGE =
  /\\(?:catcode|obeylines|obeyspaces|obeycr|obeytabs|endlinechar|everypar|active)(?![A-Za-z@])|\\(?:[egx]?def|let)\s*~/gu;
// An input still in the text is one the project did not resolve.
const UNREAD_INPUT =
  /\\(?:(?:sub)?(?:input|include|import)(?:from)?|subfile(?:include)?|InputIfFileExists|@@?input|@iinput)(?![A-Za-z@])/gu;
// Calls of a name built from text.
const LOOKUP =
  /\\(?:csname(?![A-Za-z@])((?:(?!\\endcsname)[^{}]){0,200})\\endcsname|(?:UseName|use:c|@nameuse|csuse)(?![A-Za-z@:_])\s*\{([^{}]*)\})/gu;

/** Where effects the text cannot name stop drawing (Rule U). */
export interface LatexUnreadEffects {
  /** Whether the preamble sets one up: the body is source. */
  readonly preamble: boolean;
  /** Body offsets where drawing stops. */
  readonly stops: readonly number[];
  /** Names that carry one and stop drawing at their first body mention. */
  readonly firstUse: ReadonlySet<string>;
}

/** Where each offset of a segment stands, read in one pass. */
function placesOf(reading: Reading, segment: 0 | 1, offsets: readonly number[]) {
  const where = contexts(reading.segments[segment], reading.arities);
  return new Map([...new Set(offsets)].sort((a, b) => a - b).map((at) => [at, where(at)]));
}

/**
 * An effect the text cannot name: a character or paragraph syntax change, a definition whose
 * built name has no literal part, an unresolved input. Standing, it stops drawing where it
 * stands; inside a definition, the defined name carries it, and so does every name whose text
 * mentions a carrier.
 */
export function latexUnreadEffects(preamble: string, body: string): LatexUnreadEffects {
  const reading = readDocument(preamble, body);
  const { segments, sites } = reading;
  const holders = sites.filter((site) => site.stored && definedNames(site).length);
  // The innermost definition whose stored text holds the offset.
  const holderOf = (segment: number, at: number) => {
    let found: Site | undefined;
    for (const site of holders)
      if (site.segment === segment && site.stored![0] <= at && at < site.stored![1])
        if (!found || site.stored![0] >= found.stored![0]) found = site;
    return found;
  };
  // Where a site's own head ends: a mention there names what it defines or copies.
  const inHead = (segment: number, at: number) =>
    sites.some(
      (site) => site.segment === segment && site.at <= at && at < (site.stored?.[0] ?? site.end),
    );
  const stops: { segment: number; at: number }[] = [];
  const carriers = new Set<string>();
  const queue: string[] = [];
  const carry = (site: Site) => {
    for (const name of definedNames(site))
      if (!carriers.has(name)) {
        carriers.add(name);
        queue.push(name);
      }
  };
  segments.forEach((masked, index) => {
    const segment = index as 0 | 1;
    const effects = [
      ...Array.from(masked.matchAll(SYNTAX_CHANGE), (match) => ({ at: match.index, local: true })),
      ...Array.from(masked.matchAll(UNREAD_INPUT), (match) => ({ at: match.index, local: false })),
      ...sites
        .filter((site) => site.segment === segment && site.target === null)
        .filter((site) => !CREATING.test(site.form))
        .map((site) => ({ at: site.at, local: false })),
    ];
    const places = placesOf(
      reading,
      segment,
      effects.map((effect) => effect.at),
    );
    for (const effect of effects) {
      const holder = holderOf(segment, effect.at);
      if (holder) carry(holder);
      // A syntax change in place inside a group ends with it.
      else if (!(effect.local && places.get(effect.at) === "local"))
        stops.push({ segment, at: effect.at });
    }
  });
  const anytime = new Set<string>();
  const lookups = segments.flatMap((masked, segment) =>
    Array.from(masked.matchAll(LOOKUP))
      .filter((match) => !inHead(segment, match.index))
      .map((match) => classify(match[1] ?? match[2] ?? "")),
  );
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    const defining = sites.filter((site) => definedNames(site).includes(name!));
    // The kernel or a package may call a name that may already exist.
    if (defining.some((site) => !CREATING.test(site.form))) anytime.add(name);
    for (const site of sites) if (site.copies === name) carry(site);
    const environment = name.startsWith("end") ? name.slice(3) : name;
    const mention = new RegExp(
      String.raw`\\${name}(?![A-Za-z@])|\\(?:begin|end)\s*\{${environment}\}`,
      "gu",
    );
    segments.forEach((masked, index) => {
      const segment = index as 0 | 1;
      const offsets = Array.from(masked.matchAll(mention), (match) => match.index).filter(
        (at) => !inHead(segment, at),
      );
      const places = placesOf(reading, segment, offsets);
      for (const at of offsets) {
        const holder = holderOf(segment, at);
        if (holder) carry(holder);
        // A call standing in the body runs there; anywhere else it may run at any time.
        else if (segment === 0 || places.get(at) === "stored") anytime.add(name!);
      }
    });
    if (
      lookups.some(
        (target) =>
          target === null || ("name" in target ? target.name === name : target.pattern.test(name!)),
      )
    )
      anytime.add(name);
  }
  const firstUse = new Set<string>();
  for (const name of carriers)
    if (!anytime.has(name)) firstUse.add(name);
    else {
      const first = sites.find((site) => definedNames(site).includes(name));
      if (first) stops.push(first);
    }
  return {
    preamble: stops.some((stop) => stop.segment === 0),
    stops: stops
      .filter((stop) => stop.segment === 1)
      .map((stop) => stop.at)
      .sort((a, b) => a - b),
    firstUse,
  };
}

/**
 * `text` with every definition of a name it can name blanked, prefixes included: what remains
 * runs at the call, and the names defined are the document's own (Rule T).
 */
export function latexWithoutNamedDefinitions(text: string): string {
  let result = text;
  for (const site of readDocument("", text).sites) {
    // A counter or length change still runs: headings and numbers read it without a call.
    if (site.target === null || NESTED_ONLY.test(site.form)) continue;
    const prefix = /(?:\\(?:global|long|protected|outer)\s*)*$/u.exec(result.slice(0, site.at))!;
    const from = site.at - prefix[0].length;
    result = result.slice(0, from) + " ".repeat(site.end - from) + result.slice(site.end);
  }
  return result;
}
