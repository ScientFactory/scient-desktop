import { latexAliasedDefinitions, latexDefinerAliases } from "@scientfactory/scient-document/latex";
import { latexDefinitionSites, latexPreambleDefinedNames } from "./latexCommandSignatures";
import { latexBodyDefinitionRun } from "./latexDocumentMacros";
import {
  latexArgumentTest,
  latexDocumentOwnNames,
  latexOpensConditional,
} from "./latexDocumentOwnCommands";
import {
  assembleVisualProject,
  latexPathDirectory,
  latexProjectText,
  resolveLatexPath,
  scanLatexProjectFile,
  type VisualProjectAssemblyOptions,
  type VisualProjectDocument,
  type VisualProjectFile,
} from "./latexProjectVisual";
import {
  latexDocumentBoundary,
  latexFileName,
  latexFileSpelling,
  latexLoopEnd,
  latexPreambleEnd,
  latexSourceArgument,
  latexSourceCommands,
  latexSpacesEnd,
  latexStandardSectionStyle,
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
   * The main document a subfile is read with may change what its includes read: it could not
   * be read whole, or its preamble leaves text unread or closes a condition not seen open.
   */
  readonly changesIncludes: boolean;
  /**
   * TeX loads or reads a file Visual cannot know: its name is not literal, it could not be read
   * whole, or a limit stopped the reading. What comes after it is not proved.
   */
  readonly uncertain: boolean;
}

const PACKAGE_LIMIT = 64;
const LOADS = new Set([
  "usepackage",
  "RequirePackage",
  "RequirePackageWithOptions",
  "LoadClass",
  "LoadClassWithOptions",
  "documentclass",
]);
// Commands that read a file where they stand.
const INPUTS = new Set(["input", "@input", "@@input", "@iinput", "InputIfFileExists", "include"]);
// A load or input inside a statement's arguments, such as a definition's body: TeX may run it.
const INNER_LOAD = /(?<!\\string\s*)\\([A-Za-z@]+)/gu;

/** The same literal file argument at a load site and inside a definition. */
function loadArgument(text: string, clean: string, after: number, name: string) {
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

/** A file can already be requested even if we could not read its definitions. */
export function latexPreambleRequestsInput(source: string, line: string): boolean {
  const path = (name: string) => resolveLatexPath("", name.replace(/\.tex$/u, ""));
  const requested = /^\\input(?![A-Za-z@])/u.exec(line);
  const target =
    requested && path(loadArgument(line, line, requested[0].length, "input")?.names ?? "");
  if (!target) return false;
  const text = source.slice(0, latexPreambleEnd(source));
  const clean = maskLatexSource(text, { literals: true });
  return latexSourceCommands(clean).some(({ name, to }) => {
    if (!INPUTS.has(name)) return false;
    const argument = loadArgument(text, clean, to, name);
    return !!argument && path(argument.names) === target;
  });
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
const TEXT_EXTENSION = /\.[A-Za-z0-9_]{1,8}$/u;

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

/** A statement that leaves a declared name unknown, read the way Visual's readers read it. */
function unknownDeclaration(key: string): string {
  const name = key.slice(2);
  if (key.startsWith("e:")) return `\\renewenvironment{${name}}{}{}`;
  if (key.startsWith("n:")) return `\\setcounter{${name}}{0}`;
  return `\\let\\${name}\\relax`;
}

// A package reads @ as a letter. Keep the section primitive intact for the
// counter reader and hide other internal names from ordinary command lookup.
function packageDeclarations(text: string) {
  return text.replace(/\\[A-Za-z@]*@[A-Za-z@]*/gu, (name) =>
    name === "\\@startsection" ? name : name.replaceAll("@", "atZ"),
  );
}

/** A local class can reset counters on entry to a heading, including a
 * starred heading. Only admit a literal prefix and the standard six
 * arguments. The counter reader owns execution order and numbering. */
function numberingDeclaration(statement: string): boolean {
  const head = /^\\renewcommand\*?\s*(?:\{\s*\\([A-Za-z]+)\s*\}|\\([A-Za-z]+))/u.exec(statement);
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
type LoadAt = (
  command: string,
  names: string | null,
  certain: boolean,
  body?: boolean,
  classOptions?: readonly string[],
) => string;

/** Keep `text` registered for `\\begin{document}` to read there; `maybe` when it may not run. */
type DeferAt = (text: string, maybe: boolean) => void;

/**
 * Read `text` in order, a package's or the document's own (`own`: kept whole), noting what it
 * declares. Each file it loads or inputs is read at that statement, so what it declares is known
 * to the statements after it. `project` is the project's own text. Text TeX only `maybe` reads
 * declares nothing; what it changes still counts.
 */
function readDeclarations(
  text: string,
  declared: Set<string>,
  own: boolean,
  project: () => string,
  load: LoadAt = () => "",
  maybe = false,
  defer?: DeferAt,
  classOptions?: readonly string[],
  absentInclude?: (name: string) => boolean,
): string {
  const clean = maskLatexSource(text, { literals: true });
  const kept: string[] = [];
  const deferred: string[] = [];
  const selected = new Map<string, string>();
  let ownText = "";
  let cursor = 0;
  const tokens = /\\([A-Za-z@]+|[^\r\n])|[{}]/gu;
  let depth = 0;
  let conditional = 0;
  let stop = clean.length;
  // Definition bodies reach this far: a load in one runs only when the definition is called.
  let bodies = 0;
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
        const read = readDeclarations(
          body,
          declared,
          false,
          project,
          load,
          depth > 0 || conditional > 0,
          defer,
        );
        kept.push(`\\DeclareOption{${key}}{\n${read}}`);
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
      const inserted = load(name, argument?.names ?? null, certain, token.index < bodies, options);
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
    const statement = clean.slice(token.index, end);
    // An exam setting such as `\printanswers` takes no argument.
    const certain =
      !maybe && depth === 0 && conditional === 0 && (groups > 0 || EXAM_SETTINGS.includes(name));
    // Loads and inputs in its arguments, such as a definition's body, run only maybe.
    if (!(name === "DeclareOption" && certain && classOptions && !examItself && !star))
      for (const inner of statement.slice(token[0].length).matchAll(INNER_LOAD)) {
        const command = inner[1]!;
        if (!INPUTS.has(command) && !LOADS.has(command)) continue;
        const argument = loadArgument(text, clean, after + inner.index + inner[0].length, command);
        if (!argument || argument.end > end) continue;
        const inserted = load(command, argument.names, false, definitionEnd !== null);
        if (own) {
          ownText += text.slice(cursor, end) + inserted;
          cursor = end;
        } else if (inserted) kept.push(inserted.replace(/\n$/u, ""));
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
            ? `\\DeclareOption{${option[1]}}{\n${readDeclarations(option[2]!, declared, false, project)}}`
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
          ...readDeclarations(body, declared, false, project)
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
    else kept.push(...invalidated.map(unknownDeclaration));
  }
  if (own) return ownText + text.slice(cursor);
  kept.push(...deferred.filter(Boolean));
  return kept.join("\n") + (kept.length ? "\n" : "");
}

/**
 * The declarations of what TeX reads for a document, in its order: a subfile's main preamble,
 * then each local class, package and file they input where it is loaded. A file TeX may read
 * declares nothing, but its changes to earlier declarations hold. Only declarations are added.
 */
export function visualProjectContext(
  root: string,
  document: VisualProjectDocument,
  files: ReadonlyMap<string, VisualProjectFile>,
  options: Pick<VisualProjectAssemblyOptions, "absent" | "unreadable"> & {
    /** The document's files TeX may read; by default those its assembly read. */
    readonly others?: readonly string[];
  } = {},
): VisualProjectContext {
  // Only the start matters here. A literal or environment may extend beyond
  // the candidate start, so keep the full boundary check in those cases.
  const preambleEnd = latexPreambleEnd(document.source);
  const simpleStart =
    preambleEnd < document.source.length &&
    !/\\(?:begin|verb|lstinline|mintinline|url)/u.test(document.source.slice(0, preambleEnd));
  if (
    !simpleStart &&
    (!document.source.includes("\\begin") || !latexDocumentBoundary(document.source))
  )
    return {
      setupSource: document.source,
      paths: [],
      missing: [],
      absent: [],
      owned: [],
      changesIncludes: false,
      uncertain: false,
    };
  const rootDirectory = latexPathDirectory(root);
  const directories = [rootDirectory];
  const paths = new Set<string>();
  const missing = new Set<string>();
  const absent = new Set<string>();
  const owned = new Set<string>();
  let changesIncludes = false;
  let uncertain = false;
  let projectText: string | undefined;
  const project = () => (projectText ??= latexProjectText(files));
  /**
   * The first candidate that exists; unknown candidates before it are read first. One there
   * and not read whole cannot be known: a main document's preamble is then not known either.
   */
  const find = (
    candidates: readonly (string | null)[],
    main = false,
  ): string | "unknown" | null => {
    for (const candidate of candidates) {
      if (candidate === null) continue;
      if (options.unreadable?.has(candidate) || files.get(candidate)?.truncated) {
        changesIncludes ||= main;
        return "unknown";
      }
      if (files.has(candidate)) return candidate;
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
  const subfile = /\\documentclass\s*\[([^\]]*)\]\s*\{\s*subfiles\s*\}/du.exec(masked);
  const mainRange = subfile?.indices?.[1];
  const mainName = mainRange
    ? latexFileName(latexFileSpelling(ownPreamble.slice(...mainRange))).replace(/^"|"$/gu, "")
    : null;
  if (subfile && mainName) {
    const main = find(
      mainName.endsWith(".tex")
        ? [resolveLatexPath(rootDirectory, mainName)]
        : [
            resolveLatexPath(rootDirectory, `${mainName}.tex`),
            resolveLatexPath(rootDirectory, mainName),
          ],
      true,
    );
    if (main !== null && main !== "unknown" && main !== root) {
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
  // Local packages, classes and the files they input are read where TeX finds them: in a
  // directory it reads from.
  // Package and class loads run once. An input runs again as soon as its earlier read ends.
  const packages = new Set<string>();
  const active = new Set<string>([root]);
  // Names asked for, found or not: the class and every package and input name count.
  let asked = 0;
  // What was declared so far, in load order, by kind: `c:` commands, `e:` environments, `n:`
  // counters. A file that changes one of them later invalidates it.
  const declared = new Set<string>();
  const unknown = () => {
    uncertain = true;
    return "";
  };
  // File substitutions use the requested basename. A declaration in code that may
  // run is enough to withhold ownership. Conflicting replacements are not proved.
  const substitutions = new Map<string, string>();
  const register = (text: string) => {
    if (!text.includes("declare@file@substitution")) return;
    for (const [name, replacement] of includeFacts(text).substitutions) {
      if (!name || /[\\#]/u.test(name)) uncertain = true;
      else if (substitutions.has(name) && substitutions.get(name) !== replacement)
        substitutions.set(name, "");
      else substitutions.set(name, replacement);
    }
  };
  register(document.source);
  if (prefix) register(prefix);
  // TeX's `\\jobname` while it reads this document: the root's name.
  const jobname = root
    .split("/")
    .at(-1)!
    .replace(/\.tex$/u, "");
  // Direct preamble inputs may use one standing literal directory. A second
  // definition, including a change in a dependency, removes that proof.
  // After an unknown load we still look up candidates, read only for possible effects.
  const inherited = new Set(paths);
  const directoryOf = (name: string) => {
    if (!declared.has("c:" + name)) return null;
    const preamble = maskLatexSource(prefix + "\n" + ownPreamble, { literals: true });
    const sites = latexDefinitionSites(preamble).filter((site) => site.name === name);
    if (sites.length !== 1) return null;
    const definition = latexBodyDefinitionRun(preamble, sites[0]!.index)?.definitions[0];
    if (
      definition?.name !== name ||
      definition.args !== 0 ||
      !/^[A-Za-z0-9_./-]+$/u.test(definition.body)
    )
      return null;
    for (const path of paths) {
      if (inherited.has(path)) continue;
      const file = files.get(path);
      if (file && latexDocumentOwnNames(file.contents).has(name)) return null;
    }
    return definition.body;
  };
  const loadIn =
    (owner: boolean, replacement = false): LoadAt =>
    (command, names, certain, body = false, classOptions) => {
      // A name read from a parameter exists only in a body, as does one from a macro there.
      if (names === null || names.includes("#"))
        return body || (names !== null && !replacement) ? "" : unknown();
      const input = INPUTS.has(command);
      const extension = /class/iu.test(command) ? ".cls" : ".sty";
      const directory =
        command === "input" && certain
          ? /^\\([A-Za-z]+)(\/[A-Za-z0-9_./-]+\.(?:sty|cls))$/u.exec(names)
          : null;
      if (directory && directory[1] !== "jobname") {
        const literal = directoryOf(directory[1]!);
        if (literal === null) return unknown();
        names = literal + directory[2]!;
        if (!resolveLatexPath(rootDirectory, names)) return unknown();
      }
      const named = names.replace(/\\jobname(?![A-Za-z@])\s*/gu, jobname);
      let inserted = "";
      for (const name of input
        ? [latexFileName(named)]
        : named.split(",").map((item) => item.trim())) {
        if (!name) continue;
        if (/[\\$%{}]/u.test(name) && body) continue;
        if (/[\\$%{}]/u.test(name) || asked >= PACKAGE_LIMIT) {
          inserted += unknown();
          continue;
        }
        asked += 1;
        // `\input` tries the name with `.tex` first unless it has an extension of its own.
        const tried = !input
          ? [name.endsWith(extension) ? name : `${name}${extension}`]
          : TEXT_EXTENSION.test(name)
            ? [name, `${name}.tex`]
            : [`${name}.tex`, name];
        const candidates = directories.map((base) =>
          tried.map((item) => resolveLatexPath(base, item)),
        );
        const path = find(candidates.flat());
        if (
          directory &&
          path &&
          candidates.some((group) => {
            const other = find(group);
            return other !== null && other !== path;
          })
        )
          return unknown();
        const substitute = substitutions.get(basename(tried[0]!));
        if (substitute !== undefined) {
          if (path && path !== "unknown") paths.add(path);
          inserted +=
            !substitute || replacement
              ? unknown()
              : loadIn(false, true)("input", substitute, false);
          continue;
        }
        if (path === "unknown" || (replacement && !path)) {
          inserted += unknown();
          continue;
        }
        if (path === null || (!input && packages.has(path))) continue;
        if (active.has(path)) {
          inserted += unknown();
          continue;
        }
        if (!input) packages.add(path);
        paths.add(path);
        active.add(path);
        register(files.get(path)!.contents);
        // A package TeX loads for certain may be saved with the document; a file it inputs not.
        if (!uncertain && owner && certain && !input) owned.add(path);
        inserted += packageDeclarations(
          readDeclarations(
            files.get(path)!.contents,
            declared,
            false,
            project,
            loadIn(owner && certain && !input),
            !certain || uncertain,
            deferIn(false),
            classOptions,
          ),
        );
        active.delete(path);
        if (!inserted.endsWith("\n")) inserted += "\n";
      }
      return inserted;
    };
  // Text registered for `\\begin{document}`, in registration order, with whose text it is.
  const atBegin: { text: string; maybe: boolean; own: boolean }[] = [];
  const deferIn =
    (own: boolean): DeferAt =>
    (text, maybe) =>
      atBegin.push({ text, maybe, own });
  const absentInclude = (name: string) => {
    if (prefix || uncertain || changesIncludes || document.changesIncludes) return false;
    const path = resolveLatexPath(rootDirectory, name + ".tex");
    if (!path || !document.absent.includes(path) || !absent.has(path)) return false;
    const facts = includeFacts(project());
    return (
      !facts.changes && !facts.named.has(name + ".tex") && !facts.masked.includes("\\input@path")
    );
  };
  const setupPreamble =
    (prefix
      ? `${readDeclarations(prefix, declared, true, project, loadIn(false), false, deferIn(true))}\n`
      : "") +
    readDeclarations(
      ownPreamble,
      declared,
      true,
      project,
      loadIn(true),
      false,
      deferIn(true),
      undefined,
      absentInclude,
    );
  // The document's files TeX may read but Visual does not show change what they change.
  const shown = new Set(document.spans.flatMap((span) => (span.path === null ? [] : [span.path])));
  let others = "";
  for (const path of options.others ?? document.paths) {
    const file = files.get(path);
    if (path === root || shown.has(path) || paths.has(path) || !file || file.truncated) continue;
    paths.add(path);
    register(file.contents);
    if (!substitutions.has(basename(path)))
      others += readDeclarations(file.contents, declared, false, project, loadIn(false), true);
  }
  // The assembler holds the original include in source. Its replacement is still a
  // dependency, even when the requested file itself does not exist.
  if (substitutions.size) {
    for (const path of new Set([...(options.others ?? document.paths), ...document.absent])) {
      if (path === root) continue;
      const replacement = substitutions.get(basename(path));
      if (replacement !== undefined)
        others += replacement ? loadIn(false, true)("input", replacement, false) : unknown();
    }
  }
  // What runs at `\\begin{document}`, after the whole preamble, as TeX runs it.
  let begin = "";
  for (let index = 0; index < atBegin.length; index++) {
    const hook = atBegin[index]!;
    const read = readDeclarations(
      hook.text,
      declared,
      hook.own,
      project,
      loadIn(false),
      hook.maybe,
      deferIn(hook.own),
    );
    begin += hook.own ? `${read}\n` : packageDeclarations(read);
  }
  // An unknown file can change even declarations made later, at begin-document.
  if (uncertain) begin += "\n" + [...declared].map(unknownDeclaration).join("\n") + "\n";
  const own = new Set(document.paths);
  return {
    setupSource: setupPreamble + others + begin + document.source.slice(preambleEnd),
    paths: [...paths].filter((path) => !own.has(path)),
    missing: [...missing].filter((path) => !own.has(path)),
    absent: [...absent].filter((path) => !own.has(path)),
    owned: [...owned],
    changesIncludes,
    uncertain,
  };
}

export interface VisualProject {
  readonly document: VisualProjectDocument;
  readonly context: VisualProjectContext;
}

// The include commands and the kernel's steps between them and the file TeX opens, `@` aside.
const INCLUDE_COMMAND =
  /^(?:i?input|include|subfile|subfileinclude|(?:sub)?import|(?:sub)?(?:input|include)from|InputIfFileExists|IfFileExists)$/u;
// Hooks on the files TeX reads and the kernel's file substitutions, with the file they name.
const FILE_CHANGES =
  /\\AddToHook(?:Next)?\s*\{\s*(?:file|include)\/(?:([^{}]+)\/)?(?:before|end|after|excluded)\s*\}|\\(un)?declare@file@substitution\s*\{([^{}]*)\}(?:\s*\{([^{}]*)\})?/dgu;

const basename = (path: string) => path.split("/").at(-1)!;

interface IncludeFacts {
  /** It changes an include command, or hooks every file TeX reads. */
  readonly changes: boolean;
  /** Files a hook or a substitution names, as written and with `.tex`. */
  readonly named: ReadonlySet<string>;
}

const isInclude = (name: string) => INCLUDE_COMMAND.test(name.replaceAll("@", ""));
interface FileFacts extends IncludeFacts {
  readonly masked: string;
  readonly substitutions: readonly [string, string][];
}

const facts = new WeakMap<ReturnType<typeof scanLatexProjectFile>, FileFacts>();

/** What one file's text does to TeX's includes, wherever it stands, comments aside. */
function includeFacts(text: string): FileFacts {
  const scan = scanLatexProjectFile(text);
  const known = facts.get(scan);
  if (known) return known;
  const { masked } = scan;
  let changes = [...latexPreambleDefinedNames(masked)].some(isInclude);
  const named = new Set<string>();
  const substitutions: [string, string][] = [];
  for (const change of masked.matchAll(FILE_CHANGES)) {
    const argument = (index: number) => {
      const range = change.indices?.[index];
      return range ? latexFileName(latexFileSpelling(text.slice(...range))) : "";
    };
    const name = basename(argument(change[1] === undefined ? 3 : 1));
    if (!name || /[\\#]/u.test(name)) changes = true;
    else {
      named.add(name);
      if (!TEXT_EXTENSION.test(name)) named.add(name + ".tex");
    }
    if (change[3] !== undefined && !change[2]) substitutions.push([name, argument(4)]);
  }
  const result = { changes, named, substitutions, masked };
  facts.set(scan, result);
  return result;
}

/** What the files a reading read do to includes, together. */
function readingFacts(
  root: string,
  project: VisualProject,
  files: ReadonlyMap<string, VisualProjectFile>,
): IncludeFacts {
  let changes = false;
  const sources: string[] = [];
  const named = new Set<string>();
  for (const path of new Set([root, ...project.document.paths, ...project.context.paths])) {
    const file = files.get(path);
    if (!file) continue;
    const read = includeFacts(file.contents);
    changes ||= read.changes;
    sources.push(read.masked);
    for (const name of read.named) named.add(name);
  }
  // A package may copy a definer that another uses. Keep this check project-local,
  // outside the per-file cache, so a different root cannot inherit that meaning.
  if (!changes && sources.length > 1) {
    const aliases = latexDefinerAliases(sources);
    if (aliases.size)
      for (const source of sources)
        for (const site of latexAliasedDefinitions(source, aliases))
          if (isInclude(site.name)) return { changes: true, named };
  }
  return { changes, named };
}

/**
 * Assemble a document with its context. Includes are followed only when every file TeX reads is
 * known and none changes an include command, hooks every file or closes an unseen condition;
 * otherwise all stay in place, keeping the plain reading's requests. A hooked file stays too.
 */
export function assembleLatexProject(
  root: string,
  files: ReadonlyMap<string, VisualProjectFile>,
  options: VisualProjectAssemblyOptions = {},
): VisualProject {
  const context = {
    ...(options.absent ? { absent: options.absent } : {}),
    ...(options.unreadable ? { unreadable: options.unreadable } : {}),
  };
  const read = (locked: boolean, held: ReadonlySet<string>, others?: readonly string[]) => {
    const document = assembleVisualProject(root, files, {
      ...options,
      locked,
      ...(held.size ? { held } : {}),
    });
    return {
      document,
      context: visualProjectContext(root, document, files, {
        ...context,
        ...(others ? { others } : {}),
      }),
    };
  };
  let held: ReadonlySet<string> = new Set();
  let plain = read(false, held);
  let found = readingFacts(root, plain, files);
  while ([...found.named].some((name) => !held.has(name))) {
    held = new Set([...held, ...found.named]);
    plain = read(false, held);
    found = readingFacts(root, plain, files);
  }
  // Implementation files sometimes change tokenization (for example the
  // escape character). If splicing a preamble file hides the root's
  // document opening, keep its include protected. Never offer package code
  // as if it were the manuscript. Keep the dependencies watched below.
  const original = files.get(root)?.contents;
  let lostOpening = false;
  if (original !== undefined && plain.document.source !== original) {
    const rootOpening = latexPreambleEnd(original);
    if (rootOpening < original.length) {
      // An included file can supply its own opening and even terminate the
      // assembly early. Only the original root command can start this body.
      const opening = latexPreambleEnd(plain.document.source);
      lostOpening = !plain.document.spans.some(
        (span) =>
          span.path === root &&
          span.from <= opening &&
          opening < span.to &&
          span.sourceFrom + opening - span.from === rootOpening,
      );
    }
  }
  if (
    !lostOpening &&
    !found.changes &&
    !plain.document.changesIncludes &&
    !plain.context.changesIncludes &&
    !plain.context.uncertain &&
    plain.document.missing.length === 0 &&
    plain.context.missing.length === 0
  )
    return plain;
  const wasRead = (paths: readonly string[]) => paths.filter((path) => files.has(path));
  const locked = read(true, held, wasRead(plain.document.paths));
  // What it asked for stays among the paths, so each is read.
  const paths = new Set([
    ...locked.document.paths,
    ...wasRead(plain.document.paths),
    ...plain.document.missing,
  ]);
  return {
    document: {
      ...locked.document,
      paths: [...paths],
      missing: [...new Set([...locked.document.missing, ...plain.document.missing])],
      absent: [...new Set([...locked.document.absent, ...plain.document.absent])],
      incomplete: true,
      changesIncludes: true,
    },
    context: {
      ...locked.context,
      missing: [...new Set([...locked.context.missing, ...plain.context.missing])],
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
