import { latexOpensConditional } from "../latexDocumentOwnCommands";
import { latexSourceArgument, maskLatexSource } from "../latexSourceSyntax";
import { latexDefinitionEnd, latexKnownConditional } from "@scientfactory/scient-document/latex";

/** What can begin to skip text, or bear on a switch or an exclusion, where there is none yet. */
const MAY_SKIP =
  /\\(?:if|documentclass|newif|(?:ex|in)clude(?:comment|version)|setbool|csname|[A-Za-z@]+(?:true|false)(?![A-Za-z@]))/u;
const READS_FILE = /^(?:@?input|InputIfFileExists|include|import|subimport|subfile)$/u;
const SWITCH = /^(.+)(true|false)$/u;
/** The flag that `\iffoo`, `\footrue` or `\foofalse` belongs to. */
const flagOf = (name: string) => /^if(.+)$/u.exec(name)?.[1] ?? SWITCH.exec(name)?.[1];
/** What `\let` copies: a command to a command, or to one character. */
export const COPIED = /^\s*\\([A-Za-z@]+)\s*=?\s*(?:\\([A-Za-z@]+|[^])|[^])/u;

/** What source that runs later, or not at all, can change: a switch, a condition or a name. */
const CHANGES =
  /\\([A-Za-z@]+?)(?:true|false)(?![A-Za-z@])|\\(?:let|newif|[gex]?def|(?:re)?newcommand\*?\s*\{?)\s*\\if([A-Za-z@]+)|\\csname\s*([A-Za-z@]+)|(?:\\([A-Za-z@]+)\s*)?\{\s*([A-Za-z@]+)\s*\}/gu;
/** A name on its own in braces, as `\setbool{foo}` or the author's `\set{foo}` takes it. */
const NAMED = /\{\s*([A-Za-z@]+)\s*\}/uy;
/** Commands whose argument names something else. */
const NAMES_OTHER =
  /^(?:begin|end|documentclass|usepackage|RequirePackage|label|(?:eq)?ref|cite|emph|text[a-z]+)$/u;
/** Commands that read no argument, so a switch after one still runs. */
const READS_NOTHING =
  /^(?:if[A-Za-z@]*|else|fi|[A-Za-z@]+(?:true|false)|global|relax|par|makeatletter|makeatother)?$/u;
/** Commands that keep the next one from running. */
const QUOTES_NEXT = /^(?:string|noexpand|meaning|show)$/u;
/** Commands after which a condition may be stored, or run later. */
const MAY_STORE = /^(?:endcsname|aftergroup|afterassignment)$/u;
/** A definition read no further than its name, so its body is the next command. */
const NAME_ONLY = /^\s*\*?\s*(?:\{[^{}]*\}|\\(?:[A-Za-z@]+|[^]))\s*(?:\[[^[\]]*\]\s*)*$/u;
const NEXT = /\s*(?:\\(?:[A-Za-z@]+|[^])|[^])/uy;
/** What TeX reads in text it skips. No definition, group or literal text protects a `\fi` there. */
const SKIPPED = /%[^\r\n]*|\\(?:([A-Za-z@]+)|[^])|[{}]/gu;
/** Environments of the document's own that print their text as typed. */
const LITERAL =
  /\\(?:lstnewenvironment|(?:Define|Custom|Recustom)VerbatimEnvironment|(?:re)?newtcblisting|(?:New|Declare)TCBListing)\s*(?:\[[^\]]*\]\s*)?\{\s*([^{}\s]+)\s*\}/gu;

/** Where the next command after `at` ends. */
function nextEnd(source: string, at: number): number {
  NEXT.lastIndex = at;
  return NEXT.test(source) ? NEXT.lastIndex : at;
}

/**
 * Where the body begins after a `\begin{document}` that LaTeX would run, whatever group the
 * preamble leaves open. One inside a definition is only written there. An `included` paper that
 * reaches a heading first was no whole paper: its text begins there.
 */
function bodyStart(source: string, included = false): number | undefined {
  if (
    !/\bdocument\s*\}/u.test(source) &&
    !(included && /\\(?:chapter|(?:sub)*section)/u.test(source))
  )
    return undefined;
  const clean = maskLatexSource(source, { literals: true });
  const tokens =
    /\\begin\s*\{\s*document\s*\}|(\\(?:chapter|(?:sub)*section)\*?\s*\{)|\\(?:([A-Za-z@]+)|[^])|[{}]/gu;
  let depth = 0;
  for (let match; (match = tokens.exec(clean));) {
    const [token, heading, name] = match;
    const end = tokens.lastIndex;
    if (token === "{" || heading) {
      if (heading && included && !depth) return match.index;
      depth++;
    } else if (token === "}") depth--;
    else if (name) tokens.lastIndex = Math.max(end, latexDefinitionEnd(clean, end, name));
    else if (token.startsWith("\\begin")) return end;
  }
  return undefined;
}

/**
 * Reads a document in order, and blanks what LaTeX certainly skips: the branch a literal or
 * `\newif` condition does not take, excluded environments, and the preamble of a file included
 * whole. Any of these can run across several blocks. Blanked text is not shown, so whatever
 * Visual cannot decide stays.
 */
class ActiveText {
  /** The switches `\newif` declares, and their values where certain. A class may set its own. */
  private readonly flags = new Map<string, boolean | undefined>();
  /** Flags and environments that something other than a plain `\footrue` may set. */
  private readonly doubtful = new Set<string>();
  private readonly excluded = new Set<string>();
  /**
   * How many conditions a call to the author's own command leaves open: 1 for
   * `\def\hide{\iffalse}`, -1 for one that closes, 0 for a name that only looks like a condition.
   */
  private readonly own = new Map<string, number>();
  /** The conditions open here. A known one was blanked, with the `\else` and `\fi` it owns. */
  private readonly open: { readonly known: boolean }[] = [];
  /** The groups open here: an environment's name, `{` or `begingroup`. */
  private readonly groups: string[] = [];
  private skipping:
    | { readonly kind: "branch"; depth: number; readonly otherwise: boolean }
    | { readonly kind: "preamble" }
    | { readonly kind: "environment"; readonly name: string }
    | undefined;

  private readonly preamble: string;
  private readonly literal: readonly string[];

  constructor(preamble: string) {
    this.preamble = preamble;
    this.literal = Array.from(preamble.matchAll(LITERAL), (match) => match[1]!);
  }

  read(value: string, preamble = false): string {
    if (
      !this.skipping &&
      !this.open.length &&
      !this.flags.size &&
      !this.excluded.size &&
      !preamble &&
      !MAY_SKIP.test(value)
    )
      return value;
    let clean = this.mask(value);
    let text = "";
    let at = 0;
    while (at < value.length) {
      const skipped = !!this.skipping;
      const to = skipped ? this.skip(value, at) : this.run(value, clean, at, preamble);
      const part = value.slice(at, to.keep);
      text += skipped ? blank(part) : part;
      text += blank(value.slice(to.keep, to.end));
      at = to.end;
      // Skipped text can seem to open a comment or verbatim text that reaches past its end.
      if (skipped && clean[at - 1] !== value[at - 1])
        clean = " ".repeat(at) + this.mask(value.slice(at));
    }
    return text;
  }

  /** A branch left open by the preamble was misread: LaTeX would have stopped there. */
  startBody() {
    this.skipping = undefined;
    this.open.length = this.groups.length = 0;
  }

  private mask(value: string): string {
    return maskLatexSource(value, {
      literals: true,
      ...(this.literal.length ? { opaqueEnvironments: ["comment", ...this.literal] } : {}),
    });
  }

  /** Whether a switch here holds afterwards: no group or undecided branch is open. */
  private get certain(): boolean {
    return !this.groups.length && this.open.every(({ known }) => known);
  }

  private opens(name: string, source: string, at: number): boolean {
    return !this.own.has(name) && latexOpensConditional(name, source, at, () => this.preamble);
  }

  /**
   * The `\fi` of a branch that begins at `from`, or the `\else` where `otherwise`. Without one,
   * `depth` tells how many conditions are open at the end. Undefined when `grouped` and the group
   * around the branch ends first.
   */
  private branchEnd(
    source: string,
    from: number,
    depth: number,
    otherwise = false,
    grouped = false,
  ) {
    SKIPPED.lastIndex = from;
    let braces = 0;
    for (let match; (match = SKIPPED.exec(source));) {
      const [token, name] = match;
      const end = SKIPPED.lastIndex;
      if (token === "{") braces++;
      else if (token === "}" && !braces-- && grouped) return undefined;
      if (!name) continue;
      if (this.opens(name, source, end)) {
        // `\ifempty{…}{…}` may be a package's test that reads its branches as arguments.
        const known = this.flags.has(name.slice(2)) || latexKnownConditional(name, this.preamble);
        if (known || !/^\s*\{/u.test(source.slice(end, end + 64))) depth++;
      }
      // `\repeat` is a copy of `\fi`: it closes the condition of a `\loop`.
      else if (
        name === "fi" || name === "repeat" ? !--depth : otherwise && name === "else" && depth === 1
      )
        return { end, name, depth };
    }
    return { end: source.length, name: undefined, depth };
  }

  /** Reads skipped source up to where LaTeX resumes. */
  private skip(value: string, from: number): { keep: number; end: number } {
    const { skipping } = this;
    let end: number | undefined;
    if (skipping?.kind === "preamble") {
      const body = bodyStart(value.slice(from), true);
      if (body !== undefined) end = from + body;
    } else if (skipping?.kind === "environment") {
      const close = `\\end{${skipping.name}}`;
      const at = value.indexOf(close, from);
      if (at >= 0) end = at + close.length;
    } else if (skipping) {
      const branch = this.branchEnd(value, from, skipping.depth, skipping.otherwise)!;
      skipping.depth = branch.depth;
      if (branch.name) end = branch.end;
      if (branch.name === "else") this.open.push({ known: true });
    }
    if (end === undefined) return { keep: value.length, end: value.length };
    this.skipping = undefined;
    return { keep: end, end };
  }

  /** Reads running source up to the next part to blank: `keep` ends the text, `end` the blank. */
  private run(
    value: string,
    clean: string,
    from: number,
    preamble: boolean,
  ): { keep: number; end: number } {
    const tokens = /\\(?:([A-Za-z@]+)|[^])|[{}]/gu;
    tokens.lastIndex = from;
    let last = { name: "", end: from };
    for (let match; (match = tokens.exec(clean));) {
      const [token, name] = match;
      const { index } = match;
      const end = tokens.lastIndex;
      /** The command right before this one, which may read it. */
      const before = clean.slice(last.end, index).trim() ? "" : last.name;
      last = { name: name ?? "", end };
      /** Goes on after an argument or a whole statement. */
      const goOn = (to: number) => {
        tokens.lastIndex = to;
        last = { name: "", end: to };
      };
      if (token === "{") {
        this.groups.push("{");
        NAMED.lastIndex = index;
        const named = NAMED.exec(clean)?.[1];
        const changed = named && !NAMES_OTHER.test(before) && (flagOf(named) ?? named);
        if (changed && (this.flags.has(changed) || this.excluded.has(changed)))
          this.doubtful.add(changed);
      } else if (token === "}") this.close("{");
      if (!name || QUOTES_NEXT.test(before)) continue;

      const defined = latexDefinitionEnd(clean, end, name);
      if (defined > end) {
        const only = NAME_ONLY.test(clean.slice(end, defined));
        const to = only ? nextEnd(clean, defined) : defined;
        this.define(clean.slice(end, to));
        goOn(to);
      } else if (name === "let") {
        const copy = COPIED.exec(clean.slice(end));
        if (!copy || copy[1] === "csname") continue;
        const opened = this.opened(`\\${copy[2] ?? "relax"}`);
        this.rename(copy[1]!, opened);
        // A copy of a condition is one, by its own name.
        if (opened === 1 && copy[1]!.startsWith("if")) this.own.delete(copy[1]!);
        goOn(end + copy[0].length);
      } else if (name === "newif") {
        const flag = /^\s*\\if([A-Za-z@]+)/u.exec(clean.slice(end));
        if (!flag) continue;
        this.own.delete(`if${flag[1]}`);
        this.flags.set(flag[1]!, undefined);
        this.assign(flag[1]!, false);
        goOn(end + flag[0].length);
      } else if (name === "documentclass") {
        const options = latexSourceArgument(clean, end, "[", "]");
        if (preamble || this.groups.length || !latexSourceArgument(clean, options?.end ?? end))
          continue;
        this.skipping = { kind: "preamble" };
        return { keep: index, end: index };
      } else if (/^(?:begin|end|(?:ex|in)clude(?:comment|version))$/u.test(name)) {
        const argument = latexSourceArgument(clean, end);
        const environment = argument?.value.trim();
        if (!environment) continue;
        if (name.startsWith("in")) this.excluded.delete(environment);
        else if (name.startsWith("ex")) {
          if (this.certain) this.excluded.add(environment);
        } else if (name === "end") this.close(environment);
        else if (this.excluded.has(environment) && !this.doubtful.has(environment)) {
          this.skipping = { kind: "environment", name: environment };
          return { keep: index, end: index };
        } else if (environment !== "document") this.groups.push(environment);
        goOn(argument!.end);
      } else if (name === "begingroup" || name === "bgroup")
        this.groups.push(name === "bgroup" ? "{" : name);
      else if (name === "endgroup" || name === "egroup")
        this.close(name === "egroup" ? "{" : "begingroup");
      else if (READS_FILE.test(name)) {
        for (const flag of this.flags.keys()) this.flags.set(flag, undefined);
        this.excluded.clear();
      } else if (name === "csname") {
        const built = /^\s*([A-Za-z@]+)/u.exec(clean.slice(end))?.[1];
        if (built) this.doubtful.add(flagOf(built) ?? built);
      } else if (this.opens(name, value, end)) {
        const test = MAY_STORE.test(before)
          ? undefined
          : this.decide(name, value.slice(end, end + 64));
        const stop = end + (test?.length ?? 0);
        // `\hide{\iffalse}` hands a command the token. It skips nothing where it stands.
        if (!test || (this.groups.includes("{") && !this.branchEnd(value, stop, 1, false, true))) {
          this.open.push({ known: false });
          // The names a test compares are not run.
          if (name === "ifx") tokens.lastIndex = nextEnd(clean, nextEnd(clean, end));
          else if (name === "ifdefined") tokens.lastIndex = nextEnd(clean, end);
          continue;
        }
        if (test.value === (before === "unless"))
          this.skipping = { kind: "branch", depth: 1, otherwise: true };
        else this.open.push({ known: true });
        return { keep: index, end: stop };
      } else if (name === "else" || name === "fi" || name === "repeat") {
        const condition = this.open.at(-1);
        if (name !== "else" || condition?.known) this.open.pop();
        if (!condition?.known) continue;
        if (name === "else") this.skipping = { kind: "branch", depth: 1, otherwise: false };
        return { keep: index, end };
      } else if (this.own.get(name)) {
        for (let net = this.own.get(name)!; net; net -= Math.sign(net))
          if (net > 0) this.open.push({ known: false });
          else this.open.pop();
      } else {
        const [, flag, set] = SWITCH.exec(name) ?? [];
        if (flag && this.flags.has(flag))
          this.assign(flag, set === "true", READS_NOTHING.test(before));
      }
    }
    return { keep: value.length, end: value.length };
  }

  /** Closes the last `group` open, with what was left open in it. */
  private close(group: string) {
    const at = this.groups.lastIndexOf(group);
    if (at >= 0) this.groups.length = at;
  }

  private assign(flag: string, value: boolean, runs = true) {
    if (runs && this.certain) this.flags.set(flag, value);
    else this.doubtful.add(flag);
  }

  /** Reads a definition after its command. What its body changes, it changes at any later call. */
  private define(definition: string) {
    const [head, command, environment] =
      /^\s*\*?\s*(?:\{?\s*\\([A-Za-z@]+)|\{\s*([^{}]*?)\s*\})/u.exec(definition) ?? [];
    if (command) this.rename(command, this.opened(definition.slice(head!.length)));
    else if (environment) this.excluded.delete(environment);
    for (const [, set, condition, built, by, named] of definition.matchAll(CHANGES)) {
      const name = set ?? condition ?? built ?? (by && NAMES_OTHER.test(by) ? undefined : named);
      if (name) this.doubtful.add(flagOf(name) ?? name);
    }
  }

  /** Gives a command a meaning that leaves `open` conditions open. */
  private rename(name: string, open: number) {
    const flag = flagOf(name);
    if (flag) this.doubtful.add(flag);
    if (open || name.startsWith("if")) this.own.set(name, open);
    else this.own.delete(name);
  }

  /** How many more conditions some source opens than it closes, up to a few either way. */
  private opened(source: string): number {
    let open = 0;
    for (const match of source.matchAll(/\\([A-Za-z@]+)/gu)) {
      const name = match[1]!;
      if (name === "fi" || name === "repeat") open--;
      else if (this.opens(name, source, match.index + match[0].length)) open++;
      else open += this.own.get(name) ?? 0;
    }
    return Math.max(-8, Math.min(8, open));
  }

  /** What a condition certainly gives, and the length of the test it reads. */
  private decide(name: string, after: string): { value: boolean; length: number } | undefined {
    const flag = name.slice(2);
    if (flag === "true" || flag === "false") return { value: flag === "true", length: 0 };
    if (!flag) {
      const pair = /^\s*([A-Za-z0-9])([A-Za-z0-9]|\s)/u.exec(after);
      return pair ? { value: pair[1] === pair[2], length: pair[0].trimEnd().length } : undefined;
    }
    if (flag === "num") {
      // TeX expands a macro that follows a number, which can add digits to it.
      const test =
        /^\s*(\d{1,9})\s*([<=>])\s*(\d{1,9})(?=\s|\\(?:relax|else|fi)(?![A-Za-z@]))/u.exec(after);
      if (!test) return;
      const order = Math.sign(Number(test[1]) - Number(test[3]));
      return { value: order === { "<": -1, "=": 0, ">": 1 }[test[2]!], length: test[0].length };
    }
    const value = this.doubtful.has(flag) ? undefined : this.flags.get(flag);
    return value === undefined ? undefined : { value, length: 0 };
  }
}

/** Spaces for every UTF-16 unit, so later offsets still match the source. */
const blank = (value: string) => value.replace(/[^\r\n]/g, " ");

/** One pass over the preamble feeds both the counter declarations and the body switches. */
export function numberingInput(preamble: string) {
  const text = new ActiveText(preamble);
  const active = text.read(preamble.slice(0, bodyStart(preamble)), true);
  text.startBody();
  return { preamble: active, read: (value: string) => text.read(value) };
}
