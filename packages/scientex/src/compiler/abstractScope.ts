import { latexBlockSwitchRun } from "../latexBlockSwitches";
import { latexCommandSignature, readLatexSignature } from "../latexCommandSignatures";
import { latexDocumentNames, type LatexDocumentNames } from "../latexDocumentRedefinitions";
import { latexOpensConditional } from "../latexDocumentOwnCommands";
import {
  LATEX_ENVIRONMENT_DEFINERS,
  latexEnvironmentContainerDefinitions,
  type LatexEnvironmentDefinition,
} from "../latexEnvironmentContainers";
import { latexCommentRanges, latexSourceArgument, maskLatexSource } from "../latexSourceSyntax";
import type { LatexVisualSourceBlock } from "../latexVisualDocument";
/** The environments whose places the proof records. */
const PLACED = /^(?:abstract|tabularx?|longtable)$/u;

/**
 * Environments of LaTeX and its packages that print their body where it stands, with the
 * arguments each reads first (`o` optional, `m` required).
 */
const PRINTS_BODY: ReadonlyMap<string, string> = new Map(
  Object.entries({
    "":
      "titlepage @twocolumnfalse center flushleft flushright justify quote quotation verse " +
      "landscape sloppypar sloppy singlespace onehalfspace doublespace tiny scriptsize " +
      "footnotesize small normalsize large Large",
    o: "abstract refsection",
    m: "spacing",
    mm: "adjustwidth adjustwidth* CJK CJK*",
    ooom: "minipage",
  }).flatMap(([args, names]) => names.split(" ").map((name) => [name, args] as const)),
);
/** Commands that print the group or option after these arguments where it stands. */
const PRINTS_ARGUMENT: ReadonlyMap<string, string> = new Map([
  ["parbox", "ooom"],
  ["fbox", ""],
  ["twocolumn", ""],
]);
/** Commands that end the input, or run a name or characters the source does not show. */
const UNREADABLE = /^(?:endinput|csname|catcode)$/u;
/** Definition forms that store no text to run: a register, a counter or a `\newif` switch. */
const STORES_VALUE =
  /^(?:newif|new(?:length|savebox|count|dimen|skip|muskip|toks|box)|(?:set|addto)length|advance|multiply|divide|(?:set|addto|step|refstep)counter)$/u;
/** A `\def` whose parameters have no delimiter, so a call reads at most nine arguments. */
const PLAIN_PARAMETERS =
  /^\\[A-Za-z@]+\s*(?:\\[A-Za-z@]+|\{[^{}]*\})\s*(?:\{[\s+mos]*\}|(?:#\d\s*)*)$/u;
/** More text than nine arguments hold, without a number that could start a box's size. */
const LONG_TEXT = /(?:[^\d\\{}[\]$\s]\s*){10}$/u;
const PARAGRAPH = /\n[\t ]*\r?\n/u;
const TOKEN = new RegExp(
  `\\\\(begin|end)\\s*\\{([^{}]*)\\}|\\\\([A-Za-z@]+)|\\\\[^]|[{}[\\]]|${PARAGRAPH.source}`,
  "gu",
);
/** What TeX reads, at the same offsets: a comment takes its line break with it. */
export function abstractSource(source: string) {
  const text = maskLatexSource(source, { literals: true });
  if (!source.includes("%")) return text;
  const parts: string[] = [];
  let at = 0;
  for (const { to } of latexCommentRanges(source)) {
    const end = to + /^\r?\n?/u.exec(source.slice(to, to + 2))![0].length;
    parts.push(text.slice(at, to), " ".repeat(end - to));
    at = end;
  }
  return parts.join("") + text.slice(at);
}

type Site = LatexDocumentNames["sites"][number];

/** The last command, which may still be reading arguments. */
interface Reader {
  readonly name: string;
  readonly environment: boolean;
  readonly from: number;
  readonly to: number;
  /** Where the group or option that the command prints opens. */
  readonly printed: number | undefined;
}

/**
 * Whether TeX prints a place: `""` when it certainly does, null when it may not, or the one
 * unknown environment around it that must print its body.
 */
type Printing = string | null;

const both = (left: Printing, right: Printing): Printing =>
  left === null || right === null || (left && right && left !== right) ? null : left || right;

interface Scope {
  /** The token that closes it: `}`, `]`, `fi`, `endgroup` or `end name`. */
  readonly closes: string;
  /** Whether its contents print, with every scope around it. */
  readonly printing: Printing;
  /** The command that may read this group as an argument. */
  readonly reader: Reader | undefined;
}

const printingIn = (open: readonly Scope[]): Printing => (open.length ? open.at(-1)!.printing : "");

/**
 * Every enclosing group, condition and environment must print its contents.
 * Stop at a document macro that might leave a scope open. Class internals
 * outside the project's source are assumed to leave the scope unchanged.
 */
class PrintProof {
  /** The offset of each `\begin` that prints, and the environment that depends on, if any. */
  readonly places = new Map<number, string>();
  private readonly text: readonly [string, string];
  private readonly packages: ReadonlySet<string>;
  private readonly starts = [new Map<number, Site[]>(), new Map<number, Site[]>()] as const;
  /** Where the last `\endname` stands. */
  private readonly ends: readonly [ReadonlyMap<string, number>, ReadonlyMap<string, number>];
  // The definitions read so far, and what they say about each name used so far.
  private readonly environments: Map<string, LatexEnvironmentDefinition>;
  private readonly sites = new Map<string, Site[]>();
  private readonly patterns: RegExp[] = [];
  private readonly harmless = new Set<string>();
  private readonly printing = new Map<string, Printing>();

  /** Reads `body` up to `to`. The rest only tells which environments written as commands end. */
  constructor(preamble: string, body: string, to: number, packages: ReadonlySet<string>) {
    this.packages = packages;
    this.text = [abstractSource(preamble), abstractSource(body.slice(0, to))];
    this.ends = [lastEnds(this.text[0]), lastEnds(body)];
    this.environments = new Map(latexEnvironmentContainerDefinitions(preamble));
    for (const site of latexDocumentNames(preamble, this.text[1]).sites) {
      const starts = this.starts[site.segment];
      const known = starts.get(site.at);
      if (known) known.push(site);
      else starts.set(site.at, [site]);
      if (!site.segment) this.define(site);
    }
    this.walk(1, 0, this.text[1].length, [], true);
  }

  /** Adds a definition. False when a name already used could now leave something open. */
  private define(site: Site): boolean {
    const { target, environment, segment, at, end } = site;
    if (!target) return true;
    this.printing.clear();
    if ("pattern" in target) {
      this.patterns.push(target.pattern);
      return ![...this.harmless].some((name) => target.pattern.test(name));
    }
    const names = environment ? [target.name, "end" + target.name] : [target.name];
    for (const name of names) {
      const known = this.sites.get(name);
      if (known) known.push(site);
      else this.sites.set(name, [site]);
    }
    // `\def\endname` makes an environment by hand.
    if (segment && target.name.startsWith("end"))
      this.readEnvironment(this.text[segment].slice(at, end));
    return !names.some((name) => this.harmless.has(name)) || this.closes(site);
  }

  private readEnvironment(source: string) {
    for (const [name, definition] of latexEnvironmentContainerDefinitions(source))
      this.environments.set(name, definition);
    this.printing.clear();
  }

  /** Whether every definition of `name` closes what it opens, whichever one is in force. */
  private runs(name: string): boolean {
    if (this.harmless.has(name)) return true;
    if (UNREADABLE.test(name) || this.patterns.some((pattern) => pattern.test(name))) return false;
    // One failure ends the reading, so a name that calls itself adds nothing.
    this.harmless.add(name);
    return (this.sites.get(name) ?? []).every((site) => this.closes(site));
  }

  private closes(site: Site) {
    const { segment, stored, copies, form, environment } = site;
    const text = this.text[segment];
    if (copies !== undefined) {
      const from = text.lastIndexOf("\\" + copies, site.end);
      return from >= site.at && this.walk(segment, from, site.end)?.length === 0;
    }
    if (!stored) return STORES_VALUE.test(form);
    if (/def$|^(?:New|Renew|Provide|Declare).*Document/u.test(form))
      if (!PLAIN_PARAMETERS.test(text.slice(site.at, stored[0]).trimEnd())) return false;
    if (!environment) return this.walk(segment, stored[0], stored[1])?.length === 0;
    const open = this.opened(site);
    const begin = latexSourceArgument(text, stored[0]);
    const end = begin && latexSourceArgument(text, begin.end);
    if (!end || end.end > stored[1]) return open?.length === 0;
    return !!open && this.walk(segment, end.from, end.to, open)?.length === 0;
  }

  /** What an environment's opening code leaves open around its body. */
  private opened({ segment, stored }: Site) {
    const begin = stored && latexSourceArgument(this.text[segment], stored[0]);
    return begin ? this.walk(segment, begin.from, begin.to) : undefined;
  }

  private prints(environment: string): Printing {
    const known = this.printing.get(environment);
    if (known !== undefined) return known;
    // An environment that opens itself does not print.
    this.printing.set(environment, null);
    const defined = this.environments.get(environment);
    let printing: Printing = environment || null;
    if (defined) printing = defined.kind === "plain" ? "" : null;
    else if (PRINTS_BODY.has(environment)) printing = "";
    for (const site of this.sites.get(environment) ?? []) {
      if (printing === null) break;
      const open = site.environment ? this.opened(site) : [];
      printing = open ? both(printing, printingIn(open)) : null;
    }
    this.printing.set(environment, printing);
    return printing;
  }

  /** Where the arguments of `reader` end, when its grammar is known. */
  private argumentsEnd(text: string, { name, environment, from, to }: Reader) {
    if (environment) {
      const defined = this.environments.get(name);
      const args = defined
        ? defined.signature?.map((kind) => (defined.spacedOptional ? kind : kind.toUpperCase()))
        : PRINTS_BODY.get(name);
      if (args === undefined) return;
      return readLatexSignature(text, to, [...args].join("").replaceAll("M", "m"))?.end;
    }
    if (this.sites.has(name)) return;
    if (/^(?:par|noindent|indent)$/u.test(name)) return to;
    const args = name === "\\" ? "so" : latexCommandSignature(name, this.packages);
    if (args !== null) return readLatexSignature(text, to, args)?.end;
    const run = latexBlockSwitchRun(text.slice(from));
    return run?.commands[0] === name ? from + run.end : undefined;
  }

  /** Whether no command can be reading an argument at `at`. */
  private settled(text: string, reader: Reader | undefined, at: number) {
    if (!reader) return true;
    const end = this.argumentsEnd(text, reader);
    if (end !== undefined) return at >= end;
    // Only the end of this text decides, so a long run of groups stays cheap.
    const between = text.slice(Math.max(reader.to, at - 256), at);
    return (
      LONG_TEXT.test(between) ||
      (!this.sites.has(reader.name) && /\n[\t ]*\r?\n\s*$/u.test(between))
    );
  }

  // Calls into definitions recurse even when the groups in each definition are flat.
  private depth = 0;

  private walk(
    segment: 0 | 1,
    from: number,
    to: number,
    before: readonly Scope[] = [],
    body = false,
  ): readonly Scope[] | undefined {
    if (this.depth >= 64) return;
    this.depth++;
    try {
      return this.scan(segment, from, to, before, body);
    } finally {
      this.depth--;
    }
  }

  /**
   * What is still open after TeX reads a range. Undefined when that is not certain. Only the
   * `body` itself adds definitions and places, as it reaches them.
   */
  private scan(
    segment: 0 | 1,
    from: number,
    to: number,
    before: readonly Scope[],
    body: boolean,
  ): readonly Scope[] | undefined {
    const text = this.text[segment];
    const open = [...before];
    let reader: Reader | undefined;
    let skip = from;
    const push = (closes: string, printing: Printing, reader?: Reader) =>
      open.push({ closes, printing: both(printingIn(open), printing), reader });
    const settle = (at: number) => {
      if (!this.settled(text, reader, at)) return false;
      reader = undefined;
      return true;
    };
    const read = (name: string, start: number, end: number, environment = false) => {
      const args = environment || this.sites.has(name) ? undefined : PRINTS_ARGUMENT.get(name);
      const call = args !== undefined && settle(start) ? readLatexSignature(text, end, args) : null;
      const printed = call ? call.end + /^\s*/u.exec(text.slice(call.end))![0].length : undefined;
      reader = { name, environment, from: start, to: end, printed };
    };
    const group = (closes: string, at: number) => {
      const prints = reader?.printed === at || settle(at);
      push(closes, prints ? "" : null, prints ? undefined : reader);
      reader = undefined;
    };
    const close = (token: string) => {
      // A bracket no command read is text.
      while (token !== "]" && open.at(-1)?.closes === "]") open.pop();
      const scope = open.pop();
      reader = scope?.reader;
      return scope?.closes === token;
    };
    for (const match of text.slice(from, to).matchAll(TOKEN)) {
      const { 0: token, 1: edge, 2: environment = "", 3: command } = match;
      const at = from + match.index;
      const end = at + token.length;
      if (body && command && LATEX_ENVIRONMENT_DEFINERS.has(command))
        this.readEnvironment(text.slice(at, groupsEnd(text, end)));
      for (const site of this.starts[segment].get(at) ?? []) {
        if (body && !this.define(site)) return;
        // `\setlength{\parindent}{0pt}` is a call like any other.
        if (site.form !== "newif" && STORES_VALUE.test(site.form)) continue;
        skip = Math.max(skip, site.end);
        // A definition this reading cuts short, or does not know in full, still reads what follows.
        reader = { name: site.form, environment: false, from: at, to: skip, printed: undefined };
      }
      if (at < skip) continue;
      if (token.startsWith("\n")) {
        // A new paragraph ends an optional argument, unless the document's own command reads it.
        while (open.at(-1)?.closes === "]" && !this.sites.has(open.at(-1)!.reader?.name ?? ""))
          reader = open.pop()!.reader;
      } else if (edge === "begin") {
        if (!this.runs(environment) || !this.runs("end" + environment)) return;
        if (body && PLACED.test(environment)) this.place(environment, at, printingIn(open));
        push("end " + environment, this.prints(environment));
        read(environment, at, end, true);
      } else if (edge === "end") {
        if (!close("end " + environment)) return;
      } else if (token === "{" || command === "bgroup") group("}", at);
      else if (token === "}" || command === "egroup") {
        if (!close("}")) return;
      } else if (token === "[") {
        if (reader?.printed === at || !settle(at)) group("]", at);
      } else if (token === "]") {
        if (open.at(-1)?.closes === "]") close("]");
      } else if (command === undefined) read(token.slice(1), at, end);
      else if (command === "begingroup") {
        push("endgroup", "");
        reader = undefined;
      } else if (command === "endgroup") {
        if (!close("endgroup")) return;
      } else if (command === "fi") {
        if (!close("fi")) return;
        read(command, at, end);
      } else if (command === "else" || command === "or") {
        if (open.findLast(({ closes }) => closes !== "]")?.closes !== "fi") return;
        read(command, at, end);
      } else if (latexOpensConditional(command, text, end, () => this.ownTest(command))) {
        push("fi", null);
        read(command, at, end);
      } else {
        if (!this.runs(command)) return;
        // `\minipage … \endminipage` is the environment without its group.
        const opens = (this.ends[segment].get(command) ?? -1) >= (segment ? end : 0);
        if (opens) push("end " + command, this.prints(command));
        else if (command.startsWith("end") && open.at(-1)?.closes === "end " + command.slice(3))
          open.pop();
        read(command, at, end, opens);
      }
    }
    return open;
  }

  /** What tells that the document defines this test itself. */
  private ownTest(name: string) {
    return this.sites.has(name) ? "\\newif\\" + name : "";
  }

  private place(environment: string, at: number, around: Printing) {
    let printing = around;
    if (environment === "abstract")
      printing = this.environments.get(environment)?.signature?.includes("m")
        ? null
        : both(around, this.prints(environment));
    if (printing !== null) this.places.set(at, printing);
  }
}

/** Where each `\endname` last stands. */
function lastEnds(text: string) {
  return new Map(
    Array.from(text.matchAll(/\\end([A-Za-z@]+)/gu), ({ 1: name, index }) => [name!, index]),
  );
}

/** Where the star, groups and options that directly follow a command end. */
function groupsEnd(text: string, from: number) {
  let end = from + Number(text[from] === "*");
  for (;;) {
    const next = latexSourceArgument(text, end) ?? latexSourceArgument(text, end, "[", "]");
    if (!next) return end;
    end = next.end;
  }
}

/** Only wrapped abstracts need this index. Offsets belong to one projection. */
export function abstractScope(
  blocks: readonly LatexVisualSourceBlock[],
  preamble: string,
  packages: ReadonlySet<string> = new Set(),
) {
  function index() {
    const locations = new Map<string, { offset: number; source: string }>();
    const parts: string[] = [];
    let offset = 0;
    let through = 0;
    for (const { id, source } of blocks) {
      if (source.includes("{abstract}")) {
        locations.set(id, { offset, source });
        through = offset + source.length;
      }
      parts.push(source);
      offset += source.length + 2;
    }
    const body = parts.join("\n\n");
    return { locations, body, places: new PrintProof(preamble, body, through, packages).places };
  }
  let document: ReturnType<typeof index> | undefined;
  return (block: LatexVisualSourceBlock, from: number, to: number) => {
    document ??= index();
    const location = document.locations.get(block.id);
    if (!location) return;
    const { offset, source } = location;
    // During validation the candidate block can be newer than the rest of the projection.
    // Only a changed prefix or a new closing command can affect the answer at this point.
    if (
      source !== block.source &&
      (source.slice(0, to) !== block.source.slice(0, to) ||
        closingCommands(source) !== closingCommands(block.source))
    ) {
      const body =
        document.body.slice(0, offset) + block.source + document.body.slice(offset + source.length);
      return new PrintProof(preamble, body, offset + block.source.length, packages).places.get(
        offset + from,
      );
    }
    return document.places.get(offset + from);
  };
}

function closingCommands(source: string) {
  return (source.match(/\\end[A-Za-z@]+/gu) ?? []).join("");
}
