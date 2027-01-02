import { latexPackageInventory } from "../latexPackages";
import { latexScriptText } from "../latexFieldPieces";
import { latexMathGlyphs } from "../latexFrontMatter";
import { textSymbol } from "./tokens";
import { maskLatexSource } from "../latexSourceSyntax";
import {
  classNumbering,
  declaredClass,
  HEADING_LEVELS,
  type ClassNumbering,
  type NumberFormat,
} from "./inkCounterClasses";
import { numberingParts, UNREADABLE } from "./inkCounterSource";
import type { CounterChange } from "./inkCounterCommands";
import type { LatexVisualSetup } from "./model";

export { numberingInput } from "./inkCounterConditions";
export type { DisplayShorthands } from "./inkCounterSource";

const MAX_LABEL_LENGTH = 1024;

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

/** A number as its own heading or statement prints it, and as `\ref` does. */
interface PrintedNumber {
  readonly number: string | undefined;
  readonly reference: string | undefined;
}

/** A group that is open, and what it must restore. */
interface Scope {
  readonly of: string;
  /** The formats it replaced. */
  readonly formats: Map<string, NumberFormat | undefined>;
  /** The heading or equation count that resumes when this environment ends. */
  resumes?: { readonly name: string; readonly value: number | undefined };
}

/** Everything the two branches of a condition can leave different. */
interface CounterState {
  /** Each counter, or undefined where Visual lost count. */
  values: Map<string, number | undefined>;
  formats: Map<string, NumberFormat>;
  /** The counters whose step restarts each counter. */
  parents: Map<string, ReadonlySet<string>>;
  scopes: Scope[];
  appendix: boolean;
  /** An appendix that took its number from `\appendix` itself, so its `\section` takes none. */
  single: boolean;
  main: boolean;
  ownEquation: boolean;
}

const copyState = (state: CounterState): CounterState => ({
  ...state,
  values: new Map(state.values),
  formats: new Map(state.formats),
  parents: new Map(state.parents),
  scopes: state.scopes.map((scope) => ({ ...scope, formats: new Map(scope.formats) })),
});

/** What is certain after a condition: only what both ways through it agree on. */
function agreement(left: CounterState, right: CounterState): CounterState {
  const result = copyState(left);
  const names = new Set([...left.values.keys(), ...right.values.keys()]);
  for (const name of names) {
    const same = (key: "formats" | "values") => left[key].get(name) === right[key].get(name);
    if (!same("values")) result.values.set(name, undefined);
    const [one, two] = [left, right].map(({ parents }) => [...(parents.get(name) ?? [])]);
    const restarts = one!.length === two!.length && one!.every((parent) => two!.includes(parent));
    if (!same("formats") || !restarts) result.formats.set(name, UNREADABLE);
  }
  result.appendix ||= right.appendix;
  result.single ||= right.single;
  result.ownEquation ||= right.ownEquation;
  result.scopes.length = Math.min(left.scopes.length, right.scopes.length);
  return result;
}

/**
 * The document's heading, statement and equation counters, stepped and reset as LaTeX does.
 * A number Visual cannot follow is `undefined`. It is never guessed.
 */
export class DocumentCounters {
  private state: CounterState = {
    values: new Map(),
    formats: new Map(),
    parents: new Map(),
    scopes: [],
    appendix: false,
    single: false,
    main: true,
    ownEquation: false,
  };
  /** The conditions open here: where they began, and where each finished branch ended. */
  private readonly conditions: { readonly before: CounterState; readonly ends: CounterState[] }[] =
    [];
  private readonly numbering: ClassNumbering;
  /** Whether the document has chapters, which then carry the appendix letters. */
  readonly chapters: boolean;
  private readonly sharedStatements = new Map<string, string>();

  constructor(active: string, setup: LatexVisualSetup | undefined, chapterHeadings: boolean) {
    const source = maskLatexSource(active, { literals: true });
    const { name, options } = declaredClass(source);
    const numbering = classNumbering(name, options, chapterHeadings);
    this.numbering = numbering;
    this.chapters = numbering.chapters;
    const { values } = this.state;
    for (const name of [...HEADING_LEVELS.keys(), "equation"]) values.set(name, 0);
    values.set("secnumdepth", numbering.depth);
    if (numbering.matter === "all") values.set("maxsecnumdepth", numbering.depth);
    const levels = [...HEADING_LEVELS.keys()].slice(this.chapters ? 1 : 2);
    for (const [index, name] of levels.entries()) if (index) this.restart(name, levels[index - 1]!);
    this.setFormats(numbering.formats);
    if (numbering.equationWithin) this.restart("equation", numbering.equationWithin);
    const within = (parent: string) =>
      parent === "section" && "statementsection" in numbering.formats ? "statementsection" : parent;
    for (const declaration of setup?.declarations.environments.values() ?? []) {
      const { counter, within: parent } = declaration;
      if (declaration.kind !== "theorem" || !counter || values.has(counter)) continue;
      values.set(counter, 0);
      if (parent) this.restart(counter, parent);
      this.setFormats({
        [counter]: (parent ? `\\the${within(parent)}.` : "") + `\\arabic{${counter}}`,
      });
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
        (shared === "equation" || HEADING_LEVELS.has(shared!) ? shared : undefined);
      if (counter) this.sharedStatements.set(name!, counter);
    }
    // jheppub.sty sets \numberwithin{equation}{section}. An explicit
    // counter format in the paper takes precedence over this default.
    if (source.includes("jheppub") && latexPackageInventory(active).loaded.has("jheppub")) {
      this.restart("equation", "section");
      this.setFormats({ equation: "\\thesection.\\arabic{equation}" });
    }
    for (const part of numberingParts(active))
      if (part.kind === "change" && !part.change.grouped)
        // memoir's `\mainmatter` returns to the depth the preamble asked for.
        this.apply(part.change.kind === "depth" ? { ...part.change, lasting: true } : part.change);
    this.conditions.length = 0;
    this.state.scopes.length = 0;
  }

  /** Whether `\appendix` has been read. */
  get appendix(): boolean {
    return this.state.appendix;
  }

  private restart(name: string, parent: string) {
    const { parents } = this.state;
    parents.set(name, new Set(parents.get(name)).add(parent));
  }

  /** Gives counters a format, until the innermost group ends or for good. */
  private setFormats(formats: Readonly<Record<string, NumberFormat>> = {}, local = false) {
    const { scopes, formats: current } = this.state;
    const scope = local ? scopes.at(-1) : undefined;
    for (const [name, format] of Object.entries(formats)) {
      if (!local) for (const open of scopes) open.formats.delete(name);
      else if (scope && !scope.formats.has(name)) scope.formats.set(name, current.get(name));
      current.set(name, format);
    }
  }

  private closeScope(of: string) {
    const { scopes, formats, values } = this.state;
    const environment = of !== "{" && of !== "begingroup";
    const at = environment ? scopes.findLastIndex((scope) => scope.of === of) : scopes.length - 1;
    if (scopes[at]?.of !== of) return;
    for (const scope of scopes.splice(at).toReversed()) {
      for (const [name, format] of scope.formats)
        if (format === undefined) formats.delete(name);
        else formats.set(name, format);
      if (!scope.resumes) continue;
      values.set(scope.resumes.name, scope.resumes.value);
      if (scope.of === "appendices") this.state.appendix = false;
    }
  }

  private follow(at: "if" | "else" | "fi") {
    if (at === "if") {
      this.conditions.push({ before: copyState(this.state), ends: [] });
      return;
    }
    const condition = this.conditions.at(-1);
    if (!condition) return;
    condition.ends.push(this.state);
    if (at === "else") {
      this.state = copyState(condition.before);
      return;
    }
    this.conditions.pop();
    // Without an `\else` the condition may run nothing.
    if (condition.ends.length === 1) condition.ends.push(condition.before);
    this.state = condition.ends.reduce(agreement);
  }

  /** Follows one counter command. */
  apply(change: CounterChange) {
    const { values } = this.state;
    if (change.kind === "scope") {
      if (change.open) this.state.scopes.push({ of: change.of, formats: new Map() });
      else this.closeScope(change.of);
      return;
    }
    if (change.kind === "condition") return this.follow(change.at);
    if (change.kind === "depth") {
      const value = change.grouped ? undefined : change.value;
      values.set("secnumdepth", value);
      if (change.lasting && values.has("maxsecnumdepth")) values.set("maxsecnumdepth", value);
      return;
    }
    const { name } = change;
    if (change.kind === "new") {
      // A counter another reader already follows keeps what that reader knows of it.
      if (values.has(name) || change.grouped) return;
      values.set(name, 0);
      if (change.within) this.restart(name, change.within);
      if (!this.state.formats.has(name)) this.setFormats({ [name]: `\\arabic{${name}}` });
      return;
    }
    if (!values.has(name)) return;
    if (change.kind === "format" || change.kind === "within") {
      if (name === "equation") this.state.ownEquation = true;
      if (change.kind === "format") {
        this.setFormats({ [name]: change.value }, !change.global);
        return;
      }
      const { parent, prints, removes, style } = change;
      if (removes) {
        const rest = new Set(this.state.parents.get(name));
        rest.delete(parent);
        this.state.parents.set(name, rest);
      } else this.restart(name, parent);
      if (change.grouped) this.setFormats({ [name]: UNREADABLE });
      else if (prints)
        this.setFormats({ [name]: (removes ? "" : `\\the${parent}.`) + `${style}{${name}}` });
    } else if (change.grouped || change.kind === "uncertain") this.forget(name);
    else if (change.kind === "step") this.step(name);
    else {
      const given = change.from === undefined ? change.value : values.get(change.from);
      const before = change.kind === "add" ? values.get(name) : 0;
      values.set(name, given === undefined || before === undefined ? undefined : before + given);
    }
  }

  set(name: string, value: number) {
    this.state.values.set(name, value);
  }

  forget(name: string) {
    this.state.values.set(name, undefined);
  }

  startMatter(main: boolean) {
    this.state.main = main;
    if (this.numbering.matter === "all")
      this.state.values.set("secnumdepth", main ? this.state.values.get("maxsecnumdepth") : -10);
  }

  /** Follows `\appendix` or `\appendices`, and returns the number the command itself takes. */
  startAppendix(command: string, starred: boolean): string | undefined {
    const { values, formats, scopes } = this.state;
    this.state.appendix = true;
    const first = this.chapters ? "chapter" : "section";
    const { appendix, single } = this.numbering;
    // The `appendices` environment of appendix.sty and memoir gives the numbers back at its end.
    const scope = scopes.at(-1);
    const local = scope?.of === "appendices" && !single;
    if (local) scope.resumes = { name: first, value: values.get(first) };
    this.setFormats({ [first]: `\\Alph{${first}}` }, local);
    for (const name of this.chapters ? ["chapter", "section"] : ["section", "subsection"])
      this.set(name, 0);
    if (single && command === "appendix") {
      this.state.single = true;
      this.setFormats(single);
      this.step("section");
      return this.reference("section");
    }
    if (!appendix) return;
    const equation = formats.get("equation")!;
    this.setFormats(appendix.formats, local);
    if (appendix.equationWithin) this.restart("equation", appendix.equationWithin);
    if (appendix.restarts) this.set("equation", 0);
    if (starred && appendix.keepsOwn)
      this.setFormats({ section: "", equation: "A.\\arabic{equation}" }, local);
    if (appendix.keepsOwn && this.state.ownEquation) this.setFormats({ equation }, local);
  }

  private reset(parent: string, seen = new Set([parent])) {
    for (const [child, own] of this.state.parents) {
      if (!own.has(parent) || seen.has(child)) continue;
      seen.add(child);
      this.set(child, 0);
      this.reset(child, seen);
    }
  }

  /** AMS saves the parent number, then reuses the equation counter. Explicit
   * changes and statements sharing that counter must see the same value. */
  startSubequations(): string {
    const parent = this.step("equation");
    const { values, scopes } = this.state;
    const scope = scopes.at(-1);
    if (scope?.of !== "subequations") {
      this.forget("equation");
      return "";
    }
    const value = values.get("equation");
    scope.resumes = { name: "equation", value };
    values.set("parentequation", value);
    values.set("equation", 0);
    this.setFormats(
      {
        parentequation: parent ?? UNREADABLE,
        equation: "\\theparentequation\\alph{equation}",
      },
      true,
    );
    return parent ?? "";
  }

  /** Advances a counter and returns its printed value. */
  step(name: string): string | undefined {
    const { values } = this.state;
    const value = values.has(name) ? values.get(name) : 0;
    values.set(name, value === undefined ? undefined : value + 1);
    this.reset(name);
    return this.printed(name);
  }

  /** The numbers of a new unstarred heading, or undefined when it takes none. */
  stepHeading(command: string): PrintedNumber | undefined {
    const { values, main, single } = this.state;
    const depth = values.get("secnumdepth");
    if (depth === undefined) {
      this.forget(command);
      return { number: undefined, reference: undefined };
    }
    // `\part` stands beside `\section` in a class without chapters.
    const level = command === "part" && !this.chapters ? 0 : HEADING_LEVELS.get(command)!;
    if (level > depth) return;
    if (single && command === "section") return;
    if (!main && command === "chapter") {
      if (this.numbering.matter === "chapters") return;
      // amsbook numbers these chapters. Another class may do either.
      if (this.numbering.matter !== "none") this.forget("chapter");
    }
    const number = this.step(command);
    const own = this.numbering.headings[command];
    return {
      number: own === undefined ? number : this.print(own),
      reference: this.reference(command),
    };
  }

  /** Advances the counter of a statement environment. */
  stepStatement(env: string, setup: LatexVisualSetup | undefined): string | undefined {
    const counter =
      this.sharedStatements.get(env) ?? setup?.declarations.environments.get(env)?.counter;
    return counter ? this.step(counter) : undefined;
  }

  value(name: string): number | undefined {
    return this.state.values.get(name);
  }

  /** What `\ref` prints for the counter. */
  reference(name: string): string | undefined {
    const prefix = this.print(this.numbering.prefixes[name] ?? "");
    const number = this.printed(name);
    return prefix === undefined || number === undefined ? undefined : (prefix + number).trim();
  }

  /** A tag can refer to an earlier label. Use its printed text once, without
   * reparsing escapes or letting a chain of references grow without bound. */
  tagText(source: string, numberFor?: (key: string) => string | undefined) {
    if (source.length > MAX_LABEL_LENGTH) return;
    const text = source.trim().replace(/\\[$\\]|\$([^$]*)\$/gu, (whole, math: string | undefined) =>
      math === undefined
        ? whole
        : latexMathGlyphs(math)
            .replace(/'/gu, "′")
            .replace(
              /([_^])\s*(?:\{([^{}]*)\}|([^\s{}\\]))/gu,
              (script, op: string, group: string | undefined, one: string) =>
                latexScriptText(group ?? one, op === "^") ?? script,
            ),
    );
    return this.print(text, { parts: 64 }, numberFor);
  }

  private printed(name: string, budget = { parts: 64 }): string | undefined {
    const format = this.state.formats.get(name);
    const written =
      typeof format === "function"
        ? format({ value: (counter) => this.value(counter), main: this.state.main })
        : format;
    return written === undefined ? undefined : this.print(written, budget);
  }

  /**
   * The text a counter format prints. Formats can name each other, or themselves, so all the
   * formats behind one number share a budget.
   */
  private print(
    format: string,
    budget = { parts: 64 },
    numberFor?: (key: string) => string | undefined,
  ): string | undefined {
    const counter =
      /\\the([A-Za-z]+)|\\@?(arabic|[Aa]lph|[Rr]oman)(?:\s*\{\s*([A-Za-z]+)\s*\}|\\c@([A-Za-z]+))/uy;
    const literal =
      /((?:(?![$^~])[\p{L}\p{M}\p{N}\p{S}.,:;()[\]/*'’′†‡–—+ -])+)|\\([_%#&${}])|(~|\\ )|(\\,)|[{}]|\\(?:protect|relax|noindent|unskip|(?:text|math)?(?:rm|bf|it|sf|tt|up)|text|textsc|textnormal|normalfont|(?:rm|bf|sf|tt)(?:family|series)|(?:it|up)shape|mbox)(?![A-Za-z@])/uy;
    let text = "";
    for (let at = 0; at < format.length;) {
      if (!budget.parts-- || text.length > MAX_LABEL_LENGTH) return;
      counter.lastIndex = at;
      const match = counter.exec(format);
      if (!match) {
        literal.lastIndex = at;
        const part = literal.exec(format);
        if (part) {
          text += part[1] ?? part[2] ?? (part[3] ? " " : part[4] ? "\u2009" : "");
          at = literal.lastIndex;
          continue;
        }
        const tail = format.slice(at);
        const ref = numberFor && /^\\ref\*?\s*\{([^{}\\]+)\}/u.exec(tail);
        if (ref) {
          const value = numberFor(ref[1]!);
          if (!value) return;
          text += value;
          at += ref[0].length;
          continue;
        }
        const symbol = textSymbol(tail);
        if (!symbol) return;
        text += symbol.text;
        at += symbol.source.length;
        continue;
      }
      at = counter.lastIndex;
      if (match[1]) {
        const parent = this.printed(match[1], budget);
        if (parent === undefined) return;
        text += parent;
      } else if (match[2]) {
        const value = this.value(match[3] ?? match[4]!);
        if (value === undefined) return;
        if (match[2] === "arabic") text += value;
        else {
          const alphabetic = /lph/u.test(match[2]);
          if (value < 0 || value > (alphabetic ? 26 : 3999)) return;
          // LaTeX prints nothing for zero.
          const upper = !value ? "" : alphabetic ? String.fromCharCode(64 + value) : roman(value);
          text += /^[AR]/u.test(match[2]) ? upper : upper.toLowerCase();
        }
      }
    }
    return text.length <= MAX_LABEL_LENGTH ? text : undefined;
  }
}
