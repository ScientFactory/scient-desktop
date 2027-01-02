import {
  validateDocumentSourcePatches,
  DocumentSourcePatchError,
  type DocumentSourceEdit,
  type DocumentSourcePatch,
} from "@scientfactory/scient-document";
import { scanLatexLiterals } from "@scientfactory/scient-document/latex";
import {
  latexCommandBoundaryBefore,
  withFileLineEnds,
  type LatexSourceEdit,
  type LatexVisualEditRequest,
} from "./latexSourceEditPlan";
import {
  bindProjectSpan,
  insertionSpan,
  publishProjectSpans,
  repeatedProjectSpans,
} from "./latexProjectRanges";
import { latexSourceEditKeepsLocks, projectLatexVisualDocument } from "./latexVisualDocument";
import { latexOpensConditional } from "./latexDocumentOwnCommands";
import {
  latexDocumentBoundary,
  latexFileName,
  latexFileSpelling,
  latexLoopEnd,
  latexPreambleEnd,
  latexSpacesEnd,
} from "./latexSourceSyntax";

export interface VisualProjectFile {
  contents: string;
  revision: string;
  truncated: boolean;
  /** Absent for presentation-only files; only a live session can authorize an edit. */
  owner?: { readonly documentId: string; readonly editVersion: number };
}
export interface SourceSpan {
  from: number;
  to: number;
  path: string | null;
  sourceFrom: number;
  occurrence: number;
}
export interface VisualProjectDocument {
  source: string;
  spans: SourceSpan[];
  /** In expansion order, even if a file contributes no visible bytes. */
  includeTrace?: { parent: number; command: string; target: string }[];
  paths: string[];
  /** Included files not read yet; the document waits for them. */
  missing: string[];
  /**
   * Paths an include looked for that are known not to exist: those of an include that stays in
   * place as source, and those TeX tries before the file it reads.
   */
  absent: string[];
  /**
   * True when an include stays in place without a known file: its path is built at run time,
   * it sits in a group or condition, or a limit stopped reading. The build may then read files
   * outside `paths`.
   */
  incomplete: boolean;
  /** First literal preamble input that could not be found after discovery. */
  missingPreambleInput?: string;
  /**
   * A file read closes a condition Visual did not see open: a stray `\fi`, or a name let to
   * one. No include of the project is then proved.
   */
  changesIncludes: boolean;
  /**
   * TeX may have read text Visual did not, or the document ended: nothing after this text is
   * proved.
   */
  unsettled: boolean;
  errors: string[];
}

export interface VisualProjectAssemblyOptions {
  /** Paths known not to exist. An include of one stays in place as protected source. */
  readonly absent?: { has(path: string): boolean };
  /**
   * Where TeX looks for inputs, the directory it runs in first. By default the root's
   * directory; a subfile's main document also reads from its own.
   */
  readonly directories?: readonly string[];
  /**
   * The file is open without the document that includes it. Where TeX runs is not known, so
   * its includes stay in place as source.
   */
  readonly fragment?: boolean;
  /** Every include stays in place: the files are read only for what they show. */
  readonly locked?: boolean;
  /** Files whose reading is being checked further out: one met again is not proved. */
  readonly checking?: ReadonlySet<string>;
  /** TeX's `\\jobname`: by default the root's name. */
  readonly jobname?: string;
  /**
   * Paths that exist but could not be read. An include of one stays in place as source; TeX
   * would read that file, so no later candidate is tried.
   */
  readonly unreadable?: { has(path: string): boolean };
  /**
   * File names a hook or a file substitution in what TeX reads names: an include of a file so
   * named stays in place.
   */
  readonly held?: ReadonlySet<string>;
}

// A larger project keeps its remaining includes in place as source, include by include.
const INCLUDE_LIMIT = 4096;
export const SOURCE_LIMIT = 4_000_000;
const DEPTH_LIMIT = 32;
// Files one assembly may ask for in all, and at once. Includes past them stay in place.
const READ_LIMIT = 1024;
const BATCH_LIMIT = 64;
const INCLUDE_PATTERN =
  /\\(?:sub)?(?:input|include|subfile|subfileinclude|import|inputfrom|includefrom)(?![A-Za-z@])/u;
// An include in a definition's body, with the name it is given.
const BODY_INCLUDE =
  /(?<!\\string\s*)\\((?:sub)?(?:input|include|subfile|subfileinclude|import|inputfrom|includefrom))(?![A-Za-z@])\s*\*?\s*((?:\{[^{}]*\}\s*){1,2}|[^\s{}%]*)/dgu;
const INCLUDE_COMMANDS = new Set([
  "input",
  "include",
  "subfile",
  "subfileinclude",
  "import",
  "subimport",
  "inputfrom",
  "subinputfrom",
  "includefrom",
  "subincludefrom",
]);
// Inputs Visual does not follow: what they read is not known here.
const UNFOLLOWED = /\\(?:InputIfFileExists|@@?input|@iinput|@input@)(?![A-Za-z@])/u;
const DEFINITION_COMMANDS = new Set([
  "newcommand",
  "renewcommand",
  "providecommand",
  "DeclareRobustCommand",
  "def",
  "gdef",
  "edef",
  "xdef",
  "let",
]);
const INSPECTED = new Set([
  ...DEFINITION_COMMANDS,
  "newif",
  "usepackage",
  "loop",
  "fi",
  "else",
  "or",
  "end",
  "endinput",
]);
const TEXT_EXTENSION = /\.[A-Za-z0-9_]{1,8}$/u;

// If no command can affect expansion, even braces in that file need no inspection.
// Prefix matches are enough here. The token loop checks the full command.
const EXPANSION_COMMAND = new RegExp(
  `\\\\(?:if|${[...INSPECTED, ...INCLUDE_COMMANDS].join("|")})`,
  "u",
);

interface ProjectFileScan {
  readonly masked: string;
  readonly uncertain: boolean;
  readonly unfollowed: boolean;
  readonly inspect: boolean;
}

const scans = new Map<string, ProjectFileScan>();
let scanSize = 0;

/** Cache only facts independent of paths, project declarations and the order of includes. */
export function scanLatexProjectFile(source: string): ProjectFileScan {
  const known = scans.get(source);
  if (known) {
    // Evict obsolete drafts before the chapters still read on every edit.
    scans.delete(source);
    scans.set(source, known);
    return known;
  }
  const { masked, uncertain } = scanLatexLiterals(source);
  const scan = {
    masked,
    uncertain,
    unfollowed: UNFOLLOWED.test(masked),
    inspect: EXPANSION_COMMAND.test(masked),
  };
  // Keep at most two projects' worth of text, with a separate bound for tiny files.
  if (source.length > 2 * SOURCE_LIMIT) return scan;
  scans.set(source, scan);
  scanSize += source.length;
  for (const old of scans.keys()) {
    if (scanSize <= 2 * SOURCE_LIMIT && scans.size <= 2 * READ_LIMIT) break;
    scans.delete(old);
    scanSize -= old.length;
  }
  return scan;
}

/** The project's own text: every file it has, where the document declares its own names. */
export function latexProjectText(files: ReadonlyMap<string, VisualProjectFile>): string {
  return [...files.values()].map((file) => file.contents).join("\n");
}

export const latexPathDirectory = (path: string) => path.split("/").slice(0, -1).join("/");
const directory = latexPathDirectory;
/** A workspace path for a TeX path relative to `base`, or null outside the workspace. */
export function resolveLatexPath(base: string, target: string): string | null {
  if (!target || /[\\#{}$%]|^(?:[A-Za-z]:|\/)/u.test(target)) return null;
  const parts = base.split("/").filter(Boolean);
  for (const part of target.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join("/");
}

/**
 * The file name TeX scans after a bare `\input`, from the raw source following the command: up
 * to a space or a brace, spaces inside double quotes included and the quotes removed. Null when
 * the name could run on into a control sequence or past a comment, which TeX would read as more
 * of the name.
 */
function bareFileName(
  text: string,
  from: number,
  to: number,
): { readonly length: number; readonly name: string } | null {
  let at = from;
  while (at < to && (text[at] === " " || text[at] === "\t")) at++;
  let quoted = false;
  let name = "";
  for (; at < to; at++) {
    const character = text[at]!;
    if (character === '"') quoted = !quoted;
    else if (character === "\\" || character === "%" || character === "~") return null;
    else if (/[{}]/u.test(character)) break;
    else if (/\s/u.test(character)) {
      if (!quoted) break;
      if (/[\r\n]/u.test(character)) return null;
      name += character;
    } else name += character;
  }
  return quoted || name === "" ? null : { length: at - from, name };
}

/** The closing offset of a balanced brace group opening at `from`, or null. */
function groupEnd(source: string, from: number): number | null {
  if (source[from] !== "{") return null;
  let depth = 0;
  for (let at = from; at < source.length; at++) {
    const character = source[at];
    if (character === "\\") at++;
    else if (character === "{") depth++;
    else if (character === "}" && --depth === 0) return at + 1;
  }
  return null;
}

/**
 * Assemble a root and the files it reads, with a source map to each file. An include is
 * followed only when plain reading proves its file: one existing literal candidate, no condition
 * around it, no unread text before it. Any other stays in place as its parent's locked source.
 */
export function assembleVisualProject(
  root: string,
  files: ReadonlyMap<string, VisualProjectFile>,
  options: VisualProjectAssemblyOptions = {},
): VisualProjectDocument {
  const result: VisualProjectDocument = {
    source: "",
    spans: [],
    paths: [],
    missing: [],
    absent: [],
    incomplete: false,
    changesIncludes: false,
    unsettled: false,
    errors: [],
  };
  const directories = options.directories?.length ? options.directories : [directory(root)];
  const rootDirectory = directories[0]!;
  const jobname =
    options.jobname ??
    root
      .split("/")
      .at(-1)!
      .replace(/\.tex$/u, "");
  // An import directory, relative to where TeX runs; an empty one is that directory.
  const importDirectory = (entry: string) =>
    entry ? resolveLatexPath(rootDirectory, entry) : rootDirectory;
  const visited = new Set<string>();
  const absent = new Set<string>();
  let projectText: string | undefined;
  const own = () => (projectText ??= latexProjectText(files));
  // TeX may already have read text Visual did not, or stopped where Visual cannot tell: what
  // that text did to later includes is not known, so none is proved.
  let unread = false;
  // The document ended inside an input: its parents read nothing more.
  let ended = false;
  let occurrences = 0;
  // The document's text so far, joined once at the end: its pieces, length and last character.
  const chunks: string[] = [];
  let length = 0;
  let last = "";
  // Every file asked for, found or not.
  const asked = new Set<string>();
  // Text of the included files read so far, shown or not. Past the text limit, or once a file
  // did not fit, no more are asked for.
  let retained = 0;
  let full = false;
  const counted = new Set<string>();
  const append = (text: string, path: string | null, sourceFrom: number, occurrence: number) => {
    if (text.length === 0) return;
    const from = length;
    chunks.push(text);
    length += text.length;
    last = text[text.length - 1]!;
    result.spans.push({ from, to: length, path, sourceFrom, occurrence });
  };
  /** Ask for a file not known yet; false when a limit stops the request. */
  const request = (path: string): boolean => {
    if (full || retained >= SOURCE_LIMIT) return false;
    if (!asked.has(path) && asked.size >= READ_LIMIT) return false;
    asked.add(path);
    if (!result.missing.includes(path)) {
      if (result.missing.length >= BATCH_LIMIT) return false;
      result.missing.push(path);
    }
    return true;
  };
  /**
   * The existing files an include may read, one per directory TeX tries: in each, the first of
   * its names that exists. `unknown` is true while a name TeX would try first is not known yet.
   */
  const candidates = (bases: readonly string[], target: string, texOnly: boolean) => {
    // \include reads only `.tex` files; \input also takes the name as given.
    const names = target.endsWith(".tex")
      ? [target]
      : texOnly
        ? [`${target}.tex`]
        : TEXT_EXTENSION.test(target)
          ? [target, `${target}.tex`]
          : [`${target}.tex`, target];
    const found: string[] = [];
    let unknown = false;
    for (const base of new Set(bases))
      for (const name of names) {
        const candidate = resolveLatexPath(base, name);
        if (candidate === null) continue;
        if (files.has(candidate) || options.unreadable?.has(candidate)) {
          asked.add(candidate);
          found.push(candidate);
          if (files.has(candidate) && !counted.has(candidate)) {
            counted.add(candidate);
            retained += files.get(candidate)!.contents.length;
          }
          break;
        }
        if (!options.absent?.has(candidate)) {
          if (request(candidate)) visited.add(candidate);
          else result.incomplete = unread = true;
          unknown = true;
          break;
        }
        asked.add(candidate);
        absent.add(candidate);
      }
    return { found: [...new Set(found)], unknown };
  };
  /**
   * An include kept in place where TeX may read it. Its files are read for what they do, not
   * shown: if none changes how includes are read or leaves text unread, later includes are
   * still proved.
   */
  const settle = (paths: readonly string[], stack: readonly string[]) => {
    result.incomplete = true;
    for (const path of paths) {
      visited.add(path);
      const file = files.get(path);
      if (!file || options.checking?.has(path) || stack.includes(path)) {
        unread = true;
        continue;
      }
      const checked = assembleVisualProject(path, files, {
        ...(options.absent ? { absent: options.absent } : {}),
        ...(options.unreadable ? { unreadable: options.unreadable } : {}),
        ...(options.held ? { held: options.held } : {}),
        jobname,
        directories,
        checking: new Set([...(options.checking ?? []), ...stack, path]),
      });
      for (const read of checked.paths) visited.add(read);
      for (const name of checked.absent) absent.add(name);
      for (const name of checked.missing) if (!request(name)) unread = true;
      if (checked.changesIncludes) result.changesIncludes = true;
      if (checked.unsettled || checked.missing.length || checked.errors.length) unread = true;
    }
  };
  /**
   * `imports` is the import package's path list as TeX holds it while reading this file: the
   * directories of the enclosing `\import`, `\subimport` and `\subfile` commands, innermost
   * first, relative to the directory TeX runs in. Inside an import TeX searches them before that
   * directory.
   */
  const expand = (
    path: string,
    stack: readonly string[],
    imports: readonly string[],
    bodyOnly: boolean,
    // Text of the including files still to come after this one.
    reserve: number,
  ) => {
    visited.add(path);
    const file = files.get(path);
    if (!file) {
      result.missing.push(path);
      return;
    }
    if (file.truncated) {
      if (stack.length === 0)
        result.errors.push(`${path} is too large to load completely for visual editing.`);
      result.incomplete = true;
      return;
    }
    const occurrence = ++occurrences;
    const source = file.contents;
    // An unbounded inline code span may hide or expose an include.
    const scan = scanLatexProjectFile(source);
    if (scan.uncertain) {
      result.errors.push(`${path} has inline code Visual cannot read exactly.`);
      return;
    }
    const clean = scan.masked;
    let search: string[] = [];
    let preambleEnd: number | undefined;
    let docmute = false;
    if (scan.unfollowed) result.incomplete = unread = true;
    let start = 0,
      end = source.length;
    if (bodyOnly) {
      const boundary = latexDocumentBoundary(source);
      if (boundary) {
        start = boundary.bodyFrom;
        end = boundary.bodyTo;
      }
    }
    // What follows a command, read however far it reaches within the text TeX reads here.
    const next = (pattern: RegExp, from: number) => {
      pattern.lastIndex = from;
      const match = pattern.exec(clean);
      return match && match.index + match[0].length <= end ? match : null;
    };
    let cursor = start;
    const firstSpan = result.spans.length;
    let depth = 0;
    // Open conditions, innermost last. Only a literal `\iffalse` or `\iftrue` is known to skip
    // or read its branch; any other `\if…` may take arguments or test anything.
    const conditions: ("skip" | "read" | "unknown")[] = [];
    let skipTo = start;
    const tokens = /\\([A-Za-z]+|[^\r\n])|[{}]/gu;
    tokens.lastIndex = start;
    let token: RegExpExecArray | null;
    while (scan.inspect && (token = tokens.exec(clean)) && token.index < end) {
      const at = token.index;
      if (at < skipTo) {
        tokens.lastIndex = skipTo;
        continue;
      }
      if (token[0] === "{") {
        depth++;
        continue;
      }
      if (token[0] === "}") {
        depth--;
        continue;
      }
      const name = token[1]!;
      const after = at + token[0].length;
      if (!(name.startsWith("if") || INCLUDE_COMMANDS.has(name) || INSPECTED.has(name))) continue;
      const skipped = conditions.includes("skip");
      // docmute lets an ordinary input be a standalone document. Require
      // an unconditional, literal package declaration in the root preamble.
      if (name === "usepackage") {
        if (
          path === root &&
          depth === 0 &&
          conditions.length === 0 &&
          next(/\s*\{\s*docmute\s*\}/uy, after) &&
          at < (preambleEnd ??= latexPreambleEnd(source))
        )
          docmute = true;
        continue;
      }
      if (name === "newif") {
        // The flag it declares is not opened here.
        const declaration = next(/\\[A-Za-z@]+/uy, latexSpacesEnd(source, after, end));
        if (declaration) skipTo = declaration.index + declaration[0].length;
        continue;
      }
      if (name === "loop") {
        const loopEnd = latexLoopEnd(clean, after);
        // An unclosed loop reads the rest of the file as its body.
        if (loopEnd === null) conditions.push("unknown");
        else {
          // How often the body runs is not known: an include in it reads what it reads.
          if (INCLUDE_PATTERN.test(clean.slice(after, loopEnd))) result.incomplete = unread = true;
          skipTo = loopEnd;
        }
        continue;
      }
      // Only a standing, literal search list in the root preamble is evidence
      // for a fallback. Never infer a directory from a similarly named file.
      if (
        name === "def" &&
        path === root &&
        depth === 0 &&
        !conditions.length &&
        clean.startsWith("\\input@path", latexSpacesEnd(source, after))
      ) {
        const list =
          /^\\def\s*\\input@path\s*\{((?:\s*\{[A-Za-z0-9_./-]+\/\}){1,16})\s*\}\s*\\makeatother\b/u.exec(
            source.slice(at),
          );
        if (
          list &&
          /\\makeatletter\s*$/u.test(clean.slice(0, at)) &&
          !/\\(?:begingroup|bgroup|begin|let|string|expandafter|csname)\b/u.test(
            clean.slice(0, at),
          ) &&
          own().indexOf("\\input@path") === own().lastIndexOf("\\input@path")
        ) {
          const folders = Array.from(list[1]!.matchAll(/\{([^{}]+)\}/gu), (m) =>
            resolveLatexPath(rootDirectory, m[1]!),
          );
          if (folders.every((folder): folder is string => folder !== null)) search = folders;
        }
      }
      if (DEFINITION_COMMANDS.has(name)) {
        skipTo = definition(name, source, clean, after, end, [...stack, path]);
        tokens.lastIndex = Math.max(tokens.lastIndex, skipTo);
        continue;
      }
      if (latexOpensConditional(name, source, after, own)) {
        conditions.push(name === "iffalse" ? "skip" : name === "iftrue" ? "read" : "unknown");
        continue;
      }
      if (name === "fi" || name === "else" || name === "or") {
        // A closing with nothing open: a command Visual cannot see opened a condition. A file
        // read only for what it does keeps it to itself.
        if (conditions.length === 0) result.changesIncludes ||= !options.locked;
        else if (name === "fi") conditions.pop();
        else if (name === "else" && conditions.at(-1) !== "unknown")
          conditions.push(conditions.pop() === "skip" ? "read" : "skip");
        continue;
      }
      if (name === "end" || name === "endinput") {
        const document = name === "end" && next(/\s*\{document\}/uy, after);
        if ((name === "end" && !document) || skipped) continue;
        if (depth !== 0 || conditions.length !== 0) {
          // It may stop here or not.
          unread = true;
          continue;
        }
        if (document) {
          // TeX reads nothing after the document's end, in this file or the ones around it.
          end = after + document[0].length;
          ended = true;
          break;
        }
        // TeX stops reading the file at the end of this line; the rest of the line is read.
        const line = /^[^\r\n]*/u.exec(clean.slice(after, end))![0];
        if (/\S/u.test(line)) {
          end = after + line.length;
          continue;
        }
        end = at;
        break;
      }
      if (!INCLUDE_COMMANDS.has(name)) continue;
      // `\input@path`, read with `@` as a letter, is not an include.
      if (name === "input" && clean[after] === "@") continue;
      // A branch TeX skips for certain reads nothing.
      if (skipped) continue;
      // From here on an include either expands or stays in place as source.
      if (options.fragment || options.locked || unread) {
        result.incomplete = unread = true;
        continue;
      }
      // In a group or condition TeX may read it or not: kept in place, its file checked.
      const kept = depth !== 0 || conditions.length !== 0;
      const imported = /^(?:sub)?(?:import|inputfrom|includefrom)$/u.test(name);
      const nextSubfile = name === "subfile" || name === "subfileinclude";
      const pageBreak = /include/u.test(name);
      const star = imported ? (next(/\s*\*/uy, after)?.[0].length ?? 0) : 0;
      const bare =
        name === "input" && !next(/\s*\{/uy, after) ? bareFileName(source, after, end) : null;
      const braced = imported
        ? next(/\s*\{([^{}]*)\}\s*\{([^{}]+)\}/duy, after + star)
        : bare
          ? null
          : next(/\s*\{([^{}]+)\}/duy, after);
      const args = bare
        ? [source.slice(after, after + bare.length), bare.name]
        : braced?.map((value, index) => {
            if (!index) return value;
            const [from, to] = braced.indices![index]!;
            return latexFileSpelling(source.slice(from, to));
          });
      // A macro in the path, or a bare `\input` where TeX's primitive and LaTeX's lookup
      // differ: an import's search list or a second directory.
      if (
        !args ||
        /\\/u.test(args[1]!) ||
        (imported && /\\/u.test(args[2]!)) ||
        (bare && (imports.length > 0 || directories.length > 1)) ||
        (kept && imports.length > 0)
      ) {
        result.incomplete = unread = true;
        continue;
      }
      const consumed = star + args[0]!.length;
      // A braced name may be quoted as a whole; any other quote is not a plain path.
      let target = (imported ? args[2]! : args[1]!).trim();
      const rawDirectory = imported ? latexFileName(args[1]!) : "";
      if (bare === null && /^".*"$/su.test(target)) target = target.slice(1, -1);
      // TeX reads a run of spaces as one: a file spelled with the run is another file, and with
      // both there Visual does not choose.
      const spelled = target;
      target = latexFileName(target);
      const alias = spelled === target ? null : spelled;
      if (
        /"/u.test(target) ||
        ((imported || nextSubfile) && spelled !== target) ||
        (imported && rawDirectory !== args[1]!.trim())
      ) {
        result.incomplete = unread = true;
        continue;
      }
      let nextImports = imports;
      if (imported || nextSubfile) {
        // `\subfile{dir/name}` is `\subimport{dir/}{name}`. `\import` starts again where TeX
        // runs; the `sub` forms extend the current import directory. TeX then reads the file by
        // its whole path, searching the import list first.
        const split = target.lastIndexOf("/") + 1;
        let extension = nextSubfile ? target.slice(0, split) : rawDirectory;
        if (nextSubfile) target = target.slice(split);
        if (extension && !extension.endsWith("/")) extension += "/";
        const current = name.startsWith("sub") ? (imports[0] ?? "") : "";
        if (importDirectory(`${current}${extension}`) === null) {
          result.incomplete = unread = true;
          continue;
        }
        nextImports = [`${current}${extension}`, ...imports];
        target = `${current}${extension}${target}`;
      }
      const bases = nextImports.length
        ? [
            ...nextImports.map((entry) => importDirectory(entry)!),
            ...directories.slice(1),
            rootDirectory,
          ]
        : directories;
      if (asked.size >= READ_LIMIT) {
        result.incomplete = unread = true;
        continue;
      }
      let { found, unknown } = candidates(bases, target, pageBreak);
      // A missing literal header leaves its effects unknown. Keep the command
      // and watch all earlier candidates so a closer file takes precedence.
      if (
        !unknown &&
        found.length === 0 &&
        path === root &&
        name === "input" &&
        !kept &&
        !bare &&
        !alias &&
        directories.length === 1 &&
        target &&
        at < (preambleEnd ??= latexPreambleEnd(source)) &&
        preambleEnd < source.length
      ) {
        for (const base of search) {
          ({ found, unknown } = candidates([base], target, false));
          if (unknown || found.length) break;
        }
        if (!unknown && !found.length) result.missingPreambleInput ??= target;
      }
      const namesake = alias === null ? null : candidates(bases, alias, pageBreak);
      // Read in batches; the include stays in place until every candidate is known. One that
      // is not there reads nothing.
      if (unknown || namesake?.unknown) {
        if (kept) result.incomplete = true;
        continue;
      }
      // Kept in place, more than one file TeX may read, depending on where it searches, or a
      // file spelled as written beside the one TeX reads, or one a hook names: none is proved,
      // and each is checked.
      if (
        kept ||
        found.length > 1 ||
        namesake?.found.length ||
        found.some((file) => options.held?.has(file.split("/").at(-1)!))
      ) {
        settle(found, [...stack, path]);
        continue;
      }
      if (found.length === 0) {
        // A path may search further than Visual could prove.
        if (/input@path/u.test(own())) result.incomplete = true;
        continue;
      }
      const targetPath = found[0]!;
      const included = files.get(targetPath);
      if (!included) {
        // There, and the workspace refused the read.
        visited.add(targetPath);
        result.incomplete = unread = true;
        continue;
      }
      const circular = [...stack, path].includes(targetPath);
      const tail = reserve + end - (after + consumed);
      const tooLong = length + (at - cursor) + included.contents.length + tail > SOURCE_LIMIT;
      if (tooLong) full = true;
      if (
        circular ||
        included.truncated ||
        stack.length + 1 >= DEPTH_LIMIT ||
        occurrences >= INCLUDE_LIMIT ||
        tooLong ||
        scanLatexProjectFile(included.contents).uncertain
      ) {
        // Kept in place. A file already read stays part of the document's inputs; past a
        // limit its own includes are not known.
        visited.add(targetPath);
        if (!circular) result.incomplete = unread = true;
        continue;
      }
      append(source.slice(cursor, at), path, cursor, occurrence);
      cursor = after + consumed;
      (result.includeTrace ??= []).push({
        parent: occurrence,
        command: source.slice(at, cursor),
        target: targetPath,
      });
      if (pageBreak) append("\n\\clearpage\n", null, 0, occurrence);
      // Reuse subfile body spans, without changing the include's directory.
      // Preserve the original physical offsets for edits and undo.
      const muted =
        docmute &&
        (name === "input" || name === "include") &&
        at > (preambleEnd ?? source.length) &&
        /^\s*(?:\\nonstopmode\s*)?\\documentclass(?![A-Za-z@])/u.test(
          scanLatexProjectFile(included.contents).masked,
        );
      expand(targetPath, [...stack, path], nextImports, nextSubfile || muted, tail);
      // File EOF ends a TeX input line, including an unterminated comment.
      if (last !== "\n") append("\n", null, 0, occurrence);
      if (ended) {
        end = cursor;
        break;
      }
      if (pageBreak) append("\n\\clearpage\n", null, 0, occurrence);
      tokens.lastIndex = cursor;
    }
    append(source.slice(cursor, end), path, cursor, occurrence);
    if (result.spans.length === firstSpan) {
      const offset = length;
      result.spans.push({ from: offset, to: offset, path, sourceFrom: start, occurrence });
    }
  };
  /**
   * Skip a definition and return where it ends; its body is not run here. One making a name
   * close a condition changes how includes are read. An include in its body with a literal name
   * is a file TeX may read, checked as kept in place; one named by a parameter adds nothing.
   */
  const definition = (
    command: string,
    source: string,
    clean: string,
    after: number,
    end: number,
    stack: readonly string[],
  ): number => {
    const read = (pattern: RegExp) => {
      pattern.lastIndex = after;
      const match = pattern.exec(clean);
      return match && match.index + match[0].length <= end ? match : null;
    };
    if (command === "let") {
      const assignment = read(/\s*\\([A-Za-z@]+)\s*=?\s*(?:\\([A-Za-z@]+|[^\r\n])|[^\s])/uy);
      if (!assignment) return after;
      if (/^(?:fi|else|or)$/u.test(assignment[2] ?? "")) result.changesIncludes = true;
      return after + assignment[0].length;
    }
    const latex = !/^[gex]?def$/u.test(command);
    const head = latex
      ? read(
          /\s*\*?\s*(?:\{\s*\\([A-Za-z@]+)\s*\}|\\([A-Za-z@]+))\s*(\[[^\]]*\]\s*)?(\[[^\]]*\]\s*)?/uy,
        )
      : read(/\s*\\([A-Za-z@]+)([^{]*)/uy);
    if (!head) return after;
    const bodyFrom = after + head[0].length;
    const bodyEnd = groupEnd(clean, bodyFrom);
    if (bodyEnd === null) return bodyFrom;
    for (const call of clean.slice(bodyFrom, bodyEnd).matchAll(BODY_INCLUDE)) {
      result.incomplete = true;
      const [from, to] = call.indices![2]!;
      const named = latexFileSpelling(source.slice(bodyFrom + from, bodyFrom + to)).replace(
        /\\jobname(?![A-Za-z@])\s*/gu,
        jobname,
      );
      if (/[#\\]/u.test(named)) continue;
      const literal = /^(?:input|include)$/u.test(call[1]!)
        ? /^\{([^{}]*)\}\s*$/u.exec(named)
        : null;
      if (!literal) {
        unread = true;
        continue;
      }
      const { found, unknown } = candidates(
        directories,
        latexFileName(literal[1]!),
        call[1] === "include",
      );
      if (unknown) unread = true;
      else settle(found, stack);
    }
    return bodyEnd;
  };
  expand(root, [], [], false, 0);
  result.unsettled = unread || ended;
  result.source = chunks.join("");
  result.paths = [...visited];
  result.missing = [...new Set(result.missing)];
  result.absent = [...absent].filter((path) => !files.has(path));
  result.errors = [...new Set(result.errors)];
  publishProjectSpans(result.spans);
  return result;
}

export interface PhysicalLatexSourceEdit extends DocumentSourceEdit {
  readonly documentId: string;
}

export type VisualProjectEditPlan = {
  readonly edits: ReadonlyMap<string, PhysicalLatexSourceEdit>;
  readonly error: string | null;
};

/** Whether consecutive spans are one unbroken stretch of one appearance of one file. */
function oneOwner(spans: readonly SourceSpan[]): boolean {
  return spans.every((after, index) => {
    const before = spans[index - 1];
    return (
      !before ||
      (after.path === before.path &&
        after.occurrence === before.occurrence &&
        after.from === before.to &&
        after.sourceFrom === before.sourceFrom + before.to - before.from)
    );
  });
}

// How far an edit is followed through a run of equal characters.
const SLIDE_LIMIT = 4096;

/**
 * Where else an edit could sit with the same result. Removing or inserting text inside a run of
 * equal characters (`aaaa` → `aaa`) gives the same text at any place in the run, so the edit's
 * own offsets do not show which of the run's characters the writer changed.
 */
function equivalentRange(
  source: string,
  patch: DocumentSourcePatch,
): { from: number; start: number; end: number; to: number } {
  // The edit's smallest form first: text it rewrites unchanged is not part of it.
  let { start, end, replacement } = patch;
  let same = 0;
  while (
    start + same < end &&
    same < replacement.length &&
    source[start + same] === replacement[same]
  )
    same += 1;
  start += same;
  replacement = replacement.slice(same);
  same = 0;
  while (
    end - same > start &&
    same < replacement.length &&
    source[end - 1 - same] === replacement[replacement.length - 1 - same]
  )
    same += 1;
  end -= same;
  replacement = replacement.slice(0, replacement.length - same);
  // The edited text, read rightwards from `start` and leftwards from its end.
  const forward = (index: number) =>
    index < replacement.length ? replacement[index] : source[end + index - replacement.length];
  const backward = (index: number) =>
    index < replacement.length
      ? replacement[replacement.length - 1 - index]
      : source[start - 1 - (index - replacement.length)];
  let right = 0;
  while (
    right < SLIDE_LIMIT &&
    start + right < source.length &&
    forward(right) === source[start + right]
  )
    right += 1;
  // Inserting \begin before \end can share the line breaks and the first
  // backslash. Moving the insertion past that backslash would split a
  // command, so it is not another possible caret in the next file.
  if (
    patch.start === patch.end &&
    right < SLIDE_LIMIT &&
    source.slice(start, start + right).includes("\\")
  )
    right = Math.max(0, latexCommandBoundaryBefore(source, start + right) - start);
  let left = 0;
  while (left < SLIDE_LIMIT && end - 1 - left >= 0 && backward(left) === source[end - 1 - left])
    left += 1;
  // Equal text past the cap is not known to end: the edit may belong anywhere beyond it.
  return {
    from: left === SLIDE_LIMIT ? 0 : start - left,
    start,
    end,
    to: right === SLIDE_LIMIT ? source.length : end + right,
  };
}

/** Keep the exact ordered include tree, even when deleting all text in a chapter.
 * A byte-preserving command can otherwise disappear into a comment or group. */
export function sameVisualIncludes(before: VisualProjectDocument, after: VisualProjectDocument) {
  const trace = before.includeTrace;
  return (
    !!trace?.length &&
    trace.length === after.includeTrace?.length &&
    trace.every(({ parent, command, target }, index) => {
      const next = after.includeTrace![index]!;
      return next.parent === parent && next.command === command && next.target === target;
    })
  );
}

/** A selection names its endpoints explicitly. The parent commands are holes
 * in the physical ranges, and the assembler owns the input's final newline.
 * Neither belongs in a file patch. Never split an inferred source diff here. */
function splitProjectSelection(
  document: VisualProjectDocument,
  files: ReadonlyMap<string, VisualProjectFile>,
  spans: readonly SourceSpan[],
  patch: DocumentSourcePatch,
  append: (path: string, patch: DocumentSourcePatch) => void,
) {
  if (
    !document.includeTrace?.length ||
    document.errors.length ||
    document.missing.length ||
    document.incomplete ||
    document.changesIncludes ||
    !spans[0]?.path ||
    !spans.at(-1)?.path ||
    patch.expected === undefined
  )
    return false;
  let cursor = patch.start;
  const paths = new Set<string>();
  for (const span of spans) {
    const from = Math.max(patch.start, span.from);
    const to = Math.min(patch.end, span.to);
    if (from !== cursor || from > to) return false;
    cursor = to;
    if (from === to) continue;
    const expected = document.source.slice(from, to);
    if (span.path === null) {
      if (expected !== "\n" || from !== span.from || to !== span.to) return false;
      continue;
    }
    const path = span.path;
    const bound = bindProjectSpan(document, files, span, { from, to });
    if (
      !bound?.owner ||
      repeatedProjectSpans(document, path).some((other) => other.occurrence !== span.occurrence)
    )
      return false;
    paths.add(path);
    const replacement =
      from === patch.start ? withFileLineEnds(files.get(path)!.contents, patch.replacement) : "";
    if (expected !== replacement)
      append(path, { start: bound.from, end: bound.to, expected, replacement });
  }
  return cursor === patch.end && paths.size > 1;
}

/** Map already-owned original-coordinate patches; never infer an edit from a text diff. */
export function planVisualProjectEdit(
  document: VisualProjectDocument,
  edit: LatexSourceEdit,
  files: ReadonlyMap<string, VisualProjectFile>,
  root: string,
  target?: LatexVisualEditRequest["expectedTarget"],
): VisualProjectEditPlan {
  const refused = (error: string): VisualProjectEditPlan => ({
    edits: new Map(),
    error,
  });
  if (target && (edit.physical || edit.root || edit.patches.length !== 1))
    return refused("The live selection no longer matches this edit.");
  if (edit.source !== document.source)
    return refused("The source changed while this edit was being prepared.");
  if (
    edit.projectSelection &&
    (target ||
      edit.physical ||
      edit.root ||
      edit.patches.length !== 1 ||
      edit.patches[0]!.start >= edit.patches[0]!.end)
  )
    return refused("The live selection no longer matches this edit.");
  const byFile = new Map<string, DocumentSourcePatch[]>();
  const append = (path: string, patch: DocumentSourcePatch) => {
    const patches = byFile.get(path) ?? [];
    // One physical range can appear through repeated inputs. Apply an identical edit once.
    if (
      !patches.some(
        (previous) =>
          previous.start === patch.start &&
          previous.end === patch.end &&
          previous.replacement === patch.replacement &&
          previous.expected === patch.expected,
      )
    )
      patches.push(patch);
    byFile.set(path, patches);
  };
  // Mapped body patches per appearance of each included file, before deduplication.
  const appearances = new Map<string, Map<number, string[]>>();
  try {
    validateDocumentSourcePatches(document.source, edit.patches);
    for (const patch of edit.patches) {
      let span: SourceSpan | undefined;
      if (patch.start === patch.end) {
        span = insertionSpan(document, patch.start, patch.insertionAffinity);
      } else {
        const spans = document.spans.filter(
          (item) => item.from < patch.end && item.to > patch.start,
        );
        if (edit.projectSelection) {
          if (
            !splitProjectSelection(document, files, spans, patch, append) ||
            !latexSourceEditKeepsLocks(projectLatexVisualDocument(document.source), edit)
          )
            return refused(
              "This selection crosses protected or ambiguous included-file boundaries.",
            );
          continue;
        }
        span = spans[0];
        if (!oneOwner(spans))
          return refused(
            "This edit crosses included-file boundaries. Edit each file's content separately.",
          );
      }
      // An edit that could equally sit in text of another file or appearance changes whatever
      // the offsets name, not necessarily what the writer touched. Moving only line breaks or
      // spaces between files changes no text.
      const range = equivalentRange(document.source, patch);
      const moved = (left: number, right: number) =>
        /\S/u.test(document.source.slice(left, right)) &&
        document.spans.some(
          (item) =>
            item.from < right &&
            item.to > left &&
            (item.path !== span?.path || item.occurrence !== span.occurrence),
        );
      if (span && (moved(range.from, range.start) || moved(range.end, range.to)))
        return refused(
          "This edit crosses included-file boundaries. Edit each file's content separately.",
        );
      if (!span?.path || patch.start < span.from || patch.end > document.source.length)
        return refused(
          "This boundary belongs to an include command. Change that command in Source.",
        );
      const file = files.get(span.path);
      if (!file) return refused(`The source for ${span.path} is no longer available.`);
      const bound = bindProjectSpan(document, files, span, { from: patch.start, to: patch.end });
      if (!bound)
        return refused("The source map is no longer current. Reopen the document before editing.");
      const { from: start, to: end } = bound;
      if (
        target &&
        (span.path !== target.path ||
          span.occurrence !== target.occurrence ||
          start !== target.start ||
          end !== target.end ||
          file.revision !== target.revision ||
          file.owner?.documentId !== target.documentId ||
          file.owner.editVersion !== target.editVersion)
      )
        return refused("The live selection no longer matches this edit.");
      const expected = document.source.slice(patch.start, patch.end);
      const replacement = edit.preserveLineEndings
        ? patch.replacement
        : withFileLineEnds(file.contents, patch.replacement);
      append(span.path, { start, end, replacement, expected });
      const byAppearance = appearances.get(span.path) ?? new Map<number, string[]>();
      byAppearance.set(span.occurrence, [
        ...(byAppearance.get(span.occurrence) ?? []),
        JSON.stringify([start, end, replacement]),
      ]);
      appearances.set(span.path, byAppearance);
    }
    // A file shown more than once takes one edit, made identically in every appearance it
    // touches: two different inserts at one physical offset would both land in both.
    for (const byAppearance of appearances.values()) {
      const lists = [...byAppearance.values()].map((list) => list.join("\n"));
      if (lists.some((list) => list !== lists[0]))
        return refused(
          "This file appears more than once here. Make the same edit in each appearance, or edit it in Source.",
        );
    }
    if (edit.root) {
      const file = files.get(root);
      if (!file || file.contents !== edit.root.source)
        return refused("The root document changed while this edit was being prepared.");
      validateDocumentSourcePatches(file.contents, edit.root.patches);
      for (const patch of edit.root.patches)
        append(root, { ...patch, expected: file.contents.slice(patch.start, patch.end) });
    }
    for (const physical of edit.physical ?? []) {
      // A rename moves a stable document owner, not its history.
      const path = document.paths.find(
        (candidate) => files.get(candidate)?.owner?.documentId === physical.documentId,
      );
      const file = path === undefined ? undefined : files.get(path);
      if (!path || !file || file.contents !== physical.source)
        return refused("This source-history edit no longer belongs to the current document.");
      validateDocumentSourcePatches(file.contents, physical.patches);
      for (const patch of physical.patches)
        append(path, { ...patch, expected: file.contents.slice(patch.start, patch.end) });
    }
    // A file shown more than once changes in every appearance, also ones the edit did not
    // touch, and each may read it under other definitions: none may change a locked piece.
    for (const [path, patches] of byFile) {
      const spans = repeatedProjectSpans(document, path);
      const occurrences = [...new Set(spans.map((span) => span.occurrence))];
      if (occurrences.length < 2) continue;
      const assembled: DocumentSourcePatch[] = [];
      for (const patch of patches)
        for (const occurrence of occurrences) {
          const span = spans.find(
            (item) =>
              item.occurrence === occurrence &&
              item.sourceFrom <= patch.start &&
              patch.end <= item.sourceFrom + item.to - item.from,
          );
          if (!span)
            return refused(
              "This file appears more than once here. Make the same edit in each appearance, or edit it in Source.",
            );
          const start = span.from + patch.start - span.sourceFrom;
          assembled.push({ ...patch, start, end: start + patch.end - patch.start });
        }
      assembled.sort((left, right) => left.start - right.start || left.end - right.end);
      if (
        !latexSourceEditKeepsLocks(projectLatexVisualDocument(document.source), {
          source: document.source,
          patches: assembled,
        })
      )
        return refused(
          "This file appears more than once here. Make the same edit in each appearance, or edit it in Source.",
        );
    }
    const edits = new Map<string, PhysicalLatexSourceEdit>();
    for (const [path, patches] of byFile) {
      const file = files.get(path)!;
      if (!file.owner) return refused(`Open ${path} to edit it.`);
      const { documentId } = file.owner;
      if (
        document.paths.some(
          (other) => other !== path && files.get(other)?.owner?.documentId === documentId,
        )
      )
        return refused("Multiple project paths share this document. Edit it in Source.");
      if (file.truncated) return refused(`${path} is not completely loaded for editing.`);
      validateDocumentSourcePatches(file.contents, patches);
      edits.set(path, {
        documentId: file.owner.documentId,
        basedOnVersion: file.owner.editVersion,
        patches,
      });
    }
    return { edits, error: null };
  } catch (error) {
    if (error instanceof DocumentSourcePatchError)
      return refused(`This edit no longer matches a safe source range (${error.problem}).`);
    throw error;
  }
}

/**
 * The request for an open file's own session, carrying a project plan's already mapped patches.
 * They are physical: mapping them again by position would lose the side of an insertion at the
 * file's very start or end.
 */
export function selectedVisualFileEdit(
  path: string,
  contents: string,
  edit: PhysicalLatexSourceEdit,
): LatexSourceEdit {
  return {
    source: contents,
    patches: [],
    physical: [{ path, documentId: edit.documentId, source: contents, patches: edit.patches }],
  };
}

/** Plans an edit against one open file and its working owner, as the file's surface does. */
export function planVisualFileEdit(
  path: string,
  file: VisualProjectFile,
  edit: LatexSourceEdit,
): VisualProjectEditPlan {
  return planVisualProjectEdit(
    {
      source: file.contents,
      spans: [{ from: 0, to: file.contents.length, path, sourceFrom: 0, occurrence: 1 }],
      paths: [path],
      missing: [],
      absent: [],
      incomplete: false,
      changesIncludes: false,
      unsettled: false,
      errors: [],
    },
    edit,
    new Map([[path, file]]),
    path,
  );
}
