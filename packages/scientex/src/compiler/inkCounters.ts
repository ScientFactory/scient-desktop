import {
  latexSourceArgument,
  latexSourceCommands,
  latexWithoutComments,
  maskLatexSource,
} from "../latexSourceSyntax";
import { latexPackageInventory } from "../latexPackages";
import type { LatexVisualSetup } from "./model";

const HEADINGS = ["chapter", "section", "subsection", "subsubsection"];
/** Classes that print a section as `chapter.section` and an equation as `chapter.equation`. */
const CHAPTER_CLASSES = new Set(["book", "report", "memoir", "scrbook", "scrreprt"]);
/** Classes whose `\frontmatter` and `\backmatter` leave `\chapter` unnumbered. */
const MATTER_CLASSES = new Set(["book", "memoir", "scrbook"]);

const CLASS_EQUATION = "chapter.equation";

type CounterChange = {
  /** Written inside a brace group: a format ends with it, and a count is not followed. */
  readonly grouped: boolean;
} & (
  | { readonly kind: "set" | "add"; readonly name: string; readonly value: number | undefined }
  | {
      readonly kind: "format";
      readonly name: string;
      readonly value: string;
      /** Written inside an environment, which restores the old format at its end. */
      readonly local: boolean;
    }
  | {
      readonly kind: "within";
      readonly name: string;
      readonly value: string | undefined;
      readonly prints: boolean;
    }
);

/** The counter commands of a source, outside every definition body, in order. */
function counterChanges(value: string): CounterChange[] {
  if (!/counter|\\the|number|reset/u.test(value)) return [];
  const source = latexWithoutComments(value);
  const result: CounterChange[] = [];
  const token =
    /\\((?:re)?newenvironment\*?|AtBeginDocument|(?:re)?newcommand\*?|providecommand\*?|def|gdef|(?:set|addto|step|refstep)counter|numberwithin|counterwith(?:in|out)\*?|@addtoreset)(?![A-Za-z@])|\\(begin|end)(?![A-Za-z@])|\\[^]|[{}]/gu;
  let depth = 0;
  let environments = 0;
  for (let match; (match = token.exec(source));) {
    if (match[0] === "{") depth++;
    else if (match[0] === "}") depth--;
    else if (match[2]) environments += match[2] === "begin" ? 1 : -1;
    const command = match[1];
    if (!command) continue;
    const grouped = depth > 0;
    if (command === "AtBeginDocument") {
      const body = latexSourceArgument(source, token.lastIndex);
      if (!body) continue;
      result.push(...counterChanges(body.value));
      token.lastIndex = body.end;
      continue;
    }
    if (command.includes("newenvironment")) {
      const head = /^\s*\{[^{}]*\}[^{}]*/u.exec(source.slice(token.lastIndex));
      const begin = head && latexSourceArgument(source, token.lastIndex + head[0].length);
      const end = begin && latexSourceArgument(source, begin.end);
      if (end) token.lastIndex = end.end;
      continue;
    }
    if (/command|def/u.test(command)) {
      const name = /^\s*(?:\{\s*\\([A-Za-z@]+)\s*\}|\\([A-Za-z@]+))[^{}\\]*(?=\{)/u.exec(
        source.slice(token.lastIndex),
      );
      const body = name && latexSourceArgument(source, token.lastIndex + name[0].length);
      if (!body) continue;
      token.lastIndex = body.end;
      const counter = /^the([A-Za-z]+)$/u.exec(name[1] ?? name[2]!)?.[1];
      if (!counter) continue;
      result.push({
        kind: "format",
        name: counter,
        value: body.value.replace(/\s/gu, ""),
        local: grouped || environments > 0,
        grouped,
      });
      continue;
    }
    const name = latexSourceArgument(source, token.lastIndex);
    if (!name) continue;
    const counter = name.value.trim();
    token.lastIndex = name.end;
    if (command.endsWith("stepcounter")) {
      result.push({ kind: "add", name: counter, value: 1, grouped });
      continue;
    }
    const argument = latexSourceArgument(source, name.end);
    if (!argument) continue;
    token.lastIndex = argument.end;
    const text = argument.value.trim();
    if (command === "setcounter" || command === "addtocounter")
      result.push({
        kind: command === "setcounter" ? "set" : "add",
        name: counter,
        value: /^[+-]?\d{1,9}$/u.test(text) ? Number(text) : undefined,
        grouped,
      });
    else
      result.push({
        kind: "within",
        name: counter,
        value: command.startsWith("counterwithout") ? undefined : text,
        prints: command !== "@addtoreset" && !command.endsWith("*"),
        grouped,
      });
  }
  return result;
}

function roman(value: number): string {
  let rest = value;
  let text = "";
  for (const [amount, letters] of [
    [1000, "M"],
    [900, "CM"],
    [500, "D"],
    [400, "CD"],
    [100, "C"],
    [90, "XC"],
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ] as const)
    for (; rest >= amount; rest -= amount) text += letters;
  return text;
}

/**
 * The document's heading, statement and equation counters, stepped and reset as LaTeX does.
 * A number Visual cannot follow is `undefined`. It is never guessed.
 */
export class DocumentCounters {
  private readonly values = new Map<string, number>();
  private readonly unknown = new Set<string>();
  private readonly formats = new Map<string, string>();
  private readonly parents = new Map<string, string>();
  private readonly documentClass: string;
  /** Whether the document has chapters, which then carry the appendix letters. */
  readonly chapters: boolean;
  private readonly sharedStatements = new Map<string, string>();
  /** Counters the block being read prints in a format of its own. */
  private readonly reformatted = new Set<string>();
  private unnumberedMatter = false;
  appendix = false;

  constructor(preamble: string, setup: LatexVisualSetup | undefined, chapterHeadings: boolean) {
    const source = latexWithoutComments(preamble);
    this.documentClass =
      /\\documentclass\s*(?:\[[^\]]*\])?\s*\{([^{}]*)\}/u.exec(source)?.[1]?.trim() ?? "";
    const prefixed = CHAPTER_CLASSES.has(this.documentClass);
    this.chapters = prefixed || chapterHeadings;
    for (const name of [...HEADINGS, "equation"]) this.values.set(name, 0);
    if (this.chapters) this.parents.set("section", "chapter");
    this.parents.set("subsection", "section").set("subsubsection", "subsection");
    this.formats
      .set("chapter", "\\arabic{chapter}")
      .set("section", (prefixed ? "\\thechapter." : "") + "\\arabic{section}")
      .set("subsection", "\\thesection.\\arabic{subsection}")
      .set("subsubsection", "\\thesubsection.\\arabic{subsubsection}")
      .set("equation", prefixed ? CLASS_EQUATION : "\\arabic{equation}");
    if (prefixed) {
      this.parents.set("equation", "chapter");
      // These classes leave subsubsections unnumbered unless the document asks.
      if (this.documentClass !== "memoir") this.values.set("secnumdepth", 2);
    }
    for (const declaration of setup?.declarations.environments.values() ?? []) {
      const { counter, within } = declaration;
      if (declaration.kind !== "theorem" || !counter || this.values.has(counter)) continue;
      this.values.set(counter, 0);
      if (within) this.parents.set(counter, within);
      this.formats.set(counter, (within ? `\\the${within}.` : "") + `\\arabic{${counter}}`);
    }
    // `\newaliascnt{lemma}{theorem}` gives one counter a second name.
    const aliases = new Map<string, string>();
    for (const [, name, target] of source.matchAll(
      /\\newaliascnt\s*\{([A-Za-z]+)\}\s*\{([A-Za-z]+)\}/gu,
    ))
      aliases.set(name!, aliases.get(target!) ?? target!);
    // `\newtheorem{thm}[equation]{Theorem}` numbers theorems and equations in one sequence.
    for (const [, name, shared] of source.matchAll(
      /\\newtheorem\s*\{([A-Za-z]+\*?)\}\s*\[([A-Za-z]+)\]/gu,
    )) {
      const counter =
        aliases.get(shared!) ??
        this.sharedStatements.get(shared!) ??
        (shared === "equation" && shared);
      if (counter) this.sharedStatements.set(name!, counter);
    }
    // jheppub.sty sets \numberwithin{equation}{section}. An explicit
    // counter format in the paper takes precedence over this default.
    if (source.includes("jheppub") && latexPackageInventory(preamble).loaded.has("jheppub")) {
      this.parents.set("equation", "section");
      this.formats.set("equation", "\\thesection.\\arabic{equation}");
    }
    for (const change of counterChanges(source)) if (!change.grouped) this.apply(change);
  }

  private apply(change: CounterChange) {
    const { name } = change;
    if (change.kind === "format") {
      if (!this.values.has(name)) return;
      if (change.local) this.reformatted.add(name);
      else this.formats.set(name, change.value);
    } else if (change.kind === "within") {
      if (!this.values.has(name)) return;
      if (change.value) this.parents.set(name, change.value);
      else this.parents.delete(name);
      if (change.prints)
        this.formats.set(name, (change.value ? `\\the${change.value}.` : "") + `\\arabic{${name}}`);
    } else if (this.values.has(name) || name === "secnumdepth") {
      const value = change.value;
      if (value === undefined) this.unknown.add(name);
      else if (change.kind === "add") this.values.set(name, (this.values.get(name) ?? 0) + value);
      else this.set(name, value);
    }
  }

  set(name: string, value: number) {
    this.values.set(name, value);
    this.unknown.delete(name);
  }

  forget(name: string) {
    this.unknown.add(name);
  }

  /** Counter commands written in the body. `mixed` when the block also prints numbers of its own. */
  read(source: string, mixed: boolean) {
    this.reformatted.clear();
    for (const match of source.includes("matter")
      ? latexWithoutComments(source).matchAll(/\\(front|main|back)matter(?![A-Za-z@])/gu)
      : [])
      this.unnumberedMatter = match[1] !== "main";
    for (const change of counterChanges(source))
      // The change stands somewhere between those numbers, so neither side is certain.
      if ((mixed || change.grouped) && (change.kind === "set" || change.kind === "add"))
        this.forget(change.name);
      else this.apply(change);
  }

  startAppendix() {
    this.appendix = true;
    const first = this.chapters ? "chapter" : "section";
    this.formats.set(first, `\\Alph{${first}}`);
    for (const name of this.chapters ? ["chapter", "section"] : ["section", "subsection"])
      this.set(name, 0);
  }

  private reset(parent: string, seen = new Set([parent])) {
    for (const [child, own] of this.parents) {
      if (own !== parent || seen.has(child)) continue;
      seen.add(child);
      this.set(child, 0);
      this.reset(child, seen);
    }
  }

  /** Advances a counter and returns its printed value. */
  step(name: string): string | undefined {
    this.values.set(name, (this.values.get(name) ?? 0) + 1);
    this.reset(name);
    return this.printed(name);
  }

  /** The printed number of a new unstarred heading. */
  stepHeading(command: string): string | undefined {
    const level = HEADINGS.indexOf(command);
    if (level < 0 || this.unknown.has("secnumdepth")) return;
    if (level > (this.values.get("secnumdepth") ?? 3)) return;
    if (this.unnumberedMatter) {
      if (this.documentClass === "memoir") return;
      if (!level && MATTER_CLASSES.has(this.documentClass)) return;
      // amsbook numbers these chapters. Another class may do either.
      if (!level && this.documentClass !== "amsbook") this.forget("chapter");
    }
    return this.step(command);
  }

  /** Advances the counter of a statement environment. */
  stepStatement(env: string, setup: LatexVisualSetup | undefined): string | undefined {
    const counter =
      this.sharedStatements.get(env) ?? setup?.declarations.environments.get(env)?.counter;
    return counter ? this.step(counter) : undefined;
  }

  value(name: string): number | undefined {
    return this.unknown.has(name) ? undefined : this.values.get(name);
  }

  printed(name: string, depth = 0): string | undefined {
    const format = this.formats.get(name);
    if (format === undefined || depth > 8 || this.reformatted.has(name)) return;
    // The classes drop the chapter from an equation's number before the first chapter.
    if (format === CLASS_EQUATION) {
      const value = this.value(name);
      const chapter = this.value("chapter");
      if (value === undefined || chapter === undefined) return;
      if (!chapter) return String(value);
      const prefix = this.printed("chapter", depth + 1);
      return prefix && `${prefix}.${value}`;
    }
    const part =
      /\\the([A-Za-z]+)|\\@?(arabic|[Aa]lph|[Rr]oman)(?:\{([A-Za-z]+)\}|\\c@([A-Za-z]+))|([A-Za-z0-9.,:;()/-]+)|\{\}/uy;
    let text = "";
    for (let at = 0; at < format.length; at = part.lastIndex) {
      part.lastIndex = at;
      const match = part.exec(format);
      if (!match) return;
      if (match[1]) {
        const parent = this.printed(match[1], depth + 1);
        if (parent === undefined) return;
        text += parent;
      } else if (match[2]) {
        const value = this.value(match[3] ?? match[4]!);
        if (value === undefined) return;
        if (match[2] === "arabic") text += value;
        else {
          if (value < 1 || (/lph/u.test(match[2]) && value > 26)) return;
          const upper = /lph/u.test(match[2]) ? String.fromCharCode(64 + value) : roman(value);
          text += /^[AR]/u.test(match[2]) ? upper : upper.toLowerCase();
        }
      } else text += match[5] ?? "";
    }
    return text;
  }
}

export interface NumberedDisplay {
  readonly env: string;
  /** What stands between the delimiters, with comments blanked. */
  readonly body: string;
}

export interface DisplayShorthands {
  readonly open: ReadonlyMap<string, string>;
  readonly close: ReadonlyMap<string, string>;
  /** Commands and environments that hold a numbered display Visual does not count. */
  readonly hidden: ReadonlySet<string>;
  /** Commands that end a row or leave it unnumbered, such as `\nn` for `\nonumber`. */
  readonly rows: ReadonlyMap<string, string>;
}

const NUMBERED = "equation|align|alignat|flalign|eqnarray|gather|multline|dmath|subequations";

/**
 * The numbered displays of a source in order, in full or with an author's own `\be … \ee`.
 * Null when one cannot be told apart, so no later number is certain.
 */
export function numberedDisplaysOf(
  value: string,
  shorthands: DisplayShorthands,
): NumberedDisplay[] | null {
  const source = maskLatexSource(value, { literals: true });
  const result: NumberedDisplay[] = [];
  const token = /\\(?:begin\s*\{([A-Za-z]+\*?)\}|([A-Za-z]+)|[^])/gu;
  const numbered = new RegExp(`^(?:${NUMBERED})$`, "u");
  for (let match; (match = token.exec(source));) {
    const name = match[1] ?? match[2];
    if (!name) continue;
    if (shorthands.hidden.has((match[1] ? "{" : "\\") + name)) return null;
    const own = match[1] ? undefined : shorthands.open.get(name);
    const env = own ?? (match[1] && numbered.test(name) ? name : undefined);
    if (!env) continue;
    const from = token.lastIndex;
    let end: RegExpExecArray | null = null;
    if (own) {
      const command = /\\(?:([A-Za-z]+)|[^])/gu;
      command.lastIndex = from;
      for (let close; (close = command.exec(source));)
        if (close[1] && shorthands.close.get(close[1]) === env) {
          end = close;
          break;
        }
    } else {
      const close = new RegExp(`\\\\end\\s*\\{${env}\\}`, "gu");
      close.lastIndex = from;
      end = close.exec(source);
    }
    if (!end) return null;
    token.lastIndex = end.index + end[0].length;
    if (!numbered.test(env)) continue;
    const body = source.slice(from, end.index);
    result.push({
      env,
      body: shorthands.rows.size
        ? body.replace(
            /\\(?:([A-Za-z]+)|[^])/gu,
            (command, name) => shorthands.rows.get(name) ?? command,
          )
        : body,
    });
  }
  return result;
}

/** The rows LaTeX numbers on their own. Row breaks inside `cases` or a matrix are not rows. */
export function numberedRows({ env, body }: NumberedDisplay): string[] {
  if (!/^(?:align|alignat|flalign|eqnarray|gather)$/u.test(env)) return [body];
  const rows: string[] = [];
  let depth = 0;
  let from = 0;
  for (const match of body.matchAll(/\\begin\s*\{|\\end\s*\{|\\[^]|[{}]/gu)) {
    const token = match[0];
    // The brace of `\begin{` and `\end{` is balanced by the one after the name.
    if (token.startsWith("\\begin")) depth += 2;
    else if (token === "{") depth++;
    else if (token === "}") depth--;
    else if (!token.startsWith("\\end") && token === "\\\\" && !depth) {
      rows.push(body.slice(from, match.index));
      from = match.index + 2;
    }
  }
  rows.push(body.slice(from));
  return rows;
}

/** The unstarred headings written in a source that is not itself a heading Visual reads. */
export function headingsOf(value: string): { command: string; at: number; label?: string }[] {
  if (!/\\(?:chapter|(?:sub){0,2}section)(?![A-Za-z])/u.test(value)) return [];
  const source = maskLatexSource(value, { literals: true });
  const result: { command: string; at: number; label?: string }[] = [];
  // A heading in a macro definition, example or another heading's title
  // is not a separate section. Only count top-level control words.
  for (const { name, depth, from, to } of latexSourceCommands(source)) {
    if (depth || !HEADINGS.includes(name)) continue;
    const short = latexSourceArgument(source, to, "[", "]");
    const title = latexSourceArgument(source, short?.end ?? to);
    if (!title) continue;
    const label = /^\s*\\label\{([^{}\\%\s]+)\}/u.exec(source.slice(title.end))?.[1];
    result.push({ command: name, at: from, ...(label ? { label } : {}) });
  }
  return result;
}
