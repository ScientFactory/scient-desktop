import {
  latexExamNested,
  latexExamSettingsAfter,
  type LatexExamSettings,
} from "./latexExamSettings";
import { LATEX_COUNTER_STYLES } from "./latexListNumbering";
import { latexSourceArgument, latexSpacesEnd, maskLatexSource } from "./latexSourceSyntax";

/**
 * The exam class's lists of questions, parts and choices, read as ordered lists. Each item's
 * opening (`\question[10]`, `\titledquestion{Name}[5]`, `\CorrectChoice`) stays in the item's
 * retained bytes; Visual shows the label and points the class prints by default, and shows
 * nothing it cannot follow. Nothing here evaluates TeX.
 */
export type LatexExamListKind = keyof typeof RULES;

// Every exam list also accepts \item because the class builds it on \list.
function level(item: string, style: string, suffix: string, nested?: string) {
  const openers = [item, `bonus${item}`, "item"];
  if (item === "question") openers.push("titledquestion", "bonustitledquestion");
  return {
    item,
    openers,
    nested,
    style,
    suffix,
    prefix: item === "part" ? "(" : "",
    label: `${item}label`,
    counter: item === "part" ? "partno" : item,
  };
}

const choices = {
  item: "choice",
  openers: ["choice", "CorrectChoice", "correctchoice", "item"],
  label: "choicelabel",
  counter: "choice",
  style: "upper-alpha",
  prefix: "",
  suffix: ".",
};
const checkboxes = {
  ...choices,
  label: "checkboxchar",
  counter: "",
  style: "checkbox",
  suffix: "",
};
const LEVELS = {
  questions: level("question", "decimal", ".", "parts"),
  parts: level("part", "lower-alpha", ")", "subparts"),
  subparts: level("subpart", "lower-roman", ".", "subsubparts"),
  subsubparts: level("subsubpart", "lower-greek", ")"),
};
const RULES = {
  ...LEVELS,
  choices,
  oneparchoices: choices,
  checkboxes,
  oneparcheckboxes: checkboxes,
};
const kinds = Object.keys(RULES) as LatexExamListKind[];
const levels = Object.values(LEVELS);
const rules = [...levels, choices];
export const LATEX_EXAM_COUNTERS = rules.map((rule) => rule.counter);
const COMMAND = /^\\([A-Za-z]+)(?![A-Za-z@])/u;
const LEVEL = new RegExp(
  `^\\\\(bonus)?(?:${levels.map((rule) => rule.item).join("|")})(?![A-Za-z@])`,
  "u",
);
const COUNTER_STYLES: Readonly<Record<string, string>> = {
  ...LATEX_COUNTER_STYLES,
  greeknum: "lower-greek",
};

/** A document's own way of setting a correct choice apart. */
const CHOICE_EMPHASIS = /\\CorrectChoiceEmphasis(?![A-Za-z@])/u;

/** The class's question formats and their resets, read in order: the last one holds. */
const QUESTION_FORMATS = /\\(no)?(bonus)?qformat(?![A-Za-z@])/gu;

export interface LatexExamListPresentation {
  readonly kind: LatexExamListKind;
  /** The CSS list style, or null when Visual cannot follow the label the document prints. */
  readonly style: string | null;
  readonly prefix: string;
  readonly suffix: string;
  /** The class prints answers: correct choices stand out. */
  readonly answers?: true;
  /** The document sets how a correct choice stands out, which Visual does not draw. */
  readonly emphasis?: false;
  /** The question format prints each titled question's title, which is all Visual shows of it. */
  readonly titles?: true;
  /** The checkbox a `\checkboxchar` the document sets prints, as plain text. */
  readonly symbol?: string;
}

export interface LatexExamSetup extends Pick<
  LatexExamSettings,
  "answers" | "answerMacros" | "labels"
> {
  readonly lists: Readonly<Record<LatexExamListKind, LatexExamListPresentation>>;
  /** Points print the class's default way: `(10 points)`. */
  readonly defaultPoints: boolean;
  /** The preamble's `\newif` flags and their values where it ends. */
  readonly flags: Readonly<Record<string, boolean | null>>;
}

/**
 * The last definition of `\name` in `labels`: its replacement text, undefined when there is
 * none, or null when it cannot be read or is not certain to run.
 */
function definition(
  labels: string,
  name: string,
  nested: (index: number) => boolean,
): string | null | undefined {
  const pattern = new RegExp(
    `\\\\(?:(?:(?:renew|provide|new)command|DeclareRobustCommand)\\*?\\s*\\{?\\s*\\\\${name}\\s*\\}?|[gex]?def\\s*\\\\${name}|(let)\\s*\\\\${name})(?![A-Za-z@])`,
    "gu",
  );
  let found: string | null | undefined;
  for (const match of labels.matchAll(pattern)) {
    const body = match[1] ? null : latexSourceArgument(labels, match.index + match[0].length);
    found = body && !nested(match.index) ? body.value.trim() : null;
  }
  return found;
}

/** The question format in force: off, the format's text, or null when it is not proved. */
function questionFormat(
  labels: string,
  nested: (index: number) => boolean,
): { plain: string | null | false; bonus: boolean | null } {
  let plain: string | null | false = false;
  let bonus: boolean | null = false;
  for (const match of labels.matchAll(QUESTION_FORMATS)) {
    const at = match.index + match[0].length;
    const argument = match[1] ? undefined : latexSourceArgument(labels, at);
    const known = !nested(match.index) && argument !== null;
    if (match[2]) bonus = known ? !match[1] : null;
    else plain = !known ? null : match[1] ? false : argument!.value;
  }
  return { plain, bonus };
}

// The eight kinds use the same nesting scan for a given run of settings.
const presentations = new Map<
  string,
  {
    nested: (index: number) => boolean;
    lists: Partial<Record<LatexExamListKind, LatexExamListPresentation>>;
  }
>();

/**
 * How one kind of list prints its labels where `labels` stands: the class default, changed by
 * the preamble's and the body's label changes read in order (`LatexExamSettings.labels`). What
 * Visual cannot follow prints no label.
 */
export function latexExamListLabels(
  kind: LatexExamListKind,
  labels: string | null,
): LatexExamListPresentation {
  if (labels === null) return { kind, style: null, prefix: "", suffix: "" };
  let known = presentations.get(labels);
  if (!known) {
    if (presentations.size >= 32) presentations.delete(presentations.keys().next().value!);
    known = { nested: latexExamNested(labels), lists: {} };
    presentations.set(labels, known);
  }
  let read = known.lists[kind];
  if (!read) {
    read = presentation(kind, labels, known.nested);
    if (CHOICE_EMPHASIS.test(labels)) read = { ...read, emphasis: false };
    known.lists[kind] = read;
  }
  return read;
}

const LENGTHS_ONLY =
  /^(?:\s*\\(?:setlength|addtolength)\s*\{?\s*\\[A-Za-z]+\s*\}?\s*\{[^{}]*\})*\s*$/u;

/** How the document prints one kind of list's labels, from the class default and its changes. */
function presentation(
  kind: LatexExamListKind,
  labels: string,
  nested: (index: number) => boolean,
): LatexExamListPresentation {
  const rule = RULES[kind];
  const defaults = { kind, style: rule.style, prefix: rule.prefix, suffix: rule.suffix };
  const none = { kind, style: null, prefix: "", suffix: "" };
  if (kind === "questions") {
    const format = questionFormat(labels, nested);
    if (format.plain === null || format.bonus !== false) return none;
    if (format.plain !== false)
      return /\\thequestiontitle(?![A-Za-z@])/u.test(format.plain)
        ? { ...none, titles: true }
        : none;
  }
  // A list runs its hook as it starts; one that does more than set lengths may renumber it.
  const hook = definition(labels, `${kind.replace(/^onepar/u, "")}hook`, nested);
  if (hook !== undefined && (hook === null || !LENGTHS_ONLY.test(hook))) return none;
  const label = definition(labels, rule.label, nested);
  if (!rule.counter) {
    // The checkbox prints the symbol `\checkboxchar` last set, read when it is plain text.
    if (label !== undefined) return none;
    const set = [...labels.matchAll(/\\checkboxchar(?![A-Za-z@])/gu)].at(-1);
    if (!set) return defaults;
    const symbol = latexSourceArgument(labels, set.index + set[0].length)?.value.trim();
    return symbol && !nested(set.index) && /^[^\\{}$%#&^_~]+$/u.test(symbol)
      ? { ...defaults, symbol }
      : none;
  }
  const counter = definition(labels, `the${rule.counter}`, nested);
  if (counter === null || label === null) return none;
  if (counter !== undefined) {
    const read = /^\\([A-Za-z]+)\s*\{\s*([A-Za-z]+)\s*\}$/u.exec(counter);
    const style = read?.[2] === rule.counter ? COUNTER_STYLES[read[1]!] : undefined;
    if (!style) return none;
    defaults.style = style;
  }
  if (label === undefined) return defaults;
  const parts = /^([^\\{}$%#&^_~]*)\\the([A-Za-z@]+)([^\\{}$%#&^_~]*)$/u.exec(label);
  return parts?.[2] === rule.counter ? { ...defaults, prefix: parts[1]!, suffix: parts[3]! } : none;
}

/**
 * A preamble as it runs: a local class's option code stands where the option is declared when
 * the document passes the option, and is not run otherwise; code for the start of the document
 * runs after the rest of the preamble.
 */
function preambleAsRun(masked: string, passed: readonly string[]): string {
  let text = "";
  let at = 0;
  let atBegin = "";
  const nested = latexExamNested(masked);
  for (const code of masked.matchAll(
    /\\(?:DeclareOption\s*\{\s*([^{}\s]+)\s*\}|AtBeginDocument)\s*(?=\{)/gu,
  )) {
    if (code.index < at || nested(code.index)) continue;
    const body = latexSourceArgument(masked, code.index + code[0].length);
    if (!body) continue;
    text += masked.slice(at, code.index);
    if (code[1] === undefined) atBegin += `${body.value}\n`;
    else text += `\\DeclareOption{${code[1]}}{}${passed.includes(code[1]) ? body.value : ""}`;
    at = body.end;
  }
  return `${text}${masked.slice(at)}\n${atBegin}`;
}

function listed(text = "") {
  return text
    .split(",")
    .map((option) => option.trim())
    .filter(Boolean);
}

/**
 * Whether the class options print answers. A local class that loads exam passes the options it
 * names, and may pass the document's own: with those, what exam gets is unknown.
 */
function classAnswers(masked: string, passed: string[], local: boolean): boolean | null {
  const given = local ? [] : [...passed];
  for (const pattern of [
    /\\LoadClass\s*(?:\[([^\]]*)\])?\s*\{\s*exam\s*\}/gu,
    /\\PassOptionsToClass\s*\{([^{}]*)\}\s*\{\s*exam\s*\}/gu,
  ]) {
    for (const match of masked.matchAll(pattern)) given.push(...listed(match[1]));
  }
  if (local) {
    // A local class: the document's options reach exam only as the class passes them on.
    const declared = new Set(
      [...masked.matchAll(/\\DeclareOption\s*\{([^{}]*)\}/gu)].map((option) => option[1]!.trim()),
    );
    const forwarded = /\\PassOptionsToClass\s*\{\s*\\CurrentOption\s*\}\s*\{\s*exam\s*\}/u.test(
      masked,
    );
    const elsewhere = /\\DeclareOption\s*\*/u.test(masked);
    for (const option of passed) {
      // An option the class declares runs its code, read with the preamble.
      if (declared.has(option)) continue;
      if (elsewhere) return null;
      if (forwarded) given.push(option);
    }
  }
  return given.includes("answers") && !given.includes("noanswers");
}

/**
 * What the exam class makes of a document's preamble, or null when the document does not use it:
 * the class itself, or a local class that loads it. A fragment with no class line is read with the
 * class defaults, so a list copied on its own reads as it did in its document. A class named for
 * exams whose file Visual cannot read keeps the lists but shows no label or points it would guess.
 */
export function latexExamSetup(preamble: string): LatexExamSetup | null {
  const written = maskLatexSource(preamble, { literals: true });
  const classLine = /\\documentclass\s*(?:\[([^\]]*)\])?\s*\{\s*([^{}]*?)\s*\}/u.exec(written);
  const local = !!classLine && classLine[2] !== "exam";
  const passed = listed(classLine?.[1]);
  const masked = preambleAsRun(written, local ? passed : []);
  const unread = local && !/\\LoadClass\s*(?:\[[^\]]*\])?\s*\{\s*exam\s*\}/u.test(masked);
  if (
    unread &&
    (!/exam/iu.test(classLine[2]!.split("/").at(-1)!) || /\\LoadClass(?![A-Za-z@])/u.test(masked))
  )
    return null;
  // A document that defines the lists itself is not the class's.
  if (/\\(?:new|renew)environment\s*\*?\s*\{\s*questions\s*\}/u.test(masked)) return null;
  const settings = latexExamSettingsAfter(masked, {
    answers: unread ? null : classAnswers(masked, passed, local),
    pointsAsWritten: false,
    labels: "",
    answerMacros: [],
  });
  const answers = settings.answers;
  // A class Visual cannot read prints labels Visual does not know.
  const labels = unread ? null : settings.labels;
  const lists = {} as Record<LatexExamListKind, LatexExamListPresentation>;
  for (const kind of kinds) {
    const read = latexExamListLabels(kind, labels);
    lists[kind] = answers ? { ...read, answers: true } : { ...read };
  }
  return {
    lists,
    defaultPoints: !unread && !settings.pointsAsWritten,
    answers,
    answerMacros: settings.answerMacros,
    labels,
    flags: settings.flags ?? {},
  };
}

/** The exam list a block opens, with the opening's length. */
export function latexExamListOpening(
  source: string,
  exam: LatexExamSetup | null | undefined,
): { kind: LatexExamListKind; length: number } | null {
  if (!exam) return null;
  const opening = /^\\begin\{([A-Za-z]+)\}/u.exec(source);
  const kind = opening?.[1];
  return kind && Object.hasOwn(RULES, kind)
    ? { kind: kind as LatexExamListKind, length: opening[0].length }
    : null;
}

/** What one item opening says: its points, whether it is the correct choice, and its command. */
export interface LatexExamItem {
  /** The points as the class prints them, or the argument as written when that is unknown. */
  readonly points?: string;
  readonly correct?: true;
  /** A titled question's title, as written. */
  readonly title?: string;
  /**
   * The opening as written, with its title and points, unless it is the list's plain command:
   * it is part of what the item is, and goes with it when it moves or is copied.
   */
  readonly opening?: string;
}

/**
 * The item opening at the start of `source` in a list of `kind`: the command, its title, its
 * points argument and the spaces after them. Null when no item opens there; `refused` when TeX
 * might read the opening differently from what Visual can show.
 */
export function latexExamItemOpening(
  source: string,
  kind: LatexExamListKind,
  exam: LatexExamSetup,
): { length: number; item: LatexExamItem | null } | "refused" | null {
  const command = COMMAND.exec(source);
  const rule = RULES[kind];
  const name = command?.[1];
  if (!name || !rule.openers.includes(name)) return null;
  let at = command[0].length;
  let title: string | undefined;
  if (name.endsWith("titledquestion")) {
    const argument = latexSourceArgument(source, at);
    if (
      !argument ||
      !/^[\t ]*(?:\r?\n[\t ]*)?$/u.test(source.slice(at, argument.open)) ||
      UNSAFE_ARGUMENT.test(argument.value)
    )
      return "refused";
    title = argument.value.trim();
    at = argument.end;
  }
  let points: string | undefined;
  const next = latexSpacesEnd(source, at);
  if (source[next] === "[") {
    // An explicit \item label replaces the class label.
    if (name === "item") return "refused";
    const argument = latexSourceArgument(source, next, "[", "]");
    if (!argument || UNSAFE_ARGUMENT.test(argument.value)) return "refused";
    points = pointsText(argument.value, name, rule.item !== "choice" && exam.defaultPoints);
    at = argument.end;
  } else if (/^\r?\n\s*\[/u.test(source.slice(next))) {
    // A blank line stopped the class before what looks like points.
    return "refused";
  }
  const opening = source.slice(0, at);
  const length = at + /^\s*/u.exec(source.slice(at))![0].length;
  if (opening === `\\${rule.item}`) return { length, item: null };
  const item: LatexExamItem = {
    ...(points !== undefined ? { points } : {}),
    ...(name === "CorrectChoice" || name === "correctchoice" ? { correct: true } : {}),
    ...(title ? { title } : {}),
    opening,
  };
  return { length, item };
}

const UNSAFE_ARGUMENT = /%|\r?\n[\t ]*\r?\n/u;

/**
 * An item opening as a list of `environment` writes it: the same command where that list takes
 * it, the same kind of item a level up or down (`\bonuspart` for `\bonusquestion`), with every
 * other byte kept. Null when that list has no such item.
 */
export function latexExamOpeningIn(opening: string, environment: string): string | null {
  if (!Object.hasOwn(RULES, environment)) return null;
  const rule = RULES[environment as LatexExamListKind];
  const command = COMMAND.exec(opening);
  if (!command) return null;
  if (rule.openers.includes(command[1]!)) return opening;
  if (rule.item === "choice" || !LEVEL.test(opening)) return null;
  return opening.replace(LEVEL, `\\$1${rule.item}`);
}

/**
 * The list a new list of these items nests as, one level below theirs: `parts` for questions,
 * `subparts` for parts. Undefined when none is an exam item, null when they do not share a level
 * that has one below it.
 */
export function latexExamNestedEnvironment(sources: readonly string[]): string | null | undefined {
  // Even a titled spelling unsupported at this level prevents plain nesting.
  const names = sources.map((source) => {
    const name = COMMAND.exec(source)?.[1]?.replace(/^(?:bonus)?(?:titled)?/u, "");
    if (!name || name === "item") return undefined;
    return choices.openers.includes(name) || levels.some((level) => level.item === name)
      ? name
      : undefined;
  });
  if (names.every((name) => name === undefined)) return undefined;
  if (!names.every((name) => name === names[0])) return null;
  return levels.find((rule) => rule.item === names[0])?.nested ?? null;
}

/** An opening as identity: the same item a level up or down reads the same. */
export function latexExamOpeningIdentity(opening: unknown): unknown {
  return typeof opening === "string" ? opening.replace(LEVEL, "\\$1@level") : opening;
}

/** Retain the argument verbatim unless the class prints its default numeric points. */
function pointsText(value: string, command: string, defaults: boolean): string {
  const points = value.trim();
  if (!defaults || !/^\d+(?:\.\d+)?$/u.test(points)) return `[${value}]`;
  const unit = points === "1" ? "point" : "points";
  const bonus = command.startsWith("bonus") ? " (bonus)" : "";
  return `(${points} ${unit}${bonus})`;
}

/**
 * The counter an exam list numbers its items with, and the CSS counter its markers print. Each
 * list starts its counter again, questions included.
 */
export function latexExamListCounter(kind: LatexExamListKind): { name: string; css: string } {
  return { name: RULES[kind].counter, css: "list-item" };
}

/** The command a new item of an exam list gets, or null for any other list. */
export function latexExamItemCommand(environment: string): string | null {
  return Object.hasOwn(RULES, environment)
    ? `\\${RULES[environment as LatexExamListKind].item}`
    : null;
}

/**
 * Whether an item's authored bytes can be written with a plain item command elsewhere: an exam
 * item with points, a title, a bonus or a correct choice cannot, since that would drop them.
 */
export function latexExamItemMovesPlainly(source: string): boolean {
  const command = /^\\([A-Za-z]+)(?![A-Za-z@])\s*(\[)?/u.exec(source);
  // An ordinary list's `\item[label]` keeps its marker by its own rule.
  if (!command || command[1] === "item") return true;
  const rule = rules.find(({ openers }) => openers.includes(command[1]!));
  return !rule || (rule.item === command[1] && !command[2]);
}

/** HTML attributes that show an exam list's labels. */
export function latexExamListAttributes(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  const list = value as Partial<LatexExamListPresentation>;
  if (typeof list.kind !== "string") return {};
  const attrs: Record<string, string> = { "data-latex-exam-list": list.kind };
  if (list.answers) attrs["data-latex-exam-answers"] = "";
  if (list.emphasis === false) attrs["data-latex-exam-emphasis"] = "unknown";
  if (list.titles) attrs["data-latex-exam-titles"] = "";
  if (typeof list.style === "string") {
    attrs["data-latex-exam-label"] = list.style;
    attrs.style = labelStyle(list);
  }
  return attrs;
}

function labelStyle(list: Partial<LatexExamListPresentation>): string {
  return [
    `--scient-latex-list-prefix: ${JSON.stringify(list.prefix ?? "")}`,
    `--scient-latex-list-suffix: ${JSON.stringify(list.suffix ?? "")}`,
    // The checkbox prints its own symbol, or the class's circle.
    ...(list.style === "checkbox"
      ? [`--scient-latex-exam-symbol: ${JSON.stringify(`${list.symbol ?? "\u25EF"}  `)}`]
      : []),
  ].join("; ");
}

/**
 * HTML attributes for an item whose opener stands where another label or answer setting holds
 * than where its list opens: the label it prints, or none, and whether its answer is marked.
 */
export function latexExamHereAttributes(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  const here = value as {
    labels?: Partial<LatexExamListPresentation>;
    answers?: boolean | null;
  };
  const { labels, answers } = here;
  const attrs: Record<string, string> = {};
  if (labels) {
    attrs["data-latex-exam-item-label"] = typeof labels.style === "string" ? labels.style : "none";
    if (labels.titles) attrs["data-latex-exam-item-titles"] = "";
    if (typeof labels.style === "string") attrs.style = labelStyle(labels);
  }
  if (answers !== undefined)
    attrs["data-latex-exam-item-answers"] = answers === null ? "unknown" : String(answers);
  return attrs;
}

/** A copy carries the opening, so a pasted item keeps its title, points and command. */
export function latexExamItemAttributes(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  const item = value as LatexExamItem;
  const attrs: Record<string, string> = {};
  if (item.correct) attrs["data-latex-exam-correct"] = "";
  if (typeof item.title === "string") attrs["data-latex-exam-title"] = item.title;
  if (typeof item.opening === "string") attrs["data-latex-exam-opening"] = item.opening;
  if (typeof item.points === "string") {
    attrs["data-latex-exam-points"] = "";
    attrs.style = `--scient-latex-exam-points: ${JSON.stringify(item.points)}`;
  }
  return attrs;
}

/** An exam item read back from a copy: its opening and whether it is the correct choice. */
export function latexExamItemFromElement(element: HTMLElement): LatexExamItem | null {
  const opening = element.getAttribute("data-latex-exam-opening");
  const correct = element.hasAttribute("data-latex-exam-correct");
  return opening !== null || correct
    ? { ...(correct ? { correct: true } : {}), ...(opening !== null ? { opening } : {}) }
    : null;
}

/**
 * The argument grammars of the class's own commands, which Visual shows as exact source pieces
 * in the text around them (`o` an optional argument, `m` a braced one).
 */
const EXAM_SIGNATURES: ReadonlyMap<string, string> = new Map([
  ["fillin", "oo"],
  ["answerline", "o"],
  ["half", ""],
  ["droppoints", ""],
  ["uplevel", "m"],
  ["fullwidth", "m"],
  ["fillwithlines", "m"],
  ["fillwithdottedlines", "m"],
  ["fillwithgrid", "m"],
  ["makeemptybox", "m"],
  ["gradetable", "oo"],
  ["pointtable", "oo"],
  ["bonuspointtable", "oo"],
  ["partialpointtable", "oo"],
  ["bonusgradetable", "oo"],
  ["numpoints", ""],
  ["numbonuspoints", ""],
  ["numquestions", ""],
  ["numparts", ""],
  ["numsubparts", ""],
  ["numsubsubparts", ""],
  ["totalpoints", ""],
  ["pointsofquestion", "m"],
  ["bonuspointsofquestion", "m"],
  ["addpoints", ""],
  ["noaddpoints", ""],
]);

/** The grammar of an exam command in a document using the class. */
export function latexExamCommandSignature(
  name: string,
  exam: LatexExamSetup | null | undefined,
): string | null {
  return exam ? (EXAM_SIGNATURES.get(name) ?? null) : null;
}
