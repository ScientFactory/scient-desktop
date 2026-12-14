import { latexExamNested, latexExamSettingsAfter } from "./latexExamSettings";
import { latexSourceArgument, maskLatexSource } from "./latexSourceSyntax";

/**
 * The exam class's lists of questions, parts and choices, read as ordered lists. Each item's
 * opening (`\question[10]`, `\titledquestion{Name}[5]`, `\CorrectChoice`) stays in the item's
 * retained bytes; Visual shows the label and points the class prints by default, and shows
 * nothing it cannot follow. Nothing here evaluates TeX.
 */
export type LatexExamListKind =
  | "questions"
  | "parts"
  | "subparts"
  | "subsubparts"
  | "choices"
  | "oneparchoices"
  | "checkboxes"
  | "oneparcheckboxes";

interface ExamListRule {
  /** The command a new item gets. */
  readonly item: string;
  /** Every command that opens an item here, with the braced arguments it takes first. */
  readonly openers: Readonly<Record<string, number>>;
  /** The label macro and the counter it prints. */
  readonly label: string;
  readonly counter: string;
  readonly style: string;
  readonly prefix: string;
  readonly suffix: string;
  /** Items take a points argument. */
  readonly points: boolean;
}

// The class builds each list on LaTeX's `\list`, so a plain `\item` is an item there too.
const QUESTION_OPENERS = {
  question: 0,
  bonusquestion: 0,
  titledquestion: 1,
  bonustitledquestion: 1,
  item: 0,
};
const CHOICE_OPENERS = { choice: 0, CorrectChoice: 0, correctchoice: 0, item: 0 };
const part = (name: string) => ({ [name]: 0, [`bonus${name}`]: 0, item: 0 });

const RULES: Readonly<Record<LatexExamListKind, ExamListRule>> = {
  questions: {
    item: "question",
    openers: QUESTION_OPENERS,
    label: "questionlabel",
    counter: "question",
    style: "decimal",
    prefix: "",
    suffix: ".",
    points: true,
  },
  parts: {
    item: "part",
    openers: part("part"),
    label: "partlabel",
    counter: "partno",
    style: "lower-alpha",
    prefix: "(",
    suffix: ")",
    points: true,
  },
  subparts: {
    item: "subpart",
    openers: part("subpart"),
    label: "subpartlabel",
    counter: "subpart",
    style: "lower-roman",
    prefix: "",
    suffix: ".",
    points: true,
  },
  subsubparts: {
    item: "subsubpart",
    openers: part("subsubpart"),
    label: "subsubpartlabel",
    counter: "subsubpart",
    style: "lower-greek",
    prefix: "",
    suffix: ")",
    points: true,
  },
  choices: {
    item: "choice",
    openers: CHOICE_OPENERS,
    label: "choicelabel",
    counter: "choice",
    style: "upper-alpha",
    prefix: "",
    suffix: ".",
    points: false,
  },
  oneparchoices: {
    item: "choice",
    openers: CHOICE_OPENERS,
    label: "choicelabel",
    counter: "choice",
    style: "upper-alpha",
    prefix: "",
    suffix: ".",
    points: false,
  },
  checkboxes: {
    item: "choice",
    openers: CHOICE_OPENERS,
    label: "checkboxchar",
    counter: "",
    style: "checkbox",
    prefix: "",
    suffix: "",
    points: false,
  },
  oneparcheckboxes: {
    item: "choice",
    openers: CHOICE_OPENERS,
    label: "checkboxchar",
    counter: "",
    style: "checkbox",
    prefix: "",
    suffix: "",
    points: false,
  },
};

/** How a counter's `\the…` command can print it, as a CSS list style. */
const COUNTER_STYLES: Readonly<Record<string, string>> = {
  arabic: "decimal",
  alph: "lower-alpha",
  Alph: "upper-alpha",
  roman: "lower-roman",
  Roman: "upper-roman",
  greeknum: "lower-greek",
};

/** The hook each list runs as it starts. */
const HOOKS: Readonly<Record<LatexExamListKind, string>> = {
  questions: "questionshook",
  parts: "partshook",
  subparts: "subpartshook",
  subsubparts: "subsubpartshook",
  choices: "choiceshook",
  oneparchoices: "choiceshook",
  checkboxes: "checkboxeshook",
  oneparcheckboxes: "checkboxeshook",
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

export interface LatexExamSetup {
  readonly lists: Readonly<Record<LatexExamListKind, LatexExamListPresentation>>;
  /** Points print the class's default way: `(10 points)`. */
  readonly defaultPoints: boolean;
  /** Solutions print: true or false when the class options and preamble say so, else null. */
  readonly answers: boolean | null;
  /** Commands the preamble defines that change whether answers print. */
  readonly answerMacros: readonly string[];
  /**
   * The preamble's label changes, in order: where the body's own changes continue. Null for a
   * class Visual cannot read, whose labels stay unknown.
   */
  readonly labels: string | null;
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
    `\\\\(?:(?:renew|provide|new)command\\*?\\s*\\{?\\s*\\\\${name}\\s*\\}?|DeclareRobustCommand\\*?\\s*\\{?\\s*\\\\${name}\\s*\\}?|[gex]?def\\s*\\\\${name}|(let)\\s*\\\\${name})(?![A-Za-z@])`,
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
    const argument = match[1]
      ? undefined
      : latexSourceArgument(labels, at + /^\s*/u.exec(labels.slice(at))![0].length);
    const known = !nested(match.index) && argument !== null;
    if (match[2]) bonus = known ? !match[1] : null;
    else plain = !known ? null : match[1] ? false : argument!.value;
  }
  return { plain, bonus };
}

const presentations = new Map<string, Map<LatexExamListKind, LatexExamListPresentation>>();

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
    known = new Map();
    presentations.set(labels, known);
  }
  let read = known.get(kind);
  if (!read) {
    read = presentation(kind, labels, latexExamNested(labels));
    if (CHOICE_EMPHASIS.test(labels)) read = { ...read, emphasis: false };
    known.set(kind, read);
  }
  return read;
}

/** How the document prints one kind of list's labels, from the class default and its changes. */
function presentation(
  kind: LatexExamListKind,
  labels: string,
  nested: (index: number) => boolean,
): LatexExamListPresentation {
  const rule = RULES[kind];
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
  const hook = definition(labels, HOOKS[kind], nested);
  if (
    hook === null ||
    (hook !== undefined &&
      !/^(?:\s*\\(?:setlength|addtolength)\s*\{?\s*\\[A-Za-z]+\s*\}?\s*\{[^{}]*\})*\s*$/u.test(
        hook,
      ))
  )
    return none;
  const label = definition(labels, rule.label, nested);
  if (!rule.counter) {
    // The checkbox prints the symbol `\checkboxchar` last set, read when it is plain text.
    if (label !== undefined) return none;
    const set = [...labels.matchAll(/\\checkboxchar(?![A-Za-z@])/gu)].at(-1);
    if (!set) return { kind, style: rule.style, prefix: "", suffix: "" };
    const at = set.index + set[0].length;
    const symbol = latexSourceArgument(labels, at + /^\s*/u.exec(labels.slice(at))![0].length);
    return symbol && !nested(set.index) && /^[^\\{}$%#&^_~]+$/u.test(symbol.value.trim())
      ? { kind, style: rule.style, prefix: "", suffix: "", symbol: symbol.value.trim() }
      : none;
  }
  let style = rule.style;
  const counter = definition(labels, `the${rule.counter}`, nested);
  if (counter !== undefined) {
    const read =
      counter === null
        ? null
        : new RegExp(`^\\\\([A-Za-z]+)\\s*\\{\\s*${rule.counter}\\s*\\}$`, "u").exec(counter);
    const mapped = read ? COUNTER_STYLES[read[1]!] : undefined;
    if (!mapped) return none;
    style = mapped;
  }
  if (label === undefined) return { kind, style, prefix: rule.prefix, suffix: rule.suffix };
  const parts =
    label === null
      ? null
      : new RegExp(
          `^([^\\\\{}$%#&^_~]*)\\\\the${rule.counter}(?![A-Za-z@])([^\\\\{}$%#&^_~]*)$`,
          "u",
        ).exec(label);
  return parts ? { kind, style, prefix: parts[1]!, suffix: parts[2]! } : none;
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

/**
 * Whether the class options print answers. A local class that loads exam passes the options it
 * names, and may pass the document's own: with those, what exam gets is unknown.
 */
function classAnswers(masked: string, classLine: RegExpExecArray | null): boolean | null {
  const listed = (text: string | undefined) =>
    (text ?? "")
      .split(",")
      .map((option) => option.trim())
      .filter(Boolean);
  const given = [
    ...(!classLine || classLine[2] === "exam" ? listed(classLine?.[1]) : []),
    ...[...masked.matchAll(/\\LoadClass\s*(?:\[([^\]]*)\])?\s*\{\s*exam\s*\}/gu)].flatMap((load) =>
      listed(load[1]),
    ),
    ...[...masked.matchAll(/\\PassOptionsToClass\s*\{([^{}]*)\}\s*\{\s*exam\s*\}/gu)].flatMap(
      (pass) => listed(pass[1]),
    ),
  ];
  if (classLine && classLine[2] !== "exam") {
    // A local class: the document's options reach exam only as the class passes them on.
    const declared = new Set(
      [...masked.matchAll(/\\DeclareOption\s*\{([^{}]*)\}/gu)].map((option) => option[1]!.trim()),
    );
    const forwarded = /\\PassOptionsToClass\s*\{\s*\\CurrentOption\s*\}\s*\{\s*exam\s*\}/u.test(
      masked,
    );
    const elsewhere = /\\DeclareOption\s*\*/u.test(masked);
    for (const option of listed(classLine[1])) {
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
  const passed = (classLine?.[1] ?? "").split(",").map((option) => option.trim());
  const masked = preambleAsRun(written, classLine && classLine[2] !== "exam" ? passed : []);
  const loads = /\\LoadClass\s*(?:\[[^\]]*\])?\s*\{\s*exam\s*\}/u.test(masked);
  const unread =
    !!classLine &&
    classLine[2] !== "exam" &&
    !loads &&
    /exam/iu.test(classLine[2]!.split("/").at(-1)!) &&
    !/\\LoadClass(?![A-Za-z@])/u.test(masked);
  if (classLine && classLine[2] !== "exam" && !loads && !unread) return null;
  // A document that defines the lists itself is not the class's.
  if (/\\(?:new|renew)environment\s*\*?\s*\{\s*questions\s*\}/u.test(masked)) return null;
  const settings = latexExamSettingsAfter(masked, {
    answers: unread ? null : classAnswers(masked, classLine),
    pointsAsWritten: false,
    labels: "",
    answerMacros: [],
  });
  const answers = settings.answers;
  // A class Visual cannot read prints labels Visual does not know.
  const labels = unread ? null : settings.labels;
  const lists = Object.fromEntries(
    (Object.keys(RULES) as LatexExamListKind[]).map((kind) => {
      const read = latexExamListLabels(kind, labels);
      return [
        kind,
        {
          ...read,
          ...(answers ? { answers: true as const } : {}),
          ...(read.emphasis === false ? { emphasis: false as const } : {}),
        },
      ];
    }),
  ) as Record<LatexExamListKind, LatexExamListPresentation>;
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
  const command = /^\\([A-Za-z]+)(?![A-Za-z@])/u.exec(source);
  const rule = RULES[kind];
  const name = command?.[1];
  if (!name || !Object.hasOwn(rule.openers, name)) return null;
  let at = command[0].length;
  let title: string | undefined;
  for (let index = 0; index < rule.openers[name]!; index++) {
    const space = /^[\t ]*(?:\r?\n[\t ]*)?/u.exec(source.slice(at))![0].length;
    if (source[at + space] !== "{") return "refused";
    const argument = latexSourceArgument(source, at + space);
    if (!argument || /\r?\n[\t ]*\r?\n|%/u.test(argument.value)) return "refused";
    title = argument.value.trim();
    at = argument.end;
  }
  const space = pointsGap(source, at);
  let points: string | undefined;
  if (source[at + Math.abs(space)] === "[") {
    // `\item[label]` replaces the label; Visual leaves such a list in source.
    if (name === "item") return "refused";
    // The class looks for points past spaces, comments and one line end, never past a blank
    // line.
    if (space < 0) return "refused";
    const argument = latexSourceArgument(source, at + space, "[", "]");
    if (!argument || /%|\r?\n[\t ]*\r?\n/u.test(argument.value)) return "refused";
    points = rule.points ? pointsText(argument.value, name, exam) : `[${argument.value}]`;
    at = argument.end;
  }
  at += /^\s*/u.exec(source.slice(at))![0].length;
  const correct = /^(?:CorrectChoice|correctchoice)$/u.test(name);
  const written = source.slice(0, at).trimEnd();
  const opening = written === `\\${rule.item}` ? undefined : written;
  const item: LatexExamItem | null =
    points !== undefined || correct || opening !== undefined
      ? {
          ...(points !== undefined ? { points } : {}),
          ...(correct ? { correct: true } : {}),
          ...(title ? { title } : {}),
          ...(opening !== undefined ? { opening } : {}),
        }
      : null;
  return { length: at, item };
}

const LEVELS: Readonly<Partial<Record<LatexExamListKind, string>>> = {
  questions: "question",
  parts: "part",
  subparts: "subpart",
  subsubparts: "subsubpart",
};

/**
 * An item opening as a list of `environment` writes it: the same command where that list takes
 * it, the same kind of item a level up or down (`\bonuspart` for `\bonusquestion`), with every
 * other byte kept. Null when that list has no such item.
 */
export function latexExamOpeningIn(opening: string, environment: string): string | null {
  if (!Object.hasOwn(RULES, environment)) return null;
  const kind = environment as LatexExamListKind;
  const command = /^\\([A-Za-z]+)(?![A-Za-z@])/u.exec(opening);
  if (!command) return null;
  if (Object.hasOwn(RULES[kind].openers, command[1]!)) return opening;
  const level = /^(bonus)?(?:question|part|subpart|subsubpart)$/u.exec(command[1]!);
  const name = LEVELS[kind];
  if (!level || !name) return null;
  return `\\${level[1] ?? ""}${name}${opening.slice(command[0].length)}`;
}

const NEXT_LEVEL: Readonly<Record<string, string>> = {
  question: "parts",
  part: "subparts",
  subpart: "subsubparts",
};

/**
 * The list a new list of these items nests as, one level below theirs: `parts` for questions,
 * `subparts` for parts. Undefined when none is an exam item, null when they do not share a level
 * that has one below it.
 */
export function latexExamNestedEnvironment(sources: readonly string[]): string | null | undefined {
  const levels = sources.map(
    (source) =>
      /^\\(?:bonus)?(?:titled)?(question|part|subpart|subsubpart|choice|CorrectChoice|correctchoice)(?![A-Za-z@])/u.exec(
        source,
      )?.[1],
  );
  if (levels.every((level) => level === undefined)) return undefined;
  const level = levels[0];
  return level && levels.every((other) => other === level) ? (NEXT_LEVEL[level] ?? null) : null;
}

/** An opening as identity: the same item a level up or down reads the same. */
export function latexExamOpeningIdentity(opening: unknown): unknown {
  return typeof opening === "string"
    ? opening.replace(/^\\(bonus)?(?:question|part|subpart|subsubpart)(?![A-Za-z@])/u, "\\$1@level")
    : opening;
}

/**
 * How far past `at` TeX reads on for a points argument: spaces, comments with their line ends,
 * and one more line end. Negative, at the same distance, when a blank line ends the paragraph
 * first.
 */
function pointsGap(source: string, at: number): number {
  let cursor = at;
  // After a line end or a comment, TeX starts a new line: an empty one is a paragraph break.
  let lineStart = false;
  for (;;) {
    cursor += /^[\t ]*/u.exec(source.slice(cursor))![0].length;
    if (source[cursor] === "%") {
      const end = source.indexOf("\n", cursor);
      if (end < 0) return cursor - at;
      cursor = end + 1;
      lineStart = true;
      continue;
    }
    const lineEnd = /^\r?\n/u.exec(source.slice(cursor));
    if (!lineEnd) return cursor - at;
    if (lineStart) {
      cursor += lineEnd[0].length;
      return -(cursor + /^\s*/u.exec(source.slice(cursor))![0].length - at);
    }
    cursor += lineEnd[0].length;
    lineStart = true;
  }
}

/** `(10 points)` as the class prints it by default; the argument as written otherwise. */
function pointsText(value: string, command: string, exam: LatexExamSetup): string {
  const points = value.trim();
  if (!exam.defaultPoints || !/^\d+(?:\.\d+)?$/u.test(points)) return `[${value}]`;
  const one = points === "1";
  const name = command.startsWith("bonus")
    ? one
      ? "point (bonus)"
      : "points (bonus)"
    : one
      ? "point"
      : "points";
  return `(${points} ${name})`;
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
  const plain = new Set(["question", "part", "subpart", "subsubpart", "choice"]);
  const known = (Object.values(RULES) as ExamListRule[]).some((rule) =>
    Object.hasOwn(rule.openers, command[1]!),
  );
  return !known || (plain.has(command[1]!) && !command[2]);
}

/** HTML attributes that show an exam list's labels. */
export function latexExamListAttributes(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  const list = value as Partial<LatexExamListPresentation>;
  if (typeof list.kind !== "string") return {};
  return {
    "data-latex-exam-list": list.kind,
    ...(list.answers ? { "data-latex-exam-answers": "" } : {}),
    ...(list.emphasis === false ? { "data-latex-exam-emphasis": "unknown" } : {}),
    ...(list.titles ? { "data-latex-exam-titles": "" } : {}),
    ...(typeof list.style === "string"
      ? {
          "data-latex-exam-label": list.style,
          style: labelStyle(list),
        }
      : {}),
  };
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
  const labels = here.labels;
  return {
    ...(labels
      ? {
          "data-latex-exam-item-label": typeof labels.style === "string" ? labels.style : "none",
          ...(labels.titles ? { "data-latex-exam-item-titles": "" } : {}),
          ...(typeof labels.style === "string" ? { style: labelStyle(labels) } : {}),
        }
      : {}),
    ...(here.answers === undefined
      ? {}
      : {
          "data-latex-exam-item-answers": here.answers === null ? "unknown" : String(here.answers),
        }),
  };
}

/** HTML attributes that show an exam item's points and a correct choice. */
export function latexExamItemAttributes(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  const item = value as LatexExamItem;
  return {
    ...(item.correct ? { "data-latex-exam-correct": "" } : {}),
    ...(typeof item.title === "string" ? { "data-latex-exam-title": item.title } : {}),
    // A copy carries the opening, so a pasted item keeps its title, points and command.
    ...(typeof item.opening === "string" ? { "data-latex-exam-opening": item.opening } : {}),
    ...(typeof item.points === "string"
      ? {
          "data-latex-exam-points": "",
          style: `--scient-latex-exam-points: ${JSON.stringify(item.points)}`,
        }
      : {}),
  };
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
