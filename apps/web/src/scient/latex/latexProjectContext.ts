import type { ScientLatexIncludeCommands } from "@t3tools/contracts";
import { latexRedefinesIncludes } from "@scientfactory/scient-document/latex";
import { latexArgumentTest, latexOpensConditional } from "./latexDocumentOwnCommands";
import {
  assembleVisualProject,
  latexPathDirectory,
  latexProjectText,
  resolveLatexPath,
  type VisualProjectAssemblyOptions,
  type VisualProjectDocument,
  type VisualProjectFile,
} from "./latexProjectVisual";
import {
  latexDocumentBoundary,
  latexLoopEnd,
  latexPreambleEnd,
  maskLatexSource,
} from "./latexSourceSyntax";

/** Declarations a document's other files make for it, read as data and never executed. */
export interface VisualProjectContext {
  /**
   * The document with its preamble as TeX sees it: a subfile's main preamble and the local
   * packages and classes it loads, in place. Only read for declarations; never written.
   */
  readonly setupSource: string;
  /** Files read only for declarations. */
  readonly paths: readonly string[];
  /** Files to read before the context is complete. */
  readonly missing: readonly string[];
  /** Files looked for and known not to be there; one created later changes the context. */
  readonly absent: readonly string[];
  /**
   * Local packages and classes loaded for certain: by a literal statement outside every group
   * and condition, in the document's own preamble or in a package loaded so. A save may write
   * them.
   */
  readonly owned: readonly string[];
  /**
   * A package or class loaded, or the main document a subfile is read with, may change how
   * TeX finds inputs: it could not be read, or it or a file it reads sets the search path or
   * changes an include command.
   */
  readonly changesIncludes: boolean;
  /** Project files the local packages read themselves, at any depth. */
  readonly packageInputs: readonly string[];
  /**
   * Names those packages build at run time, as their literal pieces in order, a bare extension
   * left out. One with no piece left names no file Visual can tell.
   */
  readonly builtPackageInputs: readonly (readonly string[])[];
}

const PACKAGE_LIMIT = 64;
// A file a package reads itself: the name braced, quoted or bare, or an import's two parts.
const PACKAGE_INPUT =
  /\\(?:sub)?(?:import|inputfrom|includefrom)\*?\s*\{([^{}]*)\}\s*\{([^{}]*)\}|\\(?:input|include|subfile|subfileinclude|InputIfFileExists|@input|@iinput|@@input)(?![A-Za-z@])\s*(?:\{([^{}]*)\}|"([^"]*)"|([^\s{}"%]+))/gu;
const LOADS = new Set(["usepackage", "RequirePackage", "LoadClass", "documentclass"]);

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
function touchedNames(command: string, following: string): string[] {
  const named =
    /^\s*(?:\[[^\]]*\]\s*)?(?:\\([A-Za-z@]+)|\{\s*\\([A-Za-z@]+)\s*\}|\{\s*([A-Za-z@]+\*?)\s*\})/u.exec(
      following,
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

/** A statement that leaves a declared name unknown, read the way Visual's readers read it. */
function unknownDeclaration(key: string): string {
  const name = key.slice(2);
  if (key.startsWith("e:")) return `\\renewenvironment{${name}}{}{}`;
  if (key.startsWith("n:")) return `\\setcounter{${name}}{0}`;
  return `\\let\\${name}\\relax`;
}

/** Whether a package statement made for certain is one Visual reads as data. */
function readableDeclaration(name: string, command: string, statement: string): boolean {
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
 * Read a load statement where it stands: the text to place after it, the declarations of the
 * files it loads. `names` is null when they are not literal; `certain` when the statement is made
 * outside every group and condition.
 */
type LoadAt = (command: string, names: string | null, certain: boolean) => string;

/**
 * The declarations of a package or class Visual can read, as preamble text: each made at the
 * top level and unconditionally, in order; the rest is package code Visual never runs.
 * `declared` holds what earlier files declared, in load order, so a later change to it counts.
 */
export function readablePackageDeclarations(
  text: string,
  declared: Set<string> = new Set(),
): string {
  return readDeclarations(text, declared, false, () => text);
}

/**
 * Read `text` in order, a package's or the document's own (`own`: kept whole), noting what it
 * declares. Each package it loads is read at its load statement, so what it declares is known
 * to the statements after it. `project` is the project's own text.
 */
function readDeclarations(
  text: string,
  declared: Set<string>,
  own: boolean,
  project: () => string,
  load: LoadAt = () => "",
): string {
  const clean = maskLatexSource(text, { literals: true });
  const kept: string[] = [];
  let ownText = "";
  let cursor = 0;
  const tokens = /\\([A-Za-z@]+|[^\r\n])|[{}]/gu;
  let depth = 0;
  let conditional = 0;
  let stop = clean.length;
  const examItself = /\\ProvidesClass\s*\{\s*exam\s*\}/u.test(clean);
  let token: RegExpExecArray | null;
  while ((token = tokens.exec(clean)) && token.index < stop) {
    if (token[0] === "{" || token[1] === "begingroup") {
      depth++;
      continue;
    }
    if (token[0] === "}" || token[1] === "endgroup") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    const name = token[1] ?? "";
    const after = token.index + token[0].length;
    if (name === "newif") {
      // The flag it declares is not opened here.
      const flag = /^\s*\\([A-Za-z@]+)/u.exec(clean.slice(after, after + 256));
      if (flag) tokens.lastIndex = after + flag[0].length;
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
    if (
      !PACKAGE_DECLARATIONS.has(name) &&
      !TOUCHES.has(name) &&
      !LOADS.has(name) &&
      name !== "DeclareOption"
    )
      continue;
    // The command, an optional star, a defined name and its bracket and brace groups.
    let end = after;
    const star = /^\s*\*/u.exec(clean.slice(end, end + 64));
    if (star) end += star[0].length;
    const touched = touchedNames(name, clean.slice(end, end + 256));
    // A package's own argument test: the document's setup lets it to something unknown.
    const test = own ? undefined : touched.find((key) => latexArgumentTest(key.slice(2)));
    if (test) kept.push(`\\let\\${test.slice(2)}\\relax`);
    const defined = /^\s*\\[A-Za-z@]+/u.exec(clean.slice(end, end + 256));
    // An exam setting names no command: `\printanswers\fi` is two statements.
    if (defined && name !== "theoremstyle" && !EXAM_SETTINGS.includes(name))
      end += defined[0].length;
    let groups = 0;
    for (;;) {
      const space = /^\s*/u.exec(clean.slice(end, end + 4096))![0].length;
      const open = clean[end + space];
      const close =
        open === "{"
          ? groupEnd(clean, end + space, "{", "}")
          : open === "["
            ? groupEnd(clean, end + space, "[", "]")
            : null;
      if (close === null) break;
      end = close;
      if (++groups === 10) break;
    }
    tokens.lastIndex = Math.max(tokens.lastIndex, end);
    const statement = clean.slice(token.index, end);
    // An exam setting such as `\printanswers` takes no argument.
    const certain =
      depth === 0 && conditional === 0 && (groups > 0 || EXAM_SETTINGS.includes(name));
    if (LOADS.has(name)) {
      const names = /^\\[A-Za-z]+\s*(?:\[[^\]]*\]\s*)?\{([^{}\\]*)\}/u.exec(statement)?.[1] ?? null;
      const inserted = load(name, names, certain);
      if (own) {
        ownText += text.slice(cursor, end) + inserted;
        cursor = end;
      } else {
        if (certain && name !== "documentclass") kept.push(statement);
        if (inserted) kept.push(inserted.replace(/\n$/u, ""));
      }
      continue;
    }
    if (
      certain &&
      PACKAGE_DECLARATIONS.has(name) &&
      readableDeclaration(name, token[0], statement)
    ) {
      kept.push(statement);
      for (const key of touched)
        if (key.startsWith("c:") || ENVIRONMENT_DECLARATIONS.has(name)) declared.add(key);
      continue;
    }
    // An exam label or setting the class may change, or changes in a way Visual cannot read,
    // stays unknown rather than leaving the class's default in place.
    if (name === "DeclareOption") {
      // Which of the document's class options reach exam: an option the class declares does
      // what its code says; the others go to exam only when the class passes them on.
      if (!examItself) {
        kept.push(optionDeclaration(statement, certain));
        // An option's code runs only when it is given; a label it may change is not proved.
        for (const label of new Set(
          [...statement.matchAll(/\\([A-Za-z@]+)/gu)]
            .map((call) => call[1]!)
            .filter((name) => EXAM_LABEL_NAME.test(name)),
        ))
          kept.push(`\\renewcommand{\\${label}}{\\relax}`);
      }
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
      kept.push(`\\renewcommand{\\${examLabel.slice(2)}}{\\relax}`);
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
    else kept.push(...invalidated.map(unknownDeclaration));
  }
  if (own) return ownText + text.slice(cursor);
  return kept.join("\n") + (kept.length ? "\n" : "");
}

/**
 * The project context of an assembled document: what a subfile's main document declares, and
 * what local `.sty` and `.cls` files loaded by `\usepackage`, `\RequirePackage`, `\LoadClass` or
 * `\documentclass` declare, each read where it is loaded. The context only adds declarations;
 * the document's own text and every edit stay with the assembled document.
 */
export function visualProjectContext(
  root: string,
  document: VisualProjectDocument,
  files: ReadonlyMap<string, VisualProjectFile>,
  options: Pick<VisualProjectAssemblyOptions, "absent" | "unreadable"> = {},
): VisualProjectContext {
  const boundary = latexDocumentBoundary(document.source);
  if (!boundary)
    return {
      setupSource: document.source,
      paths: [],
      missing: [],
      absent: [],
      owned: [],
      changesIncludes: false,
      packageInputs: [],
      builtPackageInputs: [],
    };
  const preambleEnd = latexPreambleEnd(document.source);
  const rootDirectory = latexPathDirectory(root);
  const job = root.slice(root.lastIndexOf("/") + 1).replace(/\.tex$/u, "");
  const directories = [rootDirectory];
  const paths = new Set<string>();
  const missing = new Set<string>();
  const absent = new Set<string>();
  const owned = new Set<string>();
  let changesIncludes = false;
  let projectText: string | undefined;
  const project = () => (projectText ??= latexProjectText(files));
  /** The first candidate that exists; unknown candidates before it are read first. */
  const find = (candidates: readonly (string | null)[]): string | null => {
    for (const candidate of candidates) {
      if (candidate === null) continue;
      if (files.has(candidate) && !files.get(candidate)!.truncated) return candidate;
      if (files.has(candidate) || options.unreadable?.has(candidate)) {
        // There, and not read whole: what it does is not known.
        changesIncludes = true;
        return null;
      }
      if (!options.absent?.has(candidate)) {
        missing.add(candidate);
        return null;
      }
      absent.add(candidate);
    }
    return null;
  };
  let prefix = "";
  let ownPreamble = document.source.slice(0, preambleEnd);
  // A subfile is compiled with its main document's preamble, from the subfile's directory.
  const masked = maskLatexSource(ownPreamble, { literals: true });
  const subfile = /\\documentclass\s*\[([^\]]*)\]\s*\{\s*subfiles\s*\}/u.exec(masked);
  const mainName = subfile?.[1]?.trim().replace(/^"|"$/gu, "");
  if (subfile && mainName) {
    const main = find(
      mainName.endsWith(".tex")
        ? [resolveLatexPath(rootDirectory, mainName)]
        : [
            resolveLatexPath(rootDirectory, `${mainName}.tex`),
            resolveLatexPath(rootDirectory, mainName),
          ],
    );
    if (main !== null && main !== root) {
      paths.add(main);
      directories.push(latexPathDirectory(main));
      // The main preamble with the files it inputs, read as TeX reads it for this subfile.
      const mainSource = files.get(main)!.contents;
      const setupPath = `${rootDirectory ? `${rootDirectory}/` : ""}\u0000main-preamble.tex`;
      const setup = assembleVisualProject(
        setupPath,
        new Map(files).set(setupPath, {
          contents: mainSource.slice(0, latexPreambleEnd(mainSource)),
          revision: "",
          truncated: false,
        }),
        { ...options, directories },
      );
      if (setup.changesIncludes || setup.unsettled || setup.errors.length > 0)
        changesIncludes = true;
      for (const path of setup.paths) if (path !== setupPath) paths.add(path);
      for (const path of setup.missing) missing.add(path);
      for (const path of setup.absent) absent.add(path);
      prefix = setup.source;
      ownPreamble = ownPreamble.slice(subfile.index + subfile[0].length);
    }
  }
  // Local packages and classes are read where TeX finds them: in a directory it reads from.
  const packages = new Set<string>();
  // Names asked for, found or not: the class and every package name count.
  let asked = 0;
  // What was declared so far, in load order, by kind: `c:` commands, `e:` environments, `n:`
  // counters. A package that changes one of them later invalidates it.
  const declared = new Set<string>();
  const packageInputs = new Set<string>();
  const builtPackageInputs: string[][] = [];
  /**
   * Note the project files a local package reads itself, at any depth; a name outside the
   * project is like an installed package's.
   */
  const inspect = (path: string) => {
    const text = maskLatexSource(files.get(path)!.contents, { literals: true });
    for (const match of text.matchAll(PACKAGE_INPUT)) {
      // `\jobname` is the name of the file TeX runs.
      const name = (
        match[1] !== undefined ? `${match[1]}${match[2]}` : (match[3] ?? match[4] ?? match[5])!
      )
        .replace(/\\jobname(?![A-Za-z@])\s*/gu, ` ${job}`)
        .trim();
      if (/[\\#]/u.test(name)) {
        const pieces = name
          .split(/\\[A-Za-z@]+|\\.|#+\d?/u)
          .map((piece) => piece.trim())
          .filter((piece) => piece && !/^\.[A-Za-z0-9_.]+$/u.test(piece));
        if (pieces.length) builtPackageInputs.push(pieces);
        continue;
      }
      const names = /\.[A-Za-z0-9_]{1,8}$/u.test(name)
        ? [name, `${name}.tex`]
        : [`${name}.tex`, name];
      const found = find(
        directories.flatMap((base) => names.map((item) => resolveLatexPath(base, item))),
      );
      if (found === null || packageInputs.has(found) || packages.has(found)) continue;
      packageInputs.add(found);
      paths.add(found);
      inspect(found);
    }
  };
  const loadIn =
    (owner: boolean): LoadAt =>
    (command, names, certain) => {
      // A load Visual cannot name may load a file that changes how includes are read.
      if (names === null) {
        changesIncludes = true;
        return "";
      }
      const extension = /class/iu.test(command) ? ".cls" : ".sty";
      let inserted = "";
      for (const name of names.split(",").map((item) => item.trim())) {
        if (!name) continue;
        if (!/^[^\\#$%{}]+$/u.test(name) || asked >= PACKAGE_LIMIT) {
          changesIncludes = true;
          continue;
        }
        asked += 1;
        const path = find(
          directories.map((base) =>
            resolveLatexPath(base, name.endsWith(extension) ? name : `${name}${extension}`),
          ),
        );
        if (path === null || packages.has(path)) continue;
        packages.add(path);
        if (owner && certain) owned.add(path);
        // Read for what it does to inputs, then for what it declares.
        inspect(path);
        // A package is read with `@` as a letter: `\th@plain` is one name, `\if@draft` a
        // condition and `\@ifnextchar` a macro taking arguments, not `\th` or `\if`. One
        // loaded only maybe declares nothing for certain.
        const text = readDeclarations(
          files.get(path)!.contents,
          certain ? declared : new Set(declared),
          false,
          project,
          loadIn(owner && certain),
        ).replace(/\\[A-Za-z@]*@[A-Za-z@]*/gu, (name) => name.replaceAll("@", "atZ"));
        if (certain) inserted += text;
        if (!inserted.endsWith("\n")) inserted += "\n";
      }
      return inserted;
    };
  const setupPreamble =
    (prefix ? `${readDeclarations(prefix, declared, true, project, loadIn(false))}\n` : "") +
    readDeclarations(ownPreamble, declared, true, project, loadIn(true));
  const own = new Set(document.paths);
  return {
    setupSource: setupPreamble + document.source.slice(preambleEnd),
    paths: [...paths, ...packages].filter((path) => !own.has(path)),
    missing: [...missing].filter((path) => !own.has(path)),
    absent: [...absent].filter((path) => !own.has(path)),
    owned: [...owned],
    changesIncludes,
    packageInputs: [...packageInputs],
    builtPackageInputs,
  };
}

export interface VisualProject {
  readonly document: VisualProjectDocument;
  readonly context: VisualProjectContext;
}

export interface LatexProjectAssemblyOptions extends VisualProjectAssemblyOptions {
  /**
   * The workspace's answer: whether a TeX file of it changes an include command. Left out, the
   * files given are the whole project.
   */
  readonly includeCommands?: ScientLatexIncludeCommands | undefined;
}

const redefining = new Map<string, boolean>();
/** Whether `source` changes an include command, remembered for the texts last asked about. */
function redefinesIncludes(source: string): boolean {
  let known = redefining.get(source);
  if (known === undefined) {
    known = latexRedefinesIncludes(source);
    if (redefining.size >= 512) redefining.delete(redefining.keys().next().value!);
    redefining.set(source, known);
  }
  return known;
}

/**
 * Whether no TeX file of the project changes an include command: none on disk, as the workspace
 * answers, and none in the text read here, drafts included.
 */
function includesPlain(
  files: ReadonlyMap<string, VisualProjectFile>,
  includeCommands: ScientLatexIncludeCommands | undefined,
): boolean {
  if (includeCommands !== undefined && includeCommands !== "unchanged") return false;
  for (const file of files.values())
    if ((includeCommands === undefined && file.truncated) || redefinesIncludes(file.contents))
      return false;
  return true;
}

/**
 * Assemble a document with its project context. Includes are followed only in a plain project,
 * where no TeX file changes an include command and no file read closes a condition Visual did
 * not see open; otherwise every include stays in place, and the files the plain reading read are
 * still read, so the answer holds.
 */
export function assembleLatexProject(
  root: string,
  files: ReadonlyMap<string, VisualProjectFile>,
  options: LatexProjectAssemblyOptions = {},
): VisualProject {
  const context = {
    ...(options.absent ? { absent: options.absent } : {}),
    ...(options.unreadable ? { unreadable: options.unreadable } : {}),
  };
  const read = (locked: boolean, held?: (path: string) => boolean): VisualProject => {
    const document = assembleVisualProject(root, files, {
      ...options,
      locked,
      ...(held ? { held } : {}),
    });
    return { document, context: visualProjectContext(root, document, files, context) };
  };
  if (!includesPlain(files, options.includeCommands)) {
    const locked = read(true);
    return {
      document: { ...locked.document, incomplete: true, changesIncludes: true },
      context: locked.context,
    };
  }
  let plain = read(false);
  // A file a package also reads has two owners: its include stays in place.
  const named = new Set(plain.context.packageInputs);
  const built = plain.context.builtPackageInputs;
  // A built name is matched as TeX resolves it: from the directory TeX runs in.
  const base = latexPathDirectory(root);
  const held = (path: string) =>
    named.has(path) ||
    built.some((pieces) => {
      const name = base && path.startsWith(`${base}/`) ? path.slice(base.length + 1) : path;
      let at = 0;
      for (const piece of pieces) {
        const found = name.indexOf(piece, at);
        if (found < 0) return false;
        at = found + piece.length;
      }
      return true;
    });
  if (
    plain.document.spans.some((span) => span.path !== null && span.path !== root && held(span.path))
  )
    plain = read(false, held);
  const changed = plain.document.changesIncludes || plain.context.changesIncludes;
  // Includes are followed only once every local package is known.
  if (!changed && plain.context.missing.length === 0) return plain;
  const locked = read(true);
  const wasRead = (paths: readonly string[]) => paths.filter((path) => files.has(path));
  const paths = new Set([...locked.document.paths, ...wasRead(plain.document.paths)]);
  return {
    document: {
      ...locked.document,
      paths: [...paths],
      incomplete: true,
      changesIncludes: changed,
    },
    context: {
      ...locked.context,
      paths: [...new Set([...locked.context.paths, ...wasRead(plain.context.paths)])].filter(
        (path) => !paths.has(path),
      ),
    },
  };
}

/**
 * The files preparing this document may save: its root, the files whose text it shows, and the
 * packages it loads for certain. A candidate, an include kept in place, a skipped branch and a
 * file after the document's end are read, never saved here.
 */
export function latexProjectOwners(root: string, project: VisualProject): ReadonlySet<string> {
  return new Set([
    root,
    ...project.document.spans.flatMap((span) => (span.path === null ? [] : [span.path])),
    ...project.context.owned,
  ]);
}
