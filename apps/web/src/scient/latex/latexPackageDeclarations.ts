/**
 * What a document's packages and classes declare, read as data and never executed. This module
 * interprets statements. `latexProjectContext` decides which file each load names and hands its
 * text back here, in the order TeX reads it.
 */
import { counterCommandAt } from "@scientfactory/scientex/compiler/inkCounterCommands";
import { UNREADABLE } from "@scientfactory/scientex/compiler/inkCounterSource";
import { LATEX_HEADING_COMMANDS } from "@scientfactory/scientex/latexHeadingSource";
import { latexArgumentTest, latexOpensConditional } from "./latexDocumentOwnCommands";
import {
  latexFileName,
  latexFileSpelling,
  latexLoopEnd,
  latexSourceArgument,
  latexSpacesEnd,
  latexStandardSectionStyle,
  maskLatexSource,
} from "./latexSourceSyntax";

const LOADS = new Set([
  "usepackage",
  "RequirePackage",
  "RequirePackageWithOptions",
  "LoadClass",
  "LoadClassWithOptions",
  "documentclass",
]);
/** Commands that read a file where they stand. */
export const INPUTS = new Set([
  "input",
  "@input",
  "@@input",
  "@iinput",
  "InputIfFileExists",
  "include",
]);
// A load or input inside a statement's arguments, such as a definition's body: TeX may run it.
const INNER_LOAD = /(?<!\\string\s*)\\([A-Za-z@]+)/gu;

/** The same literal file argument at a load site and inside a definition. */
export function loadArgument(text: string, clean: string, after: number, name: string) {
  const input = INPUTS.has(name);
  let at = latexSpacesEnd(text, after);
  if (!input && clean[at] === "[") {
    const end = groupEnd(clean, at, "[", "]");
    if (end === null) return null;
    at = latexSpacesEnd(text, end);
  }
  const close = groupEnd(clean, at, "{", "}");
  if (close !== null) {
    const raw = latexFileName(latexFileSpelling(text.slice(at + 1, close - 1)));
    const names = raw.replace(/^"([^"]*)"$/u, "$1");
    const end = input ? close : (groupEnd(clean, latexSpacesEnd(text, close), "[", "]") ?? close);
    return { names, end };
  }
  if (name !== "input" && name !== "@@input") return null;
  const bare = stickyAt(
    /(\\jobname(?![A-Za-z@])[^\s{}\\%"]*|"[^"\r\n]+"|[^\s{}\\%"]+)(?=[\s{}]|\\relax(?![A-Za-z@])|$)/uy,
    text,
    at,
  );
  return bare ? { names: bare[1]!.replace(/^"|"$/gu, ""), end: at + bare[0].length } : null;
}

// Text registered to run at `\\begin{document}`, after the whole preamble: up to its brace.
const AT_BEGIN =
  /\\(?:AtBeginDocument|AtEndPreamble|AfterEndPreamble|AddToHook\s*\{\s*begindocument(?:\/(?:before|end))?\s*\}(?:\s*\[[^\]]*\])?)\s*(?=\{)/uy;
// Commands that copy one command to another name: the command copied is not run.
const COPIES = new Set(["NewCommandCopy", "RenewCommandCopy", "DeclareCommandCopy", "LetLtxMacro"]);
// Commands whose arguments are a definition's body: text TeX runs only when it is called.
const BODY_DEFINERS = new Set([
  "newcommand",
  "renewcommand",
  "providecommand",
  "DeclareRobustCommand",
  "NewDocumentCommand",
  "RenewDocumentCommand",
  "ProvideDocumentCommand",
  "DeclareDocumentCommand",
  "NewExpandableDocumentCommand",
  "RenewExpandableDocumentCommand",
  "ProvideExpandableDocumentCommand",
  "DeclareExpandableDocumentCommand",
  "newrobustcmd",
  "renewrobustcmd",
  "providerobustcmd",
  "newenvironment",
  "renewenvironment",
  "NewDocumentEnvironment",
  "RenewDocumentEnvironment",
  "ProvideDocumentEnvironment",
  "DeclareDocumentEnvironment",
  "csdef",
  "csgdef",
  "csedef",
  "csxdef",
  "@namedef",
]);
// How a class built on exam prints points, labels and answers; some take no argument.
const EXAM_SETTINGS = [
  "printanswers",
  "noprintanswers",
  // The flag `\printanswers` sets, as a class sets it directly.
  "printanswerstrue",
  "printanswersfalse",
  "pointname",
  "bonuspointname",
  "pointpoints",
  "bonuspointpoints",
  "pointformat",
  "bonuspointformat",
  "bracketedpoints",
  "boxedpoints",
  "pointsinmargin",
  "pointsinleftmargin",
  "pointsinrightmargin",
  "pointsdroppedatright",
  "marksnotpoints",
  "qformat",
  "bonusqformat",
  "checkboxchar",
  "CorrectChoiceEmphasis",
];

/** The exam class's label macros and list hooks: a class changing one changes its labels. */
const EXAM_LABEL_NAME =
  /^(?:(?:question|part|subpart|subsubpart|choice|checkbox)(?:label|s?hook)|the(?:question|partno|subpart|subsubpart|choice))$/u;

/** A statement that sets an exam setting or defines an exam label. */
const EXAM_STATEMENT = new RegExp(
  `^\\\\(?:${EXAM_SETTINGS.join("|")})(?![A-Za-z@])|^\\\\(?:newcommand|renewcommand|providecommand|[gex]?def)\\*?\\s*\\{?\\s*\\\\(?:${EXAM_LABEL_NAME.source.slice(1, -1)})(?![A-Za-z@])`,
  "u",
);

/** The exam class's label macros, read when they print a counter between literal text. */
const EXAM_LABEL =
  /^\\(?:re)?newcommand\*?\s*\{?\s*\\(?:questionlabel|partlabel|subpartlabel|subsubpartlabel|choicelabel|the(?:question|partno|subpart|subsubpart|choice))\s*\}?\s*\{(?:[^\\{}#%$&_^~]*\\the[a-z]+[^\\{}#%$&_^~]*|\\(?:arabic|alph|Alph|roman|Roman)\s*\{[a-z]+\})\}$/u;

// What a package can tell Visual: statements, their styles, new commands and literal names.
const PACKAGE_DECLARATIONS = new Set([
  "newtheorem",
  "newmdtheoremenv",
  "spnewtheorem",
  "declaretheorem",
  "newtheoremstyle",
  "declaretheoremstyle",
  "theoremstyle",
  "newcommand",
  "providecommand",
  "renewcommand",
  "def",
  "DeclareMathOperator",
  "numberwithin",
  "PassOptionsToClass",
  ...EXAM_SETTINGS,
]);

/** `pattern`, a sticky expression, matched where `at` stands in `text`, however far it reads. */
function stickyAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

/** The end of a balanced group opening at `from`, or null. */
function groupEnd(text: string, from: number, open: string, close: string): number | null {
  if (text[from] !== open) return null;
  let depth = 0;
  for (let at = from; at < text.length; at++) {
    const character = text[at];
    if (character === "\\") at++;
    else if (character === open) depth++;
    else if (character === close && --depth === 0) return at + 1;
  }
  return null;
}

/**
 * Opening braces that nothing closes before the file ends. TeX reads such a file otherwise, as
 * where a class makes `%` a letter, so they hold no group around what follows.
 */
function unclosedBraces(clean: string): ReadonlySet<number> {
  const open: number[] = [];
  for (const { 0: token, index } of clean.matchAll(/\\[^]|[{}]/gu))
    if (token === "{") open.push(index);
    else if (token === "}") open.pop();
  return new Set(open);
}

// Commands that change a command, an environment or a counter a package may have declared.
const TOUCHES = new Set([
  "newenvironment",
  "renewenvironment",
  "let",
  "gdef",
  "edef",
  "xdef",
  "DeclareRobustCommand",
  "setcounter",
  "addtocounter",
  "stepcounter",
  "refstepcounter",
  "counterwithin",
  "counterwithout",
]);
const ENVIRONMENT_DECLARATIONS = new Set([
  "newtheorem",
  "newmdtheoremenv",
  "spnewtheorem",
  "declaretheorem",
  "newenvironment",
  "renewenvironment",
]);
const COUNTER_CHANGES = new Set([
  "setcounter",
  "addtocounter",
  "stepcounter",
  "refstepcounter",
  "counterwithin",
  "counterwithout",
  "numberwithin",
]);

/**
 * What a statement declares or changes, by kind: `c:` a command, `e:` an environment (also the
 * commands `\name` and `\endname` it is made of), `n:` a counter (also its `\thename`).
 */
function touchedNames(command: string, clean: string, at: number): string[] {
  const named = stickyAt(
    /\s*(?:\[[^\]]*\]\s*)?(?:\\([A-Za-z@]+)|\{\s*\\([A-Za-z@]+)\s*\}|\{\s*([A-Za-z@]+\*?)\s*\})/uy,
    clean,
    at,
  );
  if (!named) return [];
  const plain = named[3];
  if (plain !== undefined) {
    if (ENVIRONMENT_DECLARATIONS.has(command))
      return command.startsWith("new") && command !== "newenvironment"
        ? [`e:${plain}`, `n:${plain}`]
        : [`e:${plain}`];
    return COUNTER_CHANGES.has(command) ? [`n:${plain}`] : [];
  }
  const name = (named[1] ?? named[2])!;
  return [
    `c:${name}`,
    `e:${name}`,
    ...(name.startsWith("end") ? [`e:${name.slice(3)}`] : []),
    ...(name.startsWith("the") ? [`n:${name.slice(3)}`] : []),
  ];
}

/**
 * Where the body of a definition starting after `name` ends: `\\def\\name#1{…}`, a definer whose
 * arguments are the body, or an expl3 `\\cs_set:Npn \\name #1 {…}`. Null for any other command.
 */
function bodyEnd(name: string, clean: string, after: number): number | null {
  let at = after;
  if (name === "cs" || /^[egx]?def$/u.test(name)) {
    const head =
      name === "cs"
        ? stickyAt(
            /_(?:new|g?set)(?:_protected)?(?:_nopar)?:[Nc]p?[nx]\s*(?:\\[A-Za-z_:@]+|\{[^{}]*\})[^{]*/uy,
            clean,
            at,
          )
        : stickyAt(/\s*\\(?:[A-Za-z@]+|[^\r\n])[^{]*/uy, clean, at);
    if (!head) return null;
    return groupEnd(clean, at + head[0].length, "{", "}");
  }
  if (!BODY_DEFINERS.has(name)) return null;
  at += stickyAt(/\s*\*?/uy, clean, at)![0].length;
  // The name, an xparse argument specification where applicable, and one or two
  // bodies. Optional argument counts/defaults do not consume a required group.
  let required = 2 + Number(name.includes("Document")) + Number(/environment$/iu.test(name));
  let first = true;
  while (required > 0) {
    at += stickyAt(/\s*/uy, clean, at)![0].length;
    const bare = first ? stickyAt(/\\(?:[A-Za-z@]+|[^\r\n])/uy, clean, at) : null;
    const optional = clean[at] === "[";
    const close = bare
      ? at + bare[0].length
      : optional
        ? groupEnd(clean, at, "[", "]")
        : groupEnd(clean, at, "{", "}");
    if (close === null) return null;
    if (!optional) required--;
    first = false;
    at = close;
  }
  return at;
}

/** The counters whose printed form a package's literal statements can set. */
const numberedCounter = (key: string) => /^c:the(equation|figure|table)$/u.exec(key)?.[1];
/** The standard heading a key names. */
const headingName = (key: string) =>
  key.startsWith("c:") && LATEX_HEADING_COMMANDS.includes(key.slice(2)) ? key.slice(2) : undefined;
/** Commands that change which counters restart another, where they stand. */
const RESTARTS = new Set([
  "numberwithin",
  "counterwithin",
  "counterwithout",
  "@addtoreset",
  "@removefromreset",
]);
/** Commands that give a name the body written after them. */
const DEFINES = /^(?:(?:re)?newcommand|DeclareRobustCommand|g?def)$/u;

/** A statement that leaves a declared name unknown, read the way Visual's readers read it. */
function unknownDeclaration(key: string): string {
  const name = key.slice(2);
  // An empty format would print as nothing, and a panel's letter would then stand alone.
  if (numberedCounter(key)) return `\\renewcommand{\\${name}}{${UNREADABLE}}`;
  if (key.startsWith("e:")) return `\\renewenvironment{${name}}{}{}`;
  if (key.startsWith("n:")) return `\\setcounter{${name}}{0}`;
  return `\\let\\${name}\\relax`;
}

/** Internal commands the counter reader follows. */
const COUNTER_PRIMITIVES = /^\\@(?:startsection|addtoreset|removefromreset)$/u;

/** A package reads @ as a letter. Keep the primitives of numbering intact for the
 * counter reader and hide other internal names from ordinary command lookup. */
export function hideInternalNames(text: string) {
  return text.replace(/\\[A-Za-z@]*@[A-Za-z@]*/gu, (name) =>
    COUNTER_PRIMITIVES.test(name) ? name : name.replaceAll("@", "atZ"),
  );
}

/** A local class can reset counters on entry to a heading, including a
 * starred heading. Only admit a literal prefix and the standard six
 * arguments. The counter reader owns execution order and numbering. */
function numberingDeclaration(statement: string): boolean {
  const head = /^\\(?:renewcommand\*?|g?def)\s*(?:\{\s*\\([A-Za-z]+)\s*\}|\\([A-Za-z]+))/u.exec(
    statement,
  );
  if (!head) return false;
  const body = latexSourceArgument(statement, head[0].length);
  if (!body || body.end !== statement.length) return false;
  const command = head[1] ?? head[2]!;
  if (/^the(?:equation|figure|table)$/u.test(command))
    return /^(?:[ .()-]|\\the(?:chapter|section|subsection)|\\(?:arabic|[Aa]lph|[Rr]oman)\{[A-Za-z]+\})+$/u.test(
      body.value,
    );
  const template = body.value.replace(/^(?:\s*\\setcounter\s*\{[A-Za-z]+\}\s*\{-?\d+\})+/u, "");
  return latexStandardSectionStyle(command, template.trim());
}

/** A counter that a heading's style starts again. */
const STYLE_RESTART = /\\setcounter\s*\{([A-Za-z]+)\}\s*\{0\}/gu;

/** Whether a package statement made for certain is one Visual reads as data. */
function readableDeclaration(name: string, command: string, statement: string): boolean {
  if (name === "renewcommand" && numberingDeclaration(statement)) return true;
  // A package's internal commands, and commands that run TeX code, are its own business.
  if (
    ["newcommand", "providecommand", "renewcommand", "def", "DeclareMathOperator"].includes(name) &&
    (/@/u.test(statement) ||
      /\\(?:[egx]?def|let|if[A-Za-z]*|fi|else|csname|expandafter|catcode|futurelet|afterassignment)(?![A-Za-z])/u.test(
        statement.slice(command.length).replace(/^\s*\*?\s*\{?\s*\\[A-Za-z@]+/u, ""),
      ))
  )
    return false;
  if (EXAM_LABEL.test(statement)) return true;
  if (["renewcommand", "def"].includes(name)) {
    // Only a literal name such as `\lemmaname`; a package's redefinition of anything else
    // would change what Visual shows for every document using it.
    const body = /\{([^{}]*)\}$/u.exec(statement)?.[1];
    if (body === undefined || /[\\#%$&_^~]/u.test(body) || /\]\s*\{[^{}]*\}$/u.test(statement))
      return false;
    if (name === "def" && !/^\\def\s*\\[A-Za-z@]+\s*\{/u.test(statement)) return false;
  }
  return true;
}

// A class may read a count register directly. Only normalize the setup
// copy. A longer private control word must never match a known register.
const REGISTER = /\\(?:@(arabic|[Rr]oman|[Aa]lph)|number|the)\s*\\c@([A-Za-z]+)(?![A-Za-z@])/gu;

// Interpret once, after nested loads have been located in the original text.
// A package can supply positive evidence only for the exact declaration
// emitted to the reader. The author's source already reaches it verbatim.
function readDeclaration(
  name: string,
  command: string,
  raw: string,
  touched: readonly string[],
  certain: boolean,
  own: boolean,
) {
  const format = DEFINES.test(name) ? touched.find(numberedCounter) : undefined;
  const statement =
    !own && format
      ? raw.replace(
          REGISTER,
          (_, style: string | undefined, counter: string) =>
            "\\" + (style ?? "arabic") + "{" + counter + "}",
        )
      : raw;
  const emit =
    certain &&
    (format
      ? numberingDeclaration(statement)
      : PACKAGE_DECLARATIONS.has(name) && readableDeclaration(name, command, statement));
  return {
    name,
    statement,
    touched,
    emit,
    certain: own ? certain : emit,
    unresolved: !own && !emit ? format : undefined,
  };
}

/**
 * What a class option declaration tells the exam setup: `\DeclareOption{name}{}` for an option
 * the class handles itself, `\PassOptionsToClass{\CurrentOption}{exam}` for a class passing
 * every other option on, and `\DeclareOption*{}` when the rest go anywhere else.
 */
function optionDeclaration(statement: string, certain: boolean): string {
  const named = /^\\DeclareOption\s*\{\s*([^{}\s]+)\s*\}/u.exec(statement);
  if (named && certain) return `\\DeclareOption{${named[1]}}{}`;
  const forwarded =
    /^\\DeclareOption\s*\*\s*\{\s*\\PassOptionsToClass\s*\{\s*\\CurrentOption\s*\}\s*\{\s*exam\s*\}\s*\}$/u;
  return certain && forwarded.test(statement)
    ? "\\PassOptionsToClass{\\CurrentOption}{exam}"
    : "\\DeclareOption*{}";
}

/**
 * Read a load or input statement where it stands: the text to place after it, the declarations
 * of the files it reads. `names` is null when no name is written; `certain` when the statement
 * is made outside every group, condition and definition; `body` when it stands in a definition's
 * body, which the reading does not run: a name it cannot read there adds nothing.
 */
export type LoadAt = (
  command: string,
  names: string | null,
  certain: boolean,
  body?: boolean,
  classOptions?: readonly string[],
) => string;

/** Keep `text` registered for `\\begin{document}` to read there; `maybe` when it may not run. */
export type DeferAt = (text: string, maybe: boolean) => void;

/** A counter a form prints, by its own form or its value. */
const PRINTED =
  /\\(?:the|c@|(?:@?(?:arabic|[Aa]lph|[Rr]oman)|fnsymbol|value)\s*\{\s*)([A-Za-z]+)/gu;
/** What restarts a counter, as `\numberwithin` and `\@addtoreset` say. */
interface Restart {
  readonly name: string;
  readonly parent: string;
  readonly removes?: boolean;
  /** Whether it also sets how the counter prints. */
  readonly prints?: boolean;
}

/**
 * What the reading knows of equation, figure and table numbers. A printed form holds from where
 * it is written, and a later one replaces it. Restarts add up instead: one made before a printed
 * form still acts after it, whoever wrote either.
 */
class NumberingClaims {
  /** The other counters each form prints, for the forms made since the last unknown file. */
  private readonly forms = new Map<string, readonly string[]>();
  /** The counters that restart each counter, and whether they certainly do. */
  private readonly restarts = new Map<string, Map<string, boolean>>();

  print(counter: string, definition: string) {
    const printed = Array.from(definition.matchAll(PRINTED), (match) => match[1]!);
    this.forms.set(
      counter,
      printed.filter((name) => name !== counter),
    );
  }

  hasForm(counter: string): boolean {
    return this.forms.has(counter);
  }

  forgetForm(counter: string) {
    this.forms.delete(counter);
  }

  /** An unknown file may have replaced every form made so far. */
  forgetForms() {
    this.forms.clear();
  }

  /** Follows a restart that is made, or one that only may be. */
  restart({ name, parent, removes = false, prints = false }: Restart, certain: boolean) {
    const parents = this.restarts.get(name) ?? new Map<string, boolean>();
    this.restarts.set(name, parents);
    if (certain && removes) parents.delete(parent);
    else if (certain) parents.set(parent, true);
    else if (parents.has(parent) === removes) parents.set(parent, false);
    if (!prints) return;
    if (certain) this.forms.set(name, removes ? [] : [parent]);
    else this.forms.delete(name);
  }

  /**
   * The counters whose number cannot be told. A form that prints another counter needs to know
   * whether that one restarts it. After an unknown file only a certain restart settles it, since
   * that file may have made one. A plain form counts on, as the class's own does.
   */
  unsettled(uncertain: boolean): string[] {
    return [...this.forms].flatMap(([counter, printed]) => {
      const parents = this.restarts.get(counter);
      const settled =
        !Array.from(parents?.values() ?? []).includes(false) &&
        printed.every((parent) => parents?.get(parent) ?? !uncertain);
      return settled ? [] : [counter];
    });
  }
}

/** A command that says what restarts a counter, with both names literal. */
function restartAt(name: string, clean: string, after: number) {
  if (!RESTARTS.has(name)) return undefined;
  const star = stickyAt(/\s*\*/uy, clean, after);
  const read = counterCommandAt(clean, name, after + (star?.[0].length ?? 0), false, !!star);
  if (read?.change.kind !== "within") return undefined;
  const { change, end } = read;
  const literal = [change.name, change.parent].every((one) => /^[A-Za-z]+$/u.test(one));
  return literal ? { change, end } : undefined;
}

/** How a text is read, and what its loads and hooks are given to. */
export interface DeclarationReading {
  /** The document's own text, kept whole. A package's keeps only what it declares. */
  readonly own?: boolean;
  /** Text TeX only may read: it declares nothing, but what it changes still counts. */
  readonly maybe?: boolean;
  readonly load?: LoadAt;
  readonly defer?: DeferAt | undefined;
  /** The options the document gives the class it loads here. */
  readonly classOptions?: readonly string[] | undefined;
  /** Whether a literal include names no project file. */
  readonly absentInclude?: (name: string) => boolean;
}

/** The declarations of a project, in the order TeX makes them. One is made for each reading. */
export class ProjectDeclarations {
  /** Names declared so far: `c:` commands, `e:` environments, `n:` counters. A file that changes
   * one of them later invalidates it. */
  private readonly declared = new Set<string>();
  private readonly numbering = new NumberingClaims();
  /** The counters that a heading's literal style sets before the heading. */
  private readonly styleSets = new Map<string, readonly string[]>();
  /** The project's own text. */
  private readonly project: () => string;

  constructor(project: () => string) {
    this.project = project;
  }

  declaresCommand(name: string): boolean {
    return this.declared.has("c:" + name);
  }

  /** TeX reads a file here that Visual cannot know. */
  unknownFile() {
    this.numbering.forgetForms();
  }

  /** What is not known once everything is read; `uncertain` after an unknown file. */
  unsettled(uncertain: boolean): string {
    const lost = new Set(
      this.numbering
        .unsettled(uncertain)
        .map((counter) => `c:the${counter}`)
        .filter(numberedCounter),
    );
    // An unknown file can change other declarations even where they are made later, at
    // begin-document. A heading's literal style numbers as the class's own heading does.
    if (uncertain)
      for (const key of this.declared) {
        const counter = numberedCounter(key);
        if (counter ? !this.numbering.hasForm(counter) : !headingName(key)) lost.add(key);
      }
    return lost.size ? `\n${[...lost].map(unknownDeclaration).join("\n")}\n` : "";
  }

  /** Follows what a statement does to numbers, whether or not it is read as data. */
  private number({ name, statement, touched, certain }: ReturnType<typeof readDeclaration>) {
    if (name === "providecommand") return;
    for (const key of touched) {
      const counter = numberedCounter(key);
      if (counter && certain && DEFINES.test(name)) this.numbering.print(counter, statement);
      else if (counter) this.numbering.forgetForm(counter);
      const parent = headingName(key);
      if (!parent) continue;
      // A style that sets a counter to zero restarts it, until another style replaces it.
      for (const set of this.styleSets.get(parent) ?? [])
        this.numbering.restart({ name: set, parent, removes: true }, certain);
      if (!certain) {
        // A class may reset a counter inside a conditional heading definition.
        // The section prefix can be readable even when this code is not.
        for (const set of statement.matchAll(/\\setcounter\s*\{([A-Za-z]+)\}/gu))
          this.numbering.restart({ name: set[1]!, parent }, false);
        continue;
      }
      const sets = Array.from(statement.matchAll(STYLE_RESTART), (match) => match[1]!);
      this.styleSets.set(parent, sets);
      for (const set of sets) this.numbering.restart({ name: set, parent }, true);
    }
  }

  /**
   * Read `text` in order, noting what it declares. Each file it loads or inputs is read at that
   * statement, so what it declares is known to the statements after it.
   */
  read(text: string, reading: DeclarationReading = {}): string {
    return this.readText(text, reading, false);
  }

  /** `option` for the body of an option the document may not pass, which restarts nothing yet. */
  private readText(text: string, reading: DeclarationReading, option: boolean): string {
    const {
      own = false,
      maybe = false,
      load = () => "",
      defer,
      classOptions,
      absentInclude,
    } = reading;
    const { declared, project } = this;
    const clean = maskLatexSource(text, { literals: true });
    const kept: string[] = [];
    const deferred: string[] = [];
    const selected = new Map<string, string>();
    let ownText = "";
    let cursor = 0;
    const tokens = /\\([A-Za-z@]+|[^\r\n])|[{}]/gu;
    const unclosed = unclosedBraces(clean);
    let depth = 0;
    let conditional = 0;
    let stop = clean.length;
    // Definition bodies reach this far: a load in one runs only when the definition is called.
    let bodies = 0;
    const examItself = /\\ProvidesClass\s*\{\s*exam\s*\}/u.test(clean);
    let token: RegExpExecArray | null;
    while ((token = tokens.exec(clean)) && token.index < stop) {
      if (token[0] === "{" || token[1] === "begingroup") {
        if (!unclosed.has(token.index)) depth++;
        continue;
      }
      if (token[0] === "}" || token[1] === "endgroup") {
        depth = Math.max(0, depth - 1);
        continue;
      }
      const name = token[1] ?? "";
      const after = token.index + token[0].length;
      if (name === "string") {
        // `\\string\\input` is the command's name as characters, not a command.
        const next = stickyAt(/\\(?:[A-Za-z@]+|[^\r\n])|[^\\]/uy, clean, after);
        if (next) tokens.lastIndex = next.index + next[0].length;
        continue;
      }
      const definitionEnd = bodyEnd(name, clean, after);
      bodies = Math.max(bodies, definitionEnd ?? 0);
      const hook = defer && token.index >= bodies ? stickyAt(AT_BEGIN, clean, token.index) : null;
      const hookEnd = hook ? groupEnd(clean, token.index + hook[0].length, "{", "}") : null;
      // Registered at the file's own level, read at `\\begin{document}`; in the document's own
      // text a hook that may not run stays where it is.
      if (hook && hookEnd !== null && !(own && (maybe || depth > 0 || conditional > 0))) {
        defer!(
          text.slice(token.index + hook[0].length + 1, hookEnd - 1),
          maybe || depth > 0 || conditional > 0,
        );
        if (own) {
          ownText += text.slice(cursor, token.index);
          cursor = hookEnd;
        }
        tokens.lastIndex = hookEnd;
        continue;
      }
      if (COPIES.has(name)) {
        const copy = stickyAt(/(?:\s*\{?\s*\\(?:[A-Za-z@]+|[^\r\n])\s*\}?){2}/uy, clean, after);
        if (copy) tokens.lastIndex = copy.index + copy[0].length;
        continue;
      }
      if (name === "newif") {
        // The flag it declares is not opened here; its name is read past spaces and comments.
        const flag = stickyAt(/\\([A-Za-z@]+)/uy, clean, latexSpacesEnd(text, after));
        if (flag) tokens.lastIndex = flag.index + flag[0].length;
        // A package's flag named as an argument test: the document's setup declares it too.
        if (flag && !own && latexArgumentTest(flag[1]!)) kept.push(`\\newif\\${flag[1]}`);
        continue;
      }
      if (name === "loop") {
        const loopEnd = latexLoopEnd(clean, after);
        if (loopEnd === null) conditional++;
        else tokens.lastIndex = loopEnd;
        continue;
      }
      if (latexOpensConditional(name, text, after, project)) {
        conditional++;
        continue;
      }
      if (name === "fi") {
        conditional = Math.max(0, conditional - 1);
        continue;
      }
      if (!own && depth === 0 && conditional === 0 && name === "endinput") {
        // TeX reads the rest of this line, then stops reading the file.
        const lineEnd = clean.slice(after).search(/[\r\n]/u);
        if (lineEnd < 0) break;
        stop = Math.min(stop, after + lineEnd);
        continue;
      }
      if (name === "ProcessOptions" && classOptions && selected.size) {
        // The starred form processes options in the order the document passed them.
        const order = stickyAt(/\s*\*/uy, clean, after) ? classOptions : selected.keys();
        for (const key of order) {
          const body = selected.get(key);
          if (body === undefined) continue;
          selected.delete(key);
          // The empty declaration already records who consumes this option.
          // Its selected body executes here. Wrapping it in another declaration
          // would hide the restart from the counter reader.
          kept.push(
            this.readText(
              body,
              { load, maybe: maybe || depth > 0 || conditional > 0, defer },
              option,
            ),
          );
        }
        continue;
      }
      if (INPUTS.has(name) || LOADS.has(name)) {
        const argument = loadArgument(text, clean, after, name);
        const end = argument?.end ?? after;
        tokens.lastIndex = end;
        const certain = !maybe && depth === 0 && conditional === 0 && token.index >= bodies;
        const request = /^\\[A-Za-z]+\s*(?:\[([^\]]*)\]\s*)?\{([^{}]*)\}/u.exec(
          clean.slice(token.index, end),
        );
        const options =
          name === "documentclass" && certain && request && !/[\\{}]/u.test(request[1] ?? "")
            ? (request[1] ?? "").split(",").map((value) => value.trim())
            : undefined;
        const inserted = load(
          name,
          argument?.names ?? null,
          certain,
          token.index < bodies,
          options,
        );
        if (own) {
          // A literal include with no project file reads nothing. Mask it only in the
          // reader's setup, keeping the physical command and dependency watch intact.
          const omit =
            name === "include" &&
            certain &&
            !inserted &&
            request &&
            /^\\include\s*\{[A-Za-z0-9_-]+\}$/u.test(text.slice(token.index, end)) &&
            absentInclude?.(request[2]!);
          ownText += omit
            ? text.slice(cursor, token.index) + " ".repeat(end - token.index)
            : text.slice(cursor, end) + inserted;
          cursor = end;
        } else {
          if (certain && argument && LOADS.has(name) && name !== "documentclass")
            kept.push(clean.slice(token.index, end));
          if (inserted) kept.push(inserted.replace(/\n$/u, ""));
        }
        continue;
      }
      // Restarts hold outside the group they are made in, whatever the counter prints.
      const restart = option ? undefined : restartAt(name, clean, after);
      if (restart && token.index >= bodies) {
        const certain = !maybe && depth === 0 && conditional === 0;
        if (certain) {
          this.numbering.restart(restart.change, true);
          if (!own) kept.push(clean.slice(token.index, restart.end));
          tokens.lastIndex = Math.max(tokens.lastIndex, restart.end);
          continue;
        }
        // The counter reader follows the document's own conditions itself.
        if (!own) this.numbering.restart(restart.change, false);
      }
      if (
        !PACKAGE_DECLARATIONS.has(name) &&
        !TOUCHES.has(name) &&
        name !== "DeclareOption" &&
        (name !== "AtBeginDocument" || own)
      )
        continue;
      // The command, an optional star, a defined name and its bracket and brace groups.
      let end = after;
      const star = stickyAt(/\s*\*/uy, clean, end);
      if (star) end += star[0].length;
      const touched = touchedNames(name, clean, end);
      // A package's own argument test: the document's setup lets it to something unknown.
      const test = own ? undefined : touched.find((key) => latexArgumentTest(key.slice(2)));
      if (test) kept.push(`\\let\\${test.slice(2)}\\relax`);
      const defined = stickyAt(/\s*\\[A-Za-z@]+/uy, clean, end);
      // An exam setting names no command: `\printanswers\fi` is two statements.
      if (defined && name !== "theoremstyle" && !EXAM_SETTINGS.includes(name))
        end += defined[0].length;
      // `\\let\\name\\input` names the command it copies; it does not run it.
      if (name === "let")
        end += stickyAt(/\s*=?\s*(?:\\(?:[A-Za-z@]+|[^\r\n])|[^\s\\])?/uy, clean, end)![0].length;
      let groups = 0;
      for (; groups < 10 && end < (definitionEnd ?? clean.length); groups++) {
        const space = stickyAt(/\s*/uy, clean, end)![0].length;
        const open = clean[end + space];
        const close =
          open === "{"
            ? groupEnd(clean, end + space, "{", "}")
            : open === "["
              ? groupEnd(clean, end + space, "[", "]")
              : null;
        if (close === null) break;
        end = close;
      }
      end = definitionEnd ?? end;
      tokens.lastIndex = Math.max(tokens.lastIndex, end);
      const raw = clean.slice(token.index, end);
      // An exam setting such as `\printanswers` takes no argument.
      const certain =
        !maybe && depth === 0 && conditional === 0 && (groups > 0 || EXAM_SETTINGS.includes(name));
      // Loads and inputs in its arguments, such as a definition's body, run only maybe.
      if (!(name === "DeclareOption" && certain && classOptions && !examItself && !star))
        for (const inner of raw.slice(token[0].length).matchAll(INNER_LOAD)) {
          const command = inner[1]!;
          if (!INPUTS.has(command) && !LOADS.has(command)) continue;
          const argument = loadArgument(
            text,
            clean,
            after + inner.index + inner[0].length,
            command,
          );
          if (!argument || argument.end > end) continue;
          const inserted = load(command, argument.names, false, definitionEnd !== null);
          if (own) {
            ownText += text.slice(cursor, end) + inserted;
            cursor = end;
          } else if (inserted) kept.push(inserted.replace(/\n$/u, ""));
        }
      const declaration = readDeclaration(name, token[0], raw, touched, certain, !!own);
      const { statement, emit, unresolved } = declaration;
      if (!option) this.number(declaration);
      if (!option && unresolved) {
        declared.add(unresolved);
        kept.push(unknownDeclaration(unresolved));
        continue;
      }
      if (emit) {
        kept.push(statement);
        for (const key of touched)
          if (key.startsWith("c:") || ENVIRONMENT_DECLARATIONS.has(name)) declared.add(key);
        continue;
      }
      // An exam label or setting the class may change, or changes in a way Visual cannot read,
      // stays unknown rather than leaving the class's default in place.
      if (name === "DeclareOption") {
        const option = /^\\DeclareOption\s*\{\s*([^{}\s]+)\s*\}\s*\{([^]*)\}$/u.exec(statement);
        // An option registers hooks only when the class processes it.
        if (option && certain && classOptions && !examItself) {
          if (classOptions.includes(option[1]!)) selected.set(option[1]!, option[2]!);
          kept.push(optionDeclaration(statement, true));
          continue;
        }
        // Without a known option list a hook can invalidate a setting but cannot prove one.
        for (const at of statement.matchAll(
          /\\(?=AtBeginDocument|AtEndPreamble|AfterEndPreamble|AddToHook)/gu,
        )) {
          const optionHook = defer ? stickyAt(AT_BEGIN, statement, at.index) : null;
          const optionEnd = optionHook
            ? groupEnd(statement, at.index + optionHook[0].length, "{", "}")
            : null;
          if (optionEnd !== null)
            defer!(
              text.slice(token.index).slice(at.index + optionHook![0].length + 1, optionEnd - 1),
              true,
            );
        }
        // Which of the document's class options reach exam: an option the class declares does
        // what its code says, read like any other source (the exam setup applies it only when
        // the document passes it); the others go to exam only when the class passes them on.
        if (!examItself)
          kept.push(
            option && certain
              ? `\\DeclareOption{${option[1]}}{\n${this.readText(option[2]!, {}, true)}}`
              : optionDeclaration(statement, certain),
          );
        continue;
      }
      if (name === "AtBeginDocument") {
        // The exam settings and labels the document sets as it begins, read after the preamble;
        // a hook that may not run is read in place, as uncertain.
        const body = /^\\AtBeginDocument\s*\{([^]*)\}$/u.exec(statement)?.[1];
        if (!certain || body === undefined) tokens.lastIndex = after;
        else
          deferred.push(
            ...this.readText(body, { maybe }, option)
              .split("\n")
              .filter((line) => EXAM_STATEMENT.test(line)),
          );
        continue;
      }
      if (name === "PassOptionsToClass" && !certain) {
        // Options passed on only sometimes leave what reaches the class unknown.
        if (!examItself) kept.push("\\DeclareOption*{}");
        continue;
      }
      // The class itself, kept beside a document, sets the defaults Visual already knows.
      const examLabel = examItself
        ? undefined
        : touched.find((key) => key.startsWith("c:") && EXAM_LABEL_NAME.test(key.slice(2)));
      if (examLabel) {
        // Made for certain, it reads as TeX reads it (a hook that only sets lengths changes no
        // label); otherwise the label is unknown.
        kept.push(certain ? statement : `\\renewcommand{\\${examLabel.slice(2)}}{\\relax}`);
        continue;
      }
      if (!examItself && EXAM_SETTINGS.includes(name)) {
        kept.push(`\\iftrue${statement}\\fi`);
        continue;
      }
      // A change Visual does not read to something the package declared before: what it
      // declared no longer holds. Made for certain, it stays as written, as TeX reads it;
      // otherwise the name becomes unknown.
      const invalidated = touched.filter((key) => declared.has(key));
      if (invalidated.length === 0) continue;
      if (certain && name !== "let") kept.push(statement);
      else
        // A heading restyled in a way not read is still one, numbered as before.
        kept.push(...invalidated.filter((key) => !headingName(key)).map(unknownDeclaration));
    }
    if (own) return ownText + text.slice(cursor);
    kept.push(...deferred.filter(Boolean));
    return kept.join("\n") + (kept.length ? "\n" : "");
  }
}
