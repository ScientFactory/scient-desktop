import { latexOpensConditional, latexSourceArgument } from "./latexSourceSyntax";

/**
 * Where the exam class's answer, point and label settings hold, read in source order. A
 * setting counts only where TeX certainly runs it: at the top level of the text read, outside
 * every group, environment and conditional. A setting inside a definition counts where the
 * definition is used; anywhere else it leaves what it changes unknown. Nothing here runs TeX.
 */
export interface LatexExamSettings {
  /** Solutions print: true or false when proved, null when unknown. */
  readonly answers: boolean | null;
  /** Points print some other way than the class's default; Visual shows them as written. */
  readonly pointsAsWritten: boolean;
  /** Labels print as the setup read them; false once a later change cannot be followed. */
  readonly labelsKnown: boolean;
  /** Commands whose definitions change whether answers print. */
  readonly answerMacros: readonly string[];
}

const ANSWER_SWITCH = /\\(no)?printanswers(true|false)?(?![A-Za-z@])/gu;

/** Commands that change how points print. */
export const LATEX_EXAM_POINT_FORMATS =
  /\\(?:pointname|bonuspointname|pointpoints|bonuspointpoints|pointformat|bonuspointformat|bracketedpoints|boxedpoints|pointsinmargin|pointsinleftmargin|pointsinrightmargin|pointsdroppedatright|marksnotpoints|qformat|bonusqformat|marginpointname|marginbonuspointname|setpointsinmargin)(?![A-Za-z@])/u;

// A change to what a list prints as its label: the label and counter macros, the hooks the
// lists run, and the class's own label formats.
const LABEL_CHANGE =
  /\\(?:(?:bonus)?qformat|checkboxchar|CorrectChoiceEmphasis|(?:question|part|subpart|subsubpart|choice|checkbox)(?:label|s?hook)|the(?:question|partno|subpart|subsubpart|choice))(?![A-Za-z@])/u;

const DEFINITION =
  /\\(?:(?:re|provide|new)command\*?|DeclareRobustCommand\*?|[gex]?def)\s*\{?\s*\\([A-Za-z@]+)\s*\}?/gu;

/** Whether a position in `masked` is one TeX does not certainly run where it stands. */
export function latexExamNested(masked: string): (index: number) => boolean {
  const ranges = nestedRanges(masked);
  return (index) => ranges.some(([from, to]) => index >= from && index < to);
}

function nestedRanges(masked: string): Array<readonly [number, number]> {
  const ranges: Array<readonly [number, number]> = [];
  const tokens = /\\([A-Za-z@]+|[^])|[{}]/gu;
  const conditionals = new Set<string>();
  let depth = 0;
  let opened = 0;
  let token: RegExpExecArray | null;
  while ((token = tokens.exec(masked))) {
    const name = token[1] ?? "";
    const after = token.index + token[0].length;
    let change = 0;
    if (token[0] === "{" || ["begin", "begingroup", "bgroup"].includes(name)) change = 1;
    else if (token[0] === "}" || ["end", "endgroup", "egroup", "fi"].includes(name)) change = -1;
    else if (name === "newif") {
      const declared = /^\s*\\([A-Za-z@]+)/u.exec(masked.slice(after, after + 256));
      if (declared) {
        conditionals.add(declared[1]!);
        tokens.lastIndex = after + declared[0].length;
      }
    } else if (latexOpensConditional(name, masked.slice(after, after + 64), conditionals))
      change = 1;
    // `\begin{name}`'s own braces are read as a pair and change nothing.
    if (change > 0 && depth++ === 0) opened = token.index;
    if (change < 0 && depth > 0 && --depth === 0) ranges.push([opened, after]);
  }
  if (depth > 0) ranges.push([opened, masked.length]);
  return ranges;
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
): LatexExamSettings {
  const inside = latexExamNested(masked);
  const bodies = definitions(masked);
  const macros = new Set(start.answerMacros);
  for (const body of bodies)
    if (new RegExp(ANSWER_SWITCH.source, "u").test(masked.slice(body.from, body.to)))
      macros.add(body.name);
  const events: Array<{ index: number; answers: boolean | null }> = [];
  for (const toggle of masked.matchAll(ANSWER_SWITCH)) {
    // One in a definition counts where the definition is used.
    if (bodies.some((body) => toggle.index >= body.from && toggle.index < body.to)) continue;
    events.push({
      index: toggle.index,
      answers: inside(toggle.index) ? null : !toggle[1] && toggle[2] !== "false",
    });
  }
  for (const name of macros)
    for (const use of masked.matchAll(new RegExp(`\\\\${name}(?![A-Za-z@])`, "gu"))) {
      const defining = bodies.some(
        (body) => body.name === name && use.index < body.from && body.from - use.index < 64,
      );
      if (!defining && !bodies.some((body) => use.index >= body.from && use.index < body.to))
        events.push({ index: use.index, answers: null });
    }
  let answers = start.answers;
  for (const event of events.sort((a, b) => a.index - b.index)) answers = event.answers;
  return {
    answers,
    pointsAsWritten: start.pointsAsWritten || LATEX_EXAM_POINT_FORMATS.test(masked),
    labelsKnown: start.labelsKnown && !LABEL_CHANGE.test(masked),
    answerMacros: [...macros],
  };
}
