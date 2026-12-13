import {
  assembleVisualProject,
  latexPathDirectory,
  resolveLatexPath,
  type VisualProjectDocument,
  type VisualProjectFile,
} from "./latexProjectVisual";
import {
  latexDocumentBoundary,
  latexLoopEnd,
  latexOpensConditional,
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
}

const PACKAGE_LIMIT = 64;
const LOADS =
  /\\(usepackage|RequirePackage|documentclass|LoadClass)\s*(?:\[[^\]]*\]\s*)?\{([^{}]*)\}/gu;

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
  "usepackage",
  "RequirePackage",
  "LoadClass",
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
 * The declarations of a package or class Visual can read, as preamble text: each made at the
 * top level and unconditionally, in order; the rest is package code Visual never runs.
 * `declared` holds what earlier files declared, in load order, so a later change to it counts.
 */
export function readablePackageDeclarations(
  text: string,
  declared: Set<string> = new Set(),
): string {
  const clean = maskLatexSource(text, { literals: true });
  const kept: string[] = [];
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
      const flag = /^\s*\\[A-Za-z@]+/u.exec(clean.slice(after, after + 256));
      if (flag) tokens.lastIndex = after + flag[0].length;
      continue;
    }
    if (name === "loop") {
      const loopEnd = latexLoopEnd(clean, after);
      if (loopEnd === null) conditional++;
      else tokens.lastIndex = loopEnd;
      continue;
    }
    if (latexOpensConditional(name)) {
      conditional++;
      continue;
    }
    if (name === "fi") {
      conditional = Math.max(0, conditional - 1);
      continue;
    }
    if (depth === 0 && conditional === 0 && name === "endinput") {
      // TeX reads the rest of this line, then stops reading the file.
      const lineEnd = clean.slice(after).search(/[\r\n]/u);
      if (lineEnd < 0) break;
      stop = Math.min(stop, after + lineEnd);
      continue;
    }
    if (!PACKAGE_DECLARATIONS.has(name) && !TOUCHES.has(name) && name !== "DeclareOption") continue;
    // The command, an optional star, a defined name and its bracket and brace groups.
    let end = after;
    const star = /^\s*\*/u.exec(clean.slice(end, end + 64));
    if (star) end += star[0].length;
    const touched = touchedNames(name, clean.slice(end, end + 256));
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
  return kept.join("\n") + (kept.length ? "\n" : "");
}

/** A relative TeX path from one workspace directory to a workspace file. */
function relativeTexPath(from: string, to: string): string {
  const base = from.split("/").filter(Boolean);
  const target = to.split("/");
  let shared = 0;
  while (shared < base.length && shared < target.length - 1 && base[shared] === target[shared])
    shared++;
  return [...base.slice(shared).map(() => ".."), ...target.slice(shared)].join("/");
}

/**
 * The project context of an assembled document: what a subfile's main document declares, and
 * what local `.sty` and `.cls` files loaded by `\usepackage`, `\RequirePackage` or
 * `\documentclass` declare. The context only adds declarations; the document's own text and
 * every edit stay with the assembled document.
 */
export function visualProjectContext(
  root: string,
  document: VisualProjectDocument,
  files: ReadonlyMap<string, VisualProjectFile>,
  options: { readonly absent?: { has(path: string): boolean } } = {},
): VisualProjectContext {
  const none: VisualProjectContext = {
    setupSource: document.source,
    paths: [],
    missing: [],
    absent: [],
  };
  const boundary = latexDocumentBoundary(document.source);
  if (!boundary) return none;
  const preambleEnd = latexPreambleEnd(document.source);
  const rootDirectory = latexPathDirectory(root);
  const directories = [rootDirectory];
  const missing = new Set<string>();
  const absent = new Set<string>();
  const known = (path: string) => files.has(path) || options.absent?.has(path) === true;
  /** The first candidate that exists; unknown candidates before it are read first. */
  const find = (candidates: readonly (string | null)[]): string | null => {
    for (const candidate of candidates) {
      if (candidate === null) continue;
      if (files.has(candidate)) return candidate;
      if (!known(candidate)) {
        missing.add(candidate);
        return null;
      }
      absent.add(candidate);
    }
    return null;
  };
  let prefix = "";
  let mainPath: string | null = null;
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
    const mainSource = main === null ? undefined : files.get(main)?.contents;
    if (main !== null && mainSource !== undefined && main !== root) {
      mainPath = main;
      directories.push(latexPathDirectory(main));
      prefix = mainSource.slice(0, latexPreambleEnd(mainSource));
      ownPreamble = ownPreamble.slice(subfile.index + subfile[0].length);
    }
  }
  // Local packages and classes are read where TeX finds them: in a directory it reads from.
  const overlay = new Map(files);
  const packages = new Set<string>();
  // Names asked for, found or not: the class and every package name count.
  let asked = 0;
  // What was declared so far, in load order, by kind: `c:` commands, `e:` environments, `n:`
  // counters. A package that changes one of them later invalidates it.
  const declared = new Set<string>();
  const withPackages = (text: string): string => {
    const clean = maskLatexSource(text, { literals: true });
    let result = "";
    let cursor = 0;
    for (const load of clean.matchAll(LOADS)) {
      readablePackageDeclarations(text.slice(cursor, load.index), declared);
      const extension = /class/iu.test(load[1]!) ? ".cls" : ".sty";
      const found: string[] = [];
      for (const name of load[2]!.split(",").map((item) => item.trim())) {
        if (!name || !/^[^\\#$%{}]+$/u.test(name) || asked >= PACKAGE_LIMIT) continue;
        asked += 1;
        const path = find(
          directories.map((base) =>
            resolveLatexPath(base, name.endsWith(extension) ? name : `${name}${extension}`),
          ),
        );
        if (path === null || packages.has(path)) continue;
        packages.add(path);
        // A package is read with `@` as a letter: `\th@plain` is one name, `\if@draft` a
        // condition and `\@ifnextchar` a macro taking arguments, not `\th` or `\if`.
        const contents = readablePackageDeclarations(files.get(path)!.contents, declared).replace(
          /\\[A-Za-z@]*@[A-Za-z@]*/gu,
          (name) => name.replaceAll("@", "atZ"),
        );
        overlay.set(path, { ...files.get(path)!, contents: withPackages(contents) });
        found.push(path);
      }
      if (found.length === 0) continue;
      const end = load.index + load[0].length;
      result += text.slice(cursor, end);
      result += found.map((path) => `\\input{${relativeTexPath(rootDirectory, path)}}`).join("");
      cursor = end;
    }
    return result + text.slice(cursor);
  };
  const preamble = withPackages(prefix ? `${prefix}\n${ownPreamble}` : ownPreamble);
  if (!prefix && packages.size === 0)
    return { ...none, missing: [...missing], absent: [...absent] };
  const contextRoot = `${rootDirectory ? `${rootDirectory}/` : ""}\u0000visual-context.tex`;
  overlay.set(contextRoot, {
    contents: `${preamble}\\begin{document}\\end{document}`,
    revision: "",
    truncated: false,
  });
  const context = assembleVisualProject(contextRoot, overlay, {
    ...(options.absent ? { absent: options.absent } : {}),
    directories,
  });
  for (const path of context.missing) missing.add(path);
  const own = new Set(document.paths);
  return {
    setupSource:
      context.source.slice(0, latexPreambleEnd(context.source)) +
      document.source.slice(preambleEnd),
    paths: [...(mainPath ? [mainPath] : []), ...context.paths].filter(
      (path) => path !== contextRoot && !own.has(path),
    ),
    missing: [...missing].filter((path) => !own.has(path)),
    absent: [...absent, ...context.absent].filter((path) => !own.has(path)),
  };
}
