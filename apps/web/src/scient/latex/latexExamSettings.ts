import { type LatexOwnText, latexConditionalHere, latexOwnTextOf } from "./latexOwnText";
import { latexSourceArgument } from "./latexSourceSyntax";

/**
 * The exam class's answer, point and label settings, read once in source order. Each holds from
 * where it stands to the end of its group (question formats past it); one in a conditional or a
 * definition leaves what it changes unknown from there. Nothing here runs TeX.
 */
export interface LatexExamSettings {
  /** Solutions print: true or false when proved, null when unknown. */
  readonly answers: boolean | null;
  /** Points print some other way than the class's default; Visual shows them as written. */
  readonly pointsAsWritten: boolean;
  /**
   * The label and format changes read so far, in source order, as preamble text: each list
   * reads its labels from what stands here when it opens. A change TeX may not run where it
   * stands is kept inside a condition, so what it could change reads as unknown. Null when
   * the class's own labels are unknown.
   */
  readonly labels: string | null;
  /** The changes in `labels` that hold past the end of the group they stand in (`\qformat`). */
  readonly globals?: string;
  /** Commands whose definitions change whether answers print. */
  readonly answerMacros: readonly string[];
  /**
   * The branches the text read so far opened and has not closed, outermost first: null for a
   * conditional TeX may or may not run, true or false for a known flag's branch it runs or
   * skips. What follows one that is not true is not proved.
   */
  readonly openBranches?: readonly (boolean | null)[];
  /**
   * The `\newif` flags read so far and their values where the text stands: false from the
   * declaration, then what each plain `\footrue` or `\foofalse` sets; null once a change may
   * or may not have run. A test of a known flag runs one branch and skips the other.
   */
  readonly flags?: Readonly<Record<string, boolean | null>>;
}

/** Where a position stands: in a branch TeX skips, in a conditional it may or may not run, or
 * in a group only (it runs, and a local change ends with the group); null at the top level. */
type Place = "skipped" | "conditional" | "group" | null;

const ANSWER_SWITCH = /\\(no)?printanswers(true|false)?(?![A-Za-z@])/gu;

/** Commands that change how points print. */
const LATEX_EXAM_POINT_FORMATS =
  /\\(?:pointname|bonuspointname|pointpoints|bonuspointpoints|pointformat|bonuspointformat|bracketedpoints|boxedpoints|pointsinmargin|pointsinleftmargin|pointsinrightmargin|pointsdroppedatright|marksnotpoints|qformat|bonusqformat|marginpointname|marginbonuspointname|setpointsinmargin)(?![A-Za-z@])/u;

// The names whose definitions decide what a list prints as its label: the label and counter
// macros, the hooks the lists run, and the class's own label formats.
const LABEL_NAMES =
  "(?:question|part|subpart|subsubpart|choice|checkbox)(?:label|s?hook)|the(?:question|partno|subpart|subsubpart|choice)|checkboxchar|CorrectChoiceEmphasis|(?:no)?(?:bonus)?qformat";

// A change to a label: a definition of one of those names, or a call of a format command.
const LABEL_CHANGE = new RegExp(
  String.raw`\\(?:(?:renew|provide|new)command\*?|DeclareRobustCommand\*?|([gx])?def|edef|let)\s*\{?\s*\\(?:${LABEL_NAMES})(?![A-Za-z@])|\\((?:no)?(?:bonus)?qformat|checkboxchar|CorrectChoiceEmphasis)(?![A-Za-z@])`,
  "gu",
);

const DEFINITION =
  /\\(?:(?:renew|provide|new)command\*?|DeclareRobustCommand\*?|[gex]?def)\s*\{?\s*\\([A-Za-z@]+)\s*\}?/gu;

/**
 * Whether a position in `masked` is one TeX does not certainly run where it stands, or runs
 * only inside a group.
 */
export function latexExamNested(masked: string): (index: number) => boolean {
  const { where } = nestedRanges(
    masked,
    [],
    {},
    latexOwnTextOf(() => masked),
  );
  return (index) => where(index) !== null;
}

/**
 * Where each position stands, read in one pass, with the branches open and the flags in force
 * where `masked` starts; the branches still open at the end, and the flags then. `own` is the
 * document's own text: which names are conditionals, and which flags TeX has declared before
 * this text. A test of a flag declared only here or later is not proved: it may not run.
 */
function nestedRanges(
  masked: string,
  openBranches: readonly (boolean | null)[],
  flags: Readonly<Record<string, boolean | null>>,
  own: LatexOwnText,
): {
  where: (index: number) => Place;
  open: readonly (boolean | null)[];
  flags: Readonly<Record<string, boolean | null>>;
} {
  const spans: Array<{ from: number; to: number; place: Exclude<Place, null> }> = [];
  const tokens = /\\([A-Za-z@]+|[^])|[{}]/gu;
  // Each open level: a group, a conditional TeX may or may not run, or a test of a known flag
  // (`runs`: whether TeX runs the branch read now); and where it, or its branch, opened.
  type Level = { kind: "group" | "conditional" | "flag"; from: number; runs?: boolean };
  const levels: Level[] = openBranches.map((runs) =>
    runs === null ? { kind: "conditional", from: 0 } : { kind: "flag", from: 0, runs },
  );
  const values: Record<string, boolean | null> = { ...flags };
  const tracked = trackedFlags(own);
  // A flag's value is used only where TeX has declared it before this text.
  const before = declaredBefore(own);
  const close = (level: Level, to: number) => {
    if (level.kind === "group") spans.push({ from: level.from, to, place: "group" });
    else if (level.kind === "conditional")
      spans.push({ from: level.from, to, place: "conditional" });
    else if (!level.runs) spans.push({ from: level.from, to, place: "skipped" });
  };
  let unlessEnd: number | undefined;
  let token: RegExpExecArray | null;
  while ((token = tokens.exec(masked))) {
    const name = token[1] ?? "";
    const after = token.index + token[0].length;
    // Only the immediately following test is negated. Comments are already masked.
    const negated = unlessEnd !== undefined && !masked.slice(unlessEnd, token.index).trim();
    unlessEnd = name === "unless" ? after : undefined;
    const flag = /^if([A-Za-z@]+)$/u.exec(name)?.[1];
    const set = /^([A-Za-z@]+)(true|false)$/u.exec(name);
    if (token[0] === "{" || ["begin", "begingroup", "bgroup"].includes(name))
      levels.push({ kind: "group", from: token.index });
    else if (token[0] === "}" || ["end", "endgroup", "egroup", "fi"].includes(name)) {
      const level = levels.pop();
      if (level) close(level, after);
    } else if (name === "else" && levels.at(-1)?.kind === "flag") {
      const level = levels.pop()!;
      close(level, token.index);
      levels.push({ kind: "flag", from: token.index, runs: !level.runs });
    } else if (name === "newif") {
      // `\newif\iffoo` declares a conditional, false; it opens none.
      const flagName = /\s*\\if([A-Za-z@]+)/uy;
      flagName.lastIndex = after;
      const declared = flagName.exec(masked);
      if (declared) {
        tokens.lastIndex = flagName.lastIndex;
        if (tracked.has(declared[1]!)) values[declared[1]!] = everywhere(levels) ? false : null;
      }
    } else if (set && (set[1] as string) in values) {
      // Only a plain change where TeX certainly runs it holds as read.
      if (!levels.some((level) => level.kind === "flag" && !level.runs)) {
        const global = /\\global\s*$/u.test(
          masked.slice(Math.max(0, token.index - 32), token.index),
        );
        values[set[1]!] = everywhere(levels) && !global ? set[2] === "true" : null;
      }
    } else if (flag !== undefined && typeof values[flag] === "boolean" && before.has(flag))
      levels.push({
        kind: "flag",
        from: token.index,
        runs: negated ? !values[flag] : values[flag],
      });
    else if (latexConditionalHere(name, masked, after, own) !== false)
      levels.push({ kind: "conditional", from: token.index });
  }
  for (const level of levels) close(level, masked.length);
  return {
    where: (index) => {
      let found: Place = null;
      for (const span of spans)
        if (index >= span.from && index < span.to) {
          if (span.place === "skipped") return "skipped";
          if (span.place === "conditional") found = "conditional";
          else found ??= "group";
        }
      return found;
    },
    open: levels.flatMap((level) =>
      level.kind === "group" ? [] : [level.kind === "flag" ? !!level.runs : null],
    ),
    flags: values,
  };
}

/** Whether a change read with these levels open holds past them: none is a group or an
 * unknown conditional. */
function everywhere(levels: ReadonlyArray<{ kind: string }>): boolean {
  return levels.every((level) => level.kind === "flag");
}

let beforeCache: { text: string; names: ReadonlySet<string> } | null = null;

/** The `\newif` flags TeX has declared before the text `own` is cut at. */
function declaredBefore(own: LatexOwnText): ReadonlySet<string> {
  const text = own.before();
  if (beforeCache?.text !== text)
    beforeCache = {
      text,
      names: new Set([...text.matchAll(/\\newif\s*\\if([A-Za-z@]+)/gu)].map((match) => match[1]!)),
    };
  return beforeCache.names;
}

let trackedCache: { text: string; names: ReadonlySet<string> } | null = null;

/**
 * The `\newif` flags whose value Visual follows: the document sets each only by name, never in
 * a definition (where it counts wherever the definition is used), and never redefines it.
 */
function trackedFlags(own: LatexOwnText): ReadonlySet<string> {
  const text = own.all();
  if (trackedCache?.text === text) return trackedCache.names;
  const names = new Set<string>();
  for (const declared of text.matchAll(/\\newif\s*\\if([A-Za-z@]+)/gu)) names.add(declared[1]!);
  for (const body of definitions(text)) {
    for (const name of names) {
      const sets = new RegExp(`\\\\${name}(?:true|false)(?![A-Za-z@])`, "u");
      if (sets.test(text.slice(body.from, body.to))) names.delete(name);
    }
    if (/^if/u.test(body.name)) names.delete(body.name.slice(2));
    const flag = /^([A-Za-z@]+)(?:true|false)$/u.exec(body.name)?.[1];
    if (flag) names.delete(flag);
  }
  for (const name of names)
    if (
      new RegExp(`\\\\let\\s*\\\\(?:if${name}|${name}(?:true|false))(?![A-Za-z@])`, "u").test(text)
    )
      names.delete(name);
  trackedCache = { text, names };
  return names;
}

/**
 * The label changes in `masked`, in order, as text a list's labels are read from: each as
 * written, or inside a condition where TeX may not run it. `globals` holds the ones that hold
 * past their group.
 */
function labelChanges(
  masked: string,
  where: (index: number) => Place,
  bodies: ReadonlyArray<{ from: number; to: number }>,
): { all: string; globals: string } {
  let all = "";
  let globals = "";
  const pattern = new RegExp(LABEL_CHANGE.source, "gu");
  for (let match; (match = pattern.exec(masked));) {
    let end = match.index + match[0].length;
    if (match[2] === undefined) {
      // A definition: its parameters, then its replacement text (none for `\let`).
      end += /^\s*\}?\s*(?:\[[^\]]*\]\s*){0,2}(?:#\d)*\s*/u.exec(masked.slice(end))![0].length;
      const body = /\\let\b/u.test(match[0]) ? null : latexSourceArgument(masked, end);
      if (body) end = body.end;
    } else if (!/^no/u.test(match[2])) {
      const argument = latexSourceArgument(
        masked,
        end + /^\s*/u.exec(masked.slice(end))![0].length,
      );
      if (argument) end = argument.end;
    }
    pattern.lastIndex = end;
    const written = masked.slice(match.index, end);
    // The class's question formats and `\gdef` are global; other definitions end with the group.
    const global =
      /qformat$/u.test(match[2] ?? "") ||
      !!match[1] ||
      /\\global\s*$/u.test(masked.slice(Math.max(0, match.index - 32), match.index));
    const place = where(match.index);
    if (place === "skipped") continue;
    // A change in a definition counts where the definition is used; one in a conditional may
    // not run: what it changes is unknown from here. In a group, a local change ends with it.
    const unsure =
      place === "conditional" ||
      bodies.some((body) => match.index >= body.from && match.index < body.to);
    if (!unsure && place === "group" && !global) continue;
    const statement = unsure ? `\\iftrue${written}\\fi` : written;
    all += `${statement}\n`;
    if (global) globals += `${statement}\n`;
  }
  return { all, globals };
}

/** The definitions in `masked`: the name, and the range of its replacement text. */
function definitions(masked: string): Array<{ name: string; from: number; to: number }> {
  const found: Array<{ name: string; from: number; to: number }> = [];
  for (const match of masked.matchAll(DEFINITION)) {
    let at = match.index + match[0].length;
    // Parameters: `[n][default]` for `\newcommand`, `#1#2` for `\def`.
    at += /^(?:\s*\[[^\]]*\]){0,2}|^(?:#\d)*/u.exec(masked.slice(at))![0].length;
    at += /^\s*/u.exec(masked.slice(at))![0].length;
    const body = latexSourceArgument(masked, at);
    if (body) found.push({ name: match[1]!, from: at, to: body.end });
  }
  return found;
}

/**
 * The settings after `masked` (TeX text with literals and comments blanked) runs from `start`.
 * Text that is read as data or a group of its own must not be passed in.
 */
export function latexExamSettingsAfter(
  masked: string,
  start: LatexExamSettings,
  own: LatexOwnText = latexOwnTextOf(() => masked),
): LatexExamSettings {
  const nested = nestedRanges(masked, start.openBranches ?? [], start.flags ?? {}, own);
  const bodies = definitions(masked);
  const macros = new Set(start.answerMacros);
  for (const body of bodies)
    if (new RegExp(ANSWER_SWITCH.source, "u").test(masked.slice(body.from, body.to)))
      macros.add(body.name);
  const events: Array<{ index: number; answers: boolean | null }> = [];
  for (const toggle of masked.matchAll(ANSWER_SWITCH)) {
    // One in a definition counts where the definition is used.
    if (bodies.some((body) => toggle.index >= body.from && toggle.index < body.to)) continue;
    // In a group, a switch ends with it; in a conditional it may not run.
    const place = nested.where(toggle.index);
    if (place === "group" || place === "skipped") continue;
    events.push({
      index: toggle.index,
      answers: place === "conditional" ? null : !toggle[1] && toggle[2] !== "false",
    });
  }
  for (const name of macros)
    for (const use of masked.matchAll(new RegExp(`\\\\${name}(?![A-Za-z@])`, "gu"))) {
      const defining = bodies.some(
        (body) => body.name === name && use.index < body.from && body.from - use.index < 64,
      );
      if (
        !defining &&
        nested.where(use.index) !== "skipped" &&
        !bodies.some((body) => use.index >= body.from && use.index < body.to)
      )
        events.push({ index: use.index, answers: null });
    }
  const changes = labelChanges(masked, nested.where, bodies);
  let answers = start.answers;
  for (const event of events.sort((a, b) => a.index - b.index)) answers = event.answers;
  return {
    answers,
    pointsAsWritten: start.pointsAsWritten || LATEX_EXAM_POINT_FORMATS.test(masked),
    labels: start.labels === null ? null : start.labels + changes.all,
    globals: (start.globals ?? "") + changes.globals,
    answerMacros: [...macros],
    openBranches: nested.open,
    flags: nested.flags,
  };
}
