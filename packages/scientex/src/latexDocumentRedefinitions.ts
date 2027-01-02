import { latexAliasedDefinitions, latexDefinerAliases } from "@scientfactory/scient-document/latex";
import { latexBodyDefinitionRun, type LatexBodyDefinition } from "./latexDocumentMacros";
import { latexSourceArgument, maskLatexSource } from "./latexSourceSyntax";

// Forms that define or change the control word after them, braced or not.
const NAMED_FORMS =
  "[egx]?def|let|futurelet|(?:new|renew|provide)command|DeclareRobustCommand|" +
  "(?:New|Renew|Provide|Declare)(?:Expandable)?DocumentCommand|(?:New|Renew|Declare)CommandCopy|" +
  "DeclareMathOperator|DeclarePairedDelimiter[A-Za-z]*|(?:new|renew|provide)robustcmd|robustify|" +
  "x?patchcmd|x?(?:app|pre)tocmd|[gex]?(?:appto|preto)|alg(?:new|renew)command|newif|letcs|" +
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
// Forms whose effect is global: counters, register allocation, hooks, patches and expl3 `new`.
const GLOBAL_FORM =
  /^(?:[gx]def|cs[gx]def|cs_gset|cs_new|(?:set|addto|step|refstep)counter|new(?:length|savebox|count|dimen|skip|muskip|toks|box)|x?patchcmd|cspatchcmd|x?(?:app|pre)tocmd|[gex]?(?:appto|preto)|cs[gex]?(?:appto|preto)|robustify|AddToHook(?:Next)?|(?:AtBegin|AtEnd|BeforeBegin|AfterEnd)Environment)/u;
const OWN_ENVIRONMENT =
  /\\(?:(?:new|renew|provide)environment|(?:New|Renew|Provide|Declare)DocumentEnvironment)\*?\s*\{([^{}]*)\}/gu;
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
/** Where TeX runs a place: at the top level, in a group that ends, or not certainly there. */
export type LatexRunPlace = "standing" | "local" | "stored";
type Where = LatexRunPlace;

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
  /** For a definition contained in a group, where the group closes. */
  readonly close?: number;
}

interface Reading {
  readonly segments: readonly [string, string];
  readonly arities: ReadonlyMap<string, number | null>;
  readonly environments: ReadonlySet<string>;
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
function contexts(
  masked: string,
  arities: ReadonlyMap<string, number | null>,
  environments: ReadonlySet<string>,
) {
  type Entry = "plain" | "owned" | "group" | "unproved" | "if";
  let at = 0;
  const stack: Entry[] = [];
  let previous = "";
  let prior = "";
  const close = (kinds: readonly Entry[]) => {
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
        } else if (word === "begin") {
          // An environment the document defines runs begin code Visual has not proved.
          const name = /^\s*\{([^{}]*)\}/u.exec(masked.slice(at + 6))?.[1]?.trim() ?? "";
          stack.push(environments.has(name) ? "unproved" : "group");
        } else if (["begingroup", "bgroup"].includes(word)) stack.push("group");
        else if (word === "end") close(["group", "unproved"]);
        else if (["endgroup", "egroup"].includes(word)) close(["group"]);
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
    // Inside stored text, a branch or an unproved environment, a group is not where TeX runs it.
    if (stack.some((entry) => entry === "owned" || entry === "if" || entry === "unproved"))
      return "stored";
    return stack.length ? "local" : "standing";
  };
}

const GROUP_TOKEN =
  /\\(begingroup|bgroup|begin|endgroup|egroup|end)(?![A-Za-z@])|\\[\s\S]|([{}])/gu;
const OPENS: Readonly<Record<string, string>> = {
  "{": "}",
  bgroup: "}",
  begingroup: "endgroup",
  begin: "end",
};
// Text in a group that can carry a meaning past its close.
const ESCAPE =
  /\\(?:aftergroup|global|globaldefs|[gx]def)(?![A-Za-z@])|\\expandafter\s*(?:\\(?:endgroup|egroup|end)(?![A-Za-z@])|\})/u;

/** Every group in masked source as [open, close]; close is -1 where the delimiters do not pair. */
function groupSpans(masked: string): (readonly [number, number])[] {
  const spans: [number, number][] = [];
  const stack: { kind: string; at: number }[] = [];
  for (const token of masked.matchAll(GROUP_TOKEN)) {
    const word = token[1] ?? token[2];
    if (word === undefined) continue;
    if (word in OPENS) stack.push({ kind: word, at: token.index });
    else {
      const open = stack.pop();
      if (!open) continue;
      const kind = word === "egroup" ? "}" : word;
      spans.push([open.at, OPENS[open.kind] === kind ? token.index + token[0].length : -1]);
    }
  }
  for (const open of stack) spans.push([open.at, -1]);
  return spans;
}

/** Where the innermost group around `at` closes, when it contains a local definition. */
function containedUntil(masked: string, spans: readonly (readonly [number, number])[], at: number) {
  let inner: readonly [number, number] | undefined;
  for (const span of spans)
    if (span[0] < at && (span[1] < 0 || at < span[1]) && (!inner || span[0] > inner[0]))
      inner = span;
  if (!inner || inner[1] < 0 || ESCAPE.test(masked.slice(inner[0], inner[1]))) return null;
  return inner[1];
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
  const key = `${preamble.length}:${preamble}${body}`;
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
  const environments = new Set(
    segments.flatMap((masked) =>
      Array.from(masked.matchAll(OWN_ENVIRONMENT), (match) => match[1]!.trim()),
    ),
  );
  const aliases = latexDefinerAliases(segments);
  const sites: Site[] = [];
  segments.forEach((masked, index) => {
    const segment = index as 0 | 1;
    const where = contexts(masked, arities, environments);
    let spans: ReturnType<typeof groupSpans> | undefined;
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
    for (const site of latexAliasedDefinitions(masked, aliases))
      add(site.index, site.end, "alias", { name: site.name });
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
      let context = where(site.at);
      const global =
        GLOBAL_FORM.test(site.form) ||
        /\\global\s*(?:\\(?:long|protected|outer)\s*)*$/u.test(
          masked.slice(Math.max(0, site.at - 40), site.at),
        );
      if (context === "standing" && mayBeArgument(masked, site.at, arities)) context = "stored";
      // A local definition stays in a group whose delimiters pair and that nothing escapes.
      const close =
        context === "local" && !global
          ? containedUntil(masked, (spans ??= groupSpans(masked)), site.at)
          : null;
      if (context === "local" && !global && close === null) context = "stored";
      sites.push({
        ...site,
        segment,
        global,
        where: context,
        ...(close === null ? {} : { close }),
      });
    }
  });
  const reading = { segments, arities, environments, sites };
  if (readings.size >= 8) readings.delete(readings.keys().next().value!);
  readings.set(key, reading);
  return reading;
}

/** Whether a site defines something past its place: not a definition contained in a group. */
const lasting = (site: Site) => site.where !== "local" || site.global;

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
  /** Only the heading reader may rely on this argument-forwarding proof. */
  forwardsHeading(name: string, short?: boolean): boolean;
  /** A caption formatter that still opens the standard figure float. */
  forwardsFigure(): boolean;
  /** A wrapper around a saved list opener that changes only spacing. */
  forwardsList(name: string): boolean;
  /** The body text whose offsets `meaning` reads. */
  readonly body: string;
  /** Every name the text may define, mapped to whether each definition stands as a statement. */
  readonly names: ReadonlyMap<string, boolean>;
  /** How many definitions of `name` last past their place. */
  count(name: string): number;
  /**
   * Whether calling `name` may change a counter, a length, a definition or how TeX reads: its
   * stored text, or that of a document name it calls, holds such a change.
   */
  changesState(name: string): boolean;
  /**
   * The meaning of `name` at a body offset; at `null`, the one meaning it has wherever `text`
   * stands in the body, or unknown.
   */
  meaning(name: string, at: number | null, text?: string): LatexNameMeaning;
  /** Exact-place evidence only. Never changes the writer's unknown-local rule. */
  scopedMeaning(name: string, at: number): LatexNameMeaning;
  readonly hasLocalSites: boolean;
  /** Discovery only. Sites are local to this reading and do not grant write access. */
  readonly sites: readonly Site[];
  siteAt(name: string, at: number): Site | undefined;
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
  const key = `${preamble.length}:${preamble}${body}`;
  const cached = namesCache.get(key);
  if (cached) return cached;
  const { segments, sites } = readDocument(preamble, body);
  const names = new Map<string, boolean>();
  const patterns: RegExp[] = [];
  const standing = new Map<string, Site[]>();
  const local = new Map<string, Site[]>();
  const append = (map: Map<string, Site[]>, name: string, site: Site) => {
    const list = map.get(name);
    if (list) list.push(site);
    else map.set(name, [site]);
  };
  for (const site of sites) {
    if (site.target === null) continue;
    if (!lasting(site)) {
      for (const name of definedNames(site)) append(local, name, site);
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
      append(standing, name, site);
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
  // Sites are emitted in segment and source order. A saved alias must
  // resolve its original at the alias site, never at the later use.
  const decoded = new Map<Site, { name: string; result: Value }>();
  function value(name: string, segment: number, at: number): Value {
    if (!names.has(name)) return { builtin: name };
    if (!names.get(name)) return null;
    const site = preceding(name, segment, at);
    return site ? resolve(site, name) : { builtin: name };
  }
  function preceding(name: string, segment: number, at: number) {
    const list = standing.get(name);
    if (!list) return undefined;
    let lo = 0,
      hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (before(list[mid]!, segment, at)) lo = mid + 1;
      else hi = mid;
    }
    return list[lo - 1];
  }
  function resolve(site: Site, name: string): Value {
    const cached = decoded.get(site);
    if (cached?.name === name) return cached.result;
    const result = decode(site, name);
    decoded.set(site, { name, result });
    return result;
  }
  function decode(last: Site, name: string): Value {
    const masked = segments[last.segment];
    if (last.copies !== undefined) return value(last.copies, last.segment, last.at);
    const created = CREATING.test(last.form);
    if (last.environment)
      return /^(?:(?:new|renew)environment|(?:New|Renew)DocumentEnvironment)$/u.test(last.form)
        ? { definition: null, created }
        : null;
    // `\DeclareRobustCommand` always defines, written as `\renewcommand` is.
    const declared = last.form === "DeclareRobustCommand";
    // Another form that creates the name gives it a meaning of its own, read by its reader.
    if (!declared && !/^(?:newcommand|renewcommand|def)$/u.test(last.form))
      return created ? { definition: null, created } : null;
    const head = masked.indexOf(`\\${last.form}`, last.at);
    const definition = declared
      ? head < 0
        ? undefined
        : latexBodyDefinitionRun(`\\renewcommand${masked.slice(head + last.form.length + 1)}`, 0, 1)
            ?.definitions[0]
      : latexBodyDefinitionRun(masked, last.at, 1)?.definitions[0];
    if (declared && definition?.name !== name) return { definition: null, created: false };
    // A created name read or not has no built-in meaning; its own reader draws it or keeps it.
    if (definition?.name !== name) return created ? { definition: null, created } : null;
    // `\renewcommand{\section}{\clearpage\oldsection}` with `\oldsection` the saved built-in.
    const call = definition.args
      ? null
      : /^\\([A-Za-z@]+)\s*$/u.exec(definition.body.replace(PAGE_ONLY, ""));
    const saved = call ? value(call[1]!, last.segment, last.at) : null;
    if (saved && "builtin" in saved && saved.builtin === name) return saved;
    return { definition, created };
  }
  const meaning = (found: Value): LatexNameMeaning =>
    found === null
      ? { kind: "unknown" }
      : "builtin" in found
        ? { kind: "builtin" }
        : { kind: "defined", definition: found.definition, created: found.created };
  const effects = new Map<string, boolean>();
  // Both branches can preserve the original heading command even if the
  // enabled branch adds a page break. Require an adjacent snapshot and a
  // zero-argument forwarding definition at *every* site. Do not promote
  // these names to builtins for other readers or assume which branch ran.
  const forwarding = new Map<string, boolean>();
  const stable = (name: string) =>
    !local.has(name) && !patterns.some((pattern) => pattern.test(name));
  const adjacentCopy = (alias: string, name: string, site: Site) => {
    const copies = standing.get(alias);
    const copy = copies?.[0];
    return (
      stable(alias) &&
      copies?.length === 1 &&
      copy?.segment === 0 &&
      copy.form === "let" &&
      copy.copies === name &&
      copy.where === site.where &&
      copy.end <= site.at &&
      !segments[0].slice(copy.end, site.at).trim()
    );
  };
  const layoutOnly = (name: string, site: Site) => {
    if (!stable(name)) return false;
    const definitions = standing.get(name);
    if (!definitions) return /^(?:clearpage|cleardoublepage|newpage)$/u.test(name);
    const page = definitions[0]!;
    if (
      definitions.length !== 1 ||
      page.segment !== 0 ||
      page.at >= site.at ||
      page.form !== "newcommand" ||
      !page.stored
    )
      return false;
    const text = segments[0].slice(page.at, page.end);
    const reset =
      /^\\newcommand\s*\{\\[A-Za-z@]+\}\s*\{\s*\\end\{([A-Za-z]+)\}\s*\\begin\{\1\}\s*\}$/u.exec(
        text,
      );
    if (!reset) return false;
    const env = standing.get(reset[1]!);
    return (
      stable(reset[1]!) &&
      env?.length === 1 &&
      env[0]!.segment === 0 &&
      env[0]!.at < page.at &&
      env[0]!.form === "newenvironment" &&
      /^\\newenvironment\s*\{[A-Za-z]+\}\s*\{/u.test(segments[0].slice(env[0]!.at))
    );
  };
  // Some classes dispatch both star forms to helpers that add vertical
  // space and forward one braced title to the same saved heading.
  const helperText = (name: string) => {
    const helpers = standing.get(name);
    const site = helpers?.[0];
    return stable(name) &&
      helpers?.length === 1 &&
      site?.segment === 0 &&
      site.where === "standing" &&
      site.form === "newcommand" &&
      !site.global
      ? segments[0].slice(site.at, site.end)
      : "";
  };
  const forwards = (name: string, short: boolean) => {
    if (!/^(?:section|subsection|subsubsection)$/u.test(name) || !stable(name)) return false;
    const definitions = standing.get(name);
    if (!definitions?.length) return false;
    return definitions.every((site) => {
      if (site.segment !== 0 || site.form !== "renewcommand" || site.global) return false;
      const text = segments[0].slice(site.at, site.end);
      const template = /^\\renewcommand\s*(?:\{\\[A-Za-z]+\}|\\[A-Za-z]+)\s*\{([\s\S]*)\}$/u
        .exec(text)?.[1]
        ?.trim();
      if (!template) return false;
      const start =
        /^\\@startsection\s*\{([a-z]+)\}\s*\{(\d)\}\s*\{\\z@\}\s*\{([^{}]+)\}\s*\{([^{}]+)\}\s*\{((?:\s*\\(?:raggedright|normalfont|[lL]arge|LARGE|bfseries|itshape|sffamily))+\s*)\}$/u.exec(
          template,
        );
      if (start) {
        const glue =
          /^-?(?:\d+(?:\.\d+)?|\.\d+)ex(?:\s*\\@plus\s*-?[\d.]+ex)?(?:\s*\\@minus\s*-?[\d.]+ex)?$/u;
        return (
          start[1] === name &&
          Number(start[2]) === ["section", "subsection", "subsubsection"].indexOf(name) + 1 &&
          glue.test(start[3]!) &&
          glue.test(start[4]!) &&
          [...template.matchAll(/\\([A-Za-z@]+)/gu)].every(
            (m) => stable(m[1]!) && !names.has(m[1]!),
          )
        );
      }
      const dispatch = /^\\@ifstar\s*\{\\([A-Za-z@]+)\}\s*\{\\([A-Za-z@]+)\}$/u.exec(template);
      if (dispatch) {
        if (
          short ||
          site.where !== "standing" ||
          names.has("@ifstar") ||
          !stable("@ifstar") ||
          names.has("vspace") ||
          !stable("vspace")
        )
          return false;
        return [dispatch[1]!, dispatch[2]!].every((helper, i) => {
          const branch =
            /^\\newcommand\s*\\[A-Za-z@]+\[1\]\{\\([A-Za-z@]+)\\([A-Za-z@]+)(\*?)\{#1\}\}$/u.exec(
              helperText(helper),
            );
          if (
            !branch ||
            branch[3] !== (i === 0 ? "*" : "") ||
            !/^\\newcommand\s*\\[A-Za-z@]+\{\\vspace\{(?:\d+(?:\.\d+)?|\.\d+)(?:em|ex|pt)\}\}$/u.test(
              helperText(branch[1]!),
            )
          )
            return false;
          return adjacentCopy(branch[2]!, name, site);
        });
      }
      const starred = /^\\@ifstar\s*\{\\([A-Za-z@]+)\*\}\s*\{(.*)\}$/u.exec(template);
      const call = /^\\([A-Za-z@]+)\s*\\([A-Za-z@]+)$/u.exec(starred?.[2] ?? template);
      if (!call || !layoutOnly(call[1]!, site)) return false;
      const alias = call[2]!;
      if (starred && (starred[1] !== alias || names.has("@ifstar") || !stable("@ifstar")))
        return false;
      return adjacentCopy(alias, name, site);
    });
  };
  const contained = (name: string, at: number) =>
    local.get(name)?.findLast((s) => s.segment === 1 && s.at <= at && at < s.close!);
  const result: LatexDocumentNames = {
    forwardsList(name) {
      const definitions = standing.get(name);
      const site = definitions?.[0];
      if (
        (name !== "itemize" && name !== "enumerate") ||
        !stable(name) ||
        definitions?.length !== 1 ||
        site?.segment !== 0 ||
        site.where !== "standing" ||
        site.form !== "renewcommand" ||
        site.global
      )
        return false;
      const template = segments[0].slice(site.at, site.end);
      const match =
        /^\\renewcommand\s*\{\\[A-Za-z]+\}\s*\{\s*\\([A-Za-z@]+)((?:\s*\\setlength\s*\{\\(?:itemsep|parsep|parskip|topsep|partopsep)\}\s*\{-?(?:\d+(?:\.\d+)?|\.\d+)(?:pt|em|ex)\})+)\s*\}$/u.exec(
          template,
        );
      if (!match || !adjacentCopy(match[1]!, name, site)) return false;
      if (
        ["let", "renewcommand", "setlength", "end" + name].some((n) => !stable(n) || names.has(n))
      )
        return false;
      // setlength itself records an assignment to each named register.
      for (const [, length] of match[2]!.matchAll(/\{\\([A-Za-z]+)\}/gu))
        if (!stable(length!) || standing.get(length!)?.some((s) => s.form !== "setlength"))
          return false;
      return true;
    },
    forwardsFigure() {
      const sites = standing.get("figure");
      const site = sites?.[0];
      if (
        !stable("figure") ||
        sites?.length !== 1 ||
        site?.segment !== 0 ||
        site.where !== "standing" ||
        site.form !== "renewcommand" ||
        site.global ||
        !stable("@makecaption") ||
        ["@float", "endfigure", "let", "vspace", "par"].some(
          (name) => !stable(name) || names.has(name),
        )
      )
        return false;
      const alias =
        /^\\renewcommand\s*\{\\figure\}\s*\{\s*\\let\s*\\@makecaption\s*\\([A-Za-z@]+)\s*\\@float\{figure\}\s*\}$/u.exec(
          segments[0].slice(site.at, site.end),
        )?.[1];
      if (!alias || (standing.get(alias)?.[0]?.at ?? Infinity) >= site.at) return false;
      return /^\\newcommand\s*\{\\[A-Za-z@]+\}\s*\[2\]\s*\{\s*(?:\\vspace\{\d+pt\})?\s*\{\s*#1[.:\s-]+#2(?:\\par)?\s*\}\s*\}$/u.test(
        helperText(alias),
      );
    },
    forwardsHeading(name, short = false) {
      const key = short ? name + "[]" : name;
      if (!forwarding.has(key)) forwarding.set(key, forwards(name, short));
      return forwarding.get(key)!;
    },
    sites,
    hasLocalSites: local.size > 0,
    siteAt(name, at) {
      return contained(name, at) ?? preceding(name, 1, at);
    },
    scopedMeaning(name, at) {
      if (!Number.isSafeInteger(at) || at < 0 || at > this.body.length || names.get(name) === false)
        return { kind: "unknown" };
      const site = contained(name, at);
      if (!site) {
        const found = this.meaning(name, at);
        return found.kind === "defined" && !found.definition ? { kind: "unknown" } : found;
      }
      // Only direct, literal assignments in proven closed groups. A copy
      // could depend on another local binding, which value() cannot see.
      if (site.end > at || site.form !== "def") return { kind: "unknown" };
      const found = resolve(site, name);
      return found && "definition" in found && found.definition
        ? meaning(found)
        : { kind: "unknown" };
    },
    body,
    names,
    count: (name) => standing.get(name)?.length ?? 0,
    changesState(name) {
      const cached = effects.get(name);
      if (cached !== undefined) return cached;
      const seen = new Set<string>();
      const changes = (current: string): boolean => {
        if (seen.has(current)) return false;
        seen.add(current);
        return sites.some((site) => {
          if (!definedNames(site).includes(current)) return false;
          if (site.copies !== undefined) return changes(site.copies);
          if (!site.stored) return false;
          const [from, to] = site.stored;
          const text = segments[site.segment].slice(from, to);
          SYNTAX_CHANGE.lastIndex = 0;
          return (
            sites.some(
              (inner) => inner.segment === site.segment && from <= inner.at && inner.at < to,
            ) ||
            SYNTAX_CHANGE.test(text) ||
            Array.from(text.matchAll(/\\([A-Za-z@]+)/gu), (use) => use[1]!).some(
              (use) => names.has(use) && changes(use),
            )
          );
        });
      };
      const effect = changes(name);
      if (standing.has(name) || local.has(name)) effects.set(name, effect);
      return effect;
    },
    meaning(name, at, text) {
      // A contained definition holds from its place to its group's close. Read at no known
      // place, `text` is where it stands in the body, or inside a group if it holds the definition.
      const inside = (site: Site, from: number, to: number) => site.at < to && from < site.close!;
      const sites = local.get(name)?.filter((site) => site.segment === 1) ?? [];
      const places: number[] = [];
      for (
        let found = at === null && sites.length && text ? body.indexOf(text) : -1;
        found >= 0;
        found = body.indexOf(text!, found + 1)
      )
        places.push(found);
      if (
        at === null
          ? !!standing.get(name)?.some((site) => site.segment === 1) ||
            sites.some((site) =>
              text === undefined
                ? true
                : places.length
                  ? places.some((place) => inside(site, place, place + text.length))
                  : text.includes(body.slice(site.at, site.end)),
            )
          : sites.some((site) => inside(site, at, at + 1))
      )
        return { kind: "unknown" };
      // A definition stored in a later command cannot affect an earlier
      // direct call. Keep unknown positions and computed names conservative.
      if (at !== null && names.get(name) === false && stable(name) && !preceding(name, 1, at))
        return { kind: "builtin" };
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
  /\\(?:catcode|globaldefs|obeylines|obeyspaces|obeycr|obeytabs|endlinechar|everypar|active)(?![A-Za-z@])|\\(?:[egx]?def|let)\s*~/gu;
// Restoring ordinary punctuation to category 12 keeps character boundaries.
// Category 11 would extend the names of control words and is never equivalent.
const ORDINARY_PUNCTUATION = /^\\catcode\s*`\\?[!"'()*+,./:;<=>?[\]|-]\s*=?\s*12(?!\d)/u;
// An input still in the text is one the project did not resolve.
const UNREAD_INPUT =
  /\\(?:(?:sub)?(?:input|include|import)(?:from)?|subfile(?:include)?|InputIfFileExists|@@?input|@iinput)(?![A-Za-z@])/gu;

function targets(site: Site, name: string): boolean {
  return site.target && "pattern" in site.target
    ? site.target.pattern.test(name)
    : definedNames(site).includes(name);
}

/** Direct inputs in a file test. Check each path independently, whichever file exists. */
function fileTestInputs(reading: Reading): Map<number, number> {
  const [preamble] = reading.segments;
  const inputs = new Map<number, number>();
  if (
    !preamble.includes("\\IfFileExists") ||
    reading.sites.some((site) => targets(site, "IfFileExists"))
  )
    return inputs;
  for (const test of preamble.matchAll(/\\IfFileExists\s*\{[^{}]*\}/gu)) {
    const yes = latexSourceArgument(preamble, test.index + test[0].length);
    const no = yes && latexSourceArgument(preamble, yes.end);
    if (!yes || !no) continue;
    for (const branch of [yes, no])
      if (/^\s*\\input\s*\{[^{}]*\}\s*$/u.test(branch.value))
        inputs.set(branch.from + branch.value.indexOf("\\input"), test.index);
  }
  return inputs;
}

/**
 * A package or class read directly in the preamble is subject to the same boundary as
 * `\usepackage` or `\documentclass`. Accept a directory macro only when the text proves
 * its single, earlier definition is literal. A computed file name may read arbitrary text.
 */
function packageInput(reading: Reading, at: number): boolean {
  const [preamble] = reading.segments;
  const path = /^\\input\s*\{\s*(?:\\([A-Za-z]+)\/)?[A-Za-z0-9_./-]+\.(?:sty|cls)\s*\}/u.exec(
    preamble.slice(at),
  );
  if (!path || reading.sites.some((site) => targets(site, "input"))) return false;
  const directory = path[1];
  if (!directory) return true;
  const writes = reading.sites.filter((site) => targets(site, directory));
  const first = writes[0];
  if (
    writes.length !== 1 ||
    !first ||
    first.segment !== 0 ||
    first.where !== "standing" ||
    first.end > at
  )
    return false;
  const definition = latexBodyDefinitionRun(preamble, first.at, 1)?.definitions[0];
  return (
    definition?.name === directory &&
    definition.args === 0 &&
    /^[A-Za-z0-9_./-]+$/u.test(definition.body)
  );
}

// Calls of a name built from text.
const LOOKUP =
  /\\(?:csname(?![A-Za-z@])((?:(?!\\endcsname)[^{}]){0,200})\\endcsname|(?:UseName|use:c|@nameuse|csuse)(?![A-Za-z@:_])\s*\{([^{}]*)\})/gu;

/** Where effects the text cannot name stop drawing (Rule U). */
export interface LatexUnreadEffects {
  /** Where an unread input or name first runs, directly or through a macro. */
  readonly runsFrom: number;
  /** Body ranges where a character syntax change may hold: to its group's close, or to the end. */
  readonly syntax: readonly (readonly [number, number])[];
  /** Whether the preamble sets one up: the body is source. */
  readonly preamble: boolean;
  /** Body offsets where drawing stops. */
  readonly stops: readonly number[];
  /** Names that carry one and stop drawing at their first body mention. */
  readonly firstUse: ReadonlySet<string>;
}

/** A change to how TeX reads characters, or text and names Visual cannot read. */
type EffectKind = "syntax" | "unread";

/** Where each offset of a segment stands, read in one pass. */
function placesOf(reading: Reading, segment: 0 | 1, offsets: readonly number[]) {
  const where = contexts(reading.segments[segment], reading.arities, reading.environments);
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
  const spans: ReturnType<typeof groupSpans>[] = [];
  const closeOf = (segment: 0 | 1, at: number) =>
    containedUntil(segments[segment], (spans[segment] ??= groupSpans(segments[segment])), at);
  const stops: { segment: number; at: number }[] = [];
  const syntax: [number, number][] = [];
  const stopAt = (segment: number, at: number, kind: EffectKind) => {
    stops.push({ segment, at });
    if (kind === "syntax") syntax.push([segment === 0 ? 0 : at, Infinity]);
  };
  // A name can carry both kinds.
  const carriers = { syntax: new Set<string>(), unread: new Set<string>() };
  const carry = (site: Site, kind: EffectKind) => {
    for (const name of definedNames(site)) carriers[kind].add(name);
  };
  segments.forEach((masked, index) => {
    const segment = index as 0 | 1;
    const effectAt = (at: number, local = false, kind: EffectKind = "unread") => ({
      at,
      local,
      kind,
    });
    const effects = [
      ...Array.from(masked.matchAll(SYNTAX_CHANGE), ({ index: at }) =>
        effectAt(at, true, ORDINARY_PUNCTUATION.test(masked.slice(at)) ? "unread" : "syntax"),
      ),
      ...Array.from(masked.matchAll(UNREAD_INPUT), (match) => effectAt(match.index)),
      ...sites
        .filter((site) => site.segment === segment && site.target === null)
        .filter((site) => !CREATING.test(site.form))
        .map((site) => effectAt(site.at)),
    ];
    const tests = segment === 0 && effects.length ? fileTestInputs(reading) : null;
    const places = placesOf(
      reading,
      segment,
      effects.map((effect) => tests?.get(effect.at) ?? effect.at),
    );
    for (const effect of effects) {
      const holder = holderOf(segment, effect.at);
      if (holder) {
        carry(holder, effect.kind);
        continue;
      }
      if (
        segment === 0 &&
        places.get(tests?.get(effect.at) ?? effect.at) === "standing" &&
        packageInput(reading, effect.at)
      )
        continue;
      // Group depth alone says nothing about a global assignment or an
      // unclosed group. Use the same containment proof as local definitions.
      const close =
        effect.local && places.get(effect.at) === "local" ? closeOf(segment, effect.at) : null;
      if (close === null) stopAt(segment, effect.at, effect.kind);
      else if (segment === 1 && effect.kind === "syntax") syntax.push([effect.at, close]);
    }
  });
  // Once the entire body is source, only a syntax change still matters: it also closes lists.
  if (stops.some((stop) => stop.segment === 0)) {
    carriers.unread.clear();
    if (!carriers.syntax.size)
      return { preamble: true, stops: [], firstUse: new Set(), runsFrom: 0, syntax };
  }
  const anytime = new Set<string>();
  const lookups = segments.flatMap((masked, segment) =>
    Array.from(masked.matchAll(LOOKUP))
      .filter((match) => !inHead(segment, match.index))
      .map((match) => classify(match[1] ?? match[2] ?? "")),
  );
  // The definitions that pass a carrier's effect on, and the body offsets where it runs.
  const trace = (name: string) => {
    const uses: number[] = [];
    const defining = sites.filter((site) => definedNames(site).includes(name));
    // An existing name might be called by a package. A private helper
    // referenced exclusively by a new environment's own definition carries
    // the effect to that environment. Copies, lookups and hooks still stop.
    const helper = /^([A-Za-z]+)@[A-Za-z]+$/u.exec(name)?.[1];
    const privateDefinition =
      helper &&
      defining.length === 1 &&
      defining[0]?.form === "def" &&
      defining[0].where === "standing" &&
      defining[0].segment === 0 &&
      segments[0].lastIndexOf("\\makeatletter", defining[0].at) >
        segments[0].lastIndexOf("\\makeatother", defining[0].at) &&
      !sites.some((site) => site.copies === name);
    let owned = false;
    let other = false;
    const existing = defining.some(
      (site) => site.form !== "providecommand" && !CREATING.test(site.form),
    );
    const passing = sites.filter((site) => site.copies === name);
    const literal = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const environment = literal.startsWith("end") ? literal.slice(3) : literal;
    const createdEnvironment =
      defining.length === 1 && defining[0]!.environment && CREATING.test(defining[0]!.form);
    const mention = new RegExp(
      String.raw`\\${literal}(?![A-Za-z@])|\\(?:begin|end)\s*\{${environment}\}`,
      "gu",
    );
    segments.forEach((masked, index) => {
      const segment = index as 0 | 1;
      const offsets = Array.from(masked.matchAll(mention), (match) => match.index).filter(
        (at) => !inHead(segment, at),
      );
      const places = segment === 0 ? null : placesOf(reading, segment, offsets);
      let invoked = false;
      for (const at of offsets) {
        const holder = holderOf(segment, at);
        if (
          privateDefinition &&
          holder?.form === "newenvironment" &&
          holder.where === "standing" &&
          holder.segment === 0 &&
          definedNames(holder)[0]?.replace(/\*$/u, "") === helper
        )
          owned = true;
        else other = true;
        if (holder) {
          passing.push(holder);
          continue;
        }
        if (places) uses.push(at);
        // Stop at the first complete invocation. Its own end is inside
        // the unproved environment and cannot move that stop earlier.
        if (
          places &&
          createdEnvironment &&
          masked.startsWith("\\begin", at) &&
          places.get(at) !== "stored"
        ) {
          if (!invoked) stops.push({ segment, at });
          invoked = true;
        } else if (
          !places ||
          (places.get(at) === "stored" && !(invoked && /^\\end\s*\{/u.test(masked.slice(at))))
        )
          anytime.add(name);
      }
    });
    if (existing && (!owned || other)) anytime.add(name);
    if (
      lookups.some(
        (target) =>
          target === null || ("name" in target ? target.name === name : target.pattern.test(name)),
      )
    )
      anytime.add(name);
    return { passing, uses };
  };
  const firstUse = new Set<string>();
  const traced = new Map<string, ReturnType<typeof trace>>();
  const uses: Record<EffectKind, number[]> = { syntax: [], unread: [] };
  for (const kind of ["syntax", "unread"] as const) {
    // The loop also visits the carriers it adds.
    for (const name of carriers[kind]) {
      const found = traced.get(name) ?? trace(name);
      traced.set(name, found);
      for (const site of found.passing) carry(site, kind);
      for (const at of found.uses) uses[kind].push(at);
    }
    for (const name of carriers[kind]) {
      if (!anytime.has(name)) firstUse.add(name);
      else {
        const first = sites.find((site) => definedNames(site).includes(name));
        if (first) stopAt(first.segment, first.at, kind);
      }
    }
  }
  // A group around a use holds the change only if no carrier's own text can escape a group.
  const escapes =
    uses.syntax.length > 0 &&
    holders.some(
      (site) =>
        definedNames(site).some((name) => carriers.syntax.has(name)) &&
        ESCAPE.test(segments[site.segment].slice(...site.stored!)),
    );
  // Read just past the use's start, where `\begin` has opened its own group.
  for (const at of uses.syntax)
    syntax.push([at, (escapes ? null : closeOf(1, at + 1)) ?? Infinity]);
  const bodyStops = stops
    .filter((stop) => stop.segment === 1)
    .map((stop) => stop.at)
    .sort((a, b) => a - b);
  return {
    runsFrom: uses.unread.reduce((first, at) => Math.min(first, at), bodyStops[0] ?? Infinity),
    syntax,
    preamble: stops.some((stop) => stop.segment === 0),
    stops: bodyStops,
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
