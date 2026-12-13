import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import type { LatexBuildPageAnchors, LatexSourcePageAnchors } from "./latexPageMarkers";
import {
  validateDocumentSourcePatches,
  DocumentSourcePatchError,
  type DocumentSourceEdit,
  type DocumentSourcePatch,
} from "@scientfactory/scient-document";
import type { LatexSourceEdit, LatexOwnedSourcePatch } from "./latexSourceEditPlan";
import { latexSourceEditKeepsLocks, projectLatexVisualDocument } from "./latexVisualDocument";
import {
  latexDocumentBoundary,
  latexLoopEnd,
  latexOpensConditional,
  latexUncertainLiterals,
  maskLatexSource,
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
  /**
   * Paths that exist but could not be read. An include of one stays in place as source; TeX
   * would read that file, so no later candidate is tried.
   */
  readonly unreadable?: { has(path: string): boolean };
}

// A larger project keeps its remaining includes in place as source, include by include.
const INCLUDE_LIMIT = 4096;
const SOURCE_LIMIT = 4_000_000;
const DEPTH_LIMIT = 32;
// Files one assembly may ask for in all, and at once. Includes past them stay in place.
const READ_LIMIT = 1024;
const BATCH_LIMIT = 64;
// The longest path a macro may expand to.
const PATH_LIMIT = 4096;
const INCLUDE_PATTERN =
  /\\(?:sub)?(?:input|include|subfile|subfileinclude|import|inputfrom|includefrom)(?![A-Za-z])/u;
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
const PACKAGE_LOADS = new Set(["usepackage", "RequirePackage", "documentclass", "LoadClass"]);
const INSPECTED = new Set([
  ...DEFINITION_COMMANDS,
  ...PACKAGE_LOADS,
  "begingroup",
  "endgroup",
  "bgroup",
  "egroup",
  "newif",
  "loop",
  "csname",
  "end",
  "endinput",
  "includeonly",
]);
const TEXT_EXTENSION = /\.[A-Za-z0-9_]{1,8}$/u;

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
function bareFileName(text: string): { readonly length: number; readonly name: string } | null {
  let at = /^[ \t]*/u.exec(text)![0].length;
  let quoted = false;
  let name = "";
  for (; at < text.length; at++) {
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
  return quoted || name === "" ? null : { length: at, name };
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
 * Assemble a root and the files it reads, as TeX reads them, with a source map to each file.
 * Only provable include paths are followed; any other include stays in place as the including
 * file's own source, which Visual shows protected.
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
    errors: [],
  };
  const directories = options.directories?.length ? options.directories : [directory(root)];
  const rootDirectory = directories[0]!;
  // An import directory, relative to where TeX runs; an empty one is that directory.
  const importDirectory = (entry: string) =>
    entry ? resolveLatexPath(rootDirectory, entry) : rootDirectory;
  const visited = new Set<string>();
  const absent = new Set<string>();
  // Literal macro values by name; null once a definition is not provably literal.
  const macros = new Map<string, string | null>();
  let includeOnly: Set<string> | null = null;
  // Conditionals declared with `\newif` so far.
  const conditionals = new Set<string>();
  let occurrences = 0;
  // The document's text so far, joined once at the end: its pieces, length and last character.
  const chunks: string[] = [];
  let length = 0;
  let last = "";
  // Whether a file has inline code Visual cannot read exactly, by path.
  const uncertain = new Map<string, boolean>();
  // Every file an include has asked for, found or not.
  const asked = new Set<string>();
  const append = (text: string, path: string | null, sourceFrom: number, occurrence: number) => {
    if (text.length === 0) return;
    const from = length;
    chunks.push(text);
    length += text.length;
    last = text[text.length - 1]!;
    result.spans.push({ from, to: length, path, sourceFrom, occurrence });
  };
  const expandMacros = (text: string): string | null => {
    let value = text;
    for (let round = 0; round < 8; round++) {
      let unknown = false;
      // Stop a value that grows past any path before building it.
      let size = value.length;
      const next = value.replace(/\\([A-Za-z]+) */gu, (match, name: string) => {
        const literal = unknown ? null : macros.get(name);
        if (literal == null) unknown = true;
        else if ((size += literal.length - match.length) > PATH_LIMIT) unknown = true;
        return unknown ? "" : literal!;
      });
      if (unknown) return null;
      // A macro that names itself never ends.
      if (next === value) return /\\/u.test(value) ? null : value;
      value = next;
    }
    return /\\/u.test(value) ? null : value;
  };
  /** The file an include names: the first candidate not known to be absent. */
  const locate = (
    bases: readonly string[],
    target: string,
    texOnly: boolean,
  ): { path: string | null; tried: string[] } => {
    // \include reads only `.tex` files; \input also takes the name as given.
    const names = target.endsWith(".tex")
      ? [target]
      : texOnly
        ? [`${target}.tex`]
        : TEXT_EXTENSION.test(target)
          ? [target, `${target}.tex`]
          : [`${target}.tex`, target];
    const tried: string[] = [];
    for (const base of new Set(bases))
      for (const name of names) {
        const candidate = resolveLatexPath(base, name);
        if (candidate === null || tried.includes(candidate)) continue;
        tried.push(candidate);
        if (files.has(candidate) || !options.absent?.has(candidate))
          return { path: candidate, tried };
      }
    return { path: null, tried };
  };
  const forgotten = new Set<string>();
  /** Make unknown every name a project package or class file defines, and those it loads. */
  const forgetPackage = (bases: readonly string[], name: string, extension: string) => {
    if (!name || /[\\#{}$%]/u.test(name)) return;
    const file = name.endsWith(extension) ? name : `${name}${extension}`;
    const path = bases
      .map((base) => resolveLatexPath(base, file))
      .find((candidate) => candidate !== null && files.has(candidate));
    if (!path || forgotten.has(path)) return;
    forgotten.add(path);
    const clean = maskLatexSource(files.get(path)!.contents, { literals: true });
    // A name built from text can be any name.
    if (/\\(?:csname|@namedef)(?![A-Za-z@])/u.test(clean))
      for (const known of macros.keys()) macros.set(known, null);
    for (const match of clean.matchAll(
      /\\(?:[gex]?def|let|futurelet|(?:new|renew|provide)command|DeclareRobustCommand|(?:New|Renew|Provide|Declare)DocumentCommand)\s*\*?\s*\{?\s*\\([A-Za-z@]+)/gu,
    ))
      macros.set(match[1]!, null);
    for (const load of clean.matchAll(
      /\\(usepackage|RequirePackage|LoadClass)\s*(?:\[[^\]]*\]\s*)?\{([^{}]*)\}/gu,
    ))
      for (const item of load[2]!.split(","))
        forgetPackage(bases, item.trim(), load[1] === "LoadClass" ? ".cls" : ".sty");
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
    subfile: boolean,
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
    if (latexUncertainLiterals(source).length) {
      result.errors.push(`${path} has inline code Visual cannot read exactly.`);
      return;
    }
    const clean = maskLatexSource(source, { literals: true, opaqueEnvironments: ["comment"] });
    // Inputs Visual does not follow: what they read is not known here.
    if (/\\(?:InputIfFileExists|@@?input|@iinput|@input@)(?![A-Za-z@])/u.test(clean))
      result.incomplete = true;
    let start = 0,
      end = source.length;
    if (subfile) {
      const boundary = latexDocumentBoundary(source);
      if (boundary) {
        start = boundary.bodyFrom;
        end = boundary.bodyTo;
      }
    }
    let cursor = start;
    const firstSpan = result.spans.length;
    let depth = 0;
    // `\begingroup` and `\bgroup` groups: definitions made in them are local.
    let local = 0;
    let conditional = 0;
    let skipTo = start;
    const tokens = /\\([A-Za-z]+|[^\r\n])|[{}]/gu;
    tokens.lastIndex = start;
    let token: RegExpExecArray | null;
    while ((token = tokens.exec(clean)) && token.index < end) {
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
      if (!(
        name.startsWith("if") ||
        name === "fi" ||
        INCLUDE_COMMANDS.has(name) ||
        INSPECTED.has(name)
      ))
        continue;
      const rest = clean.slice(after, Math.min(end, after + 4096));
      if (name === "newif") {
        const declaration = /^\s*\\(if[A-Za-z]+)/u.exec(rest);
        if (declaration) {
          skipTo = after + declaration[0].length;
          conditionals.add(declaration[1]!);
        }
        continue;
      }
      if (name === "loop") {
        const loopEnd = latexLoopEnd(clean, after);
        // An unclosed loop reads the rest of the file as its body.
        if (loopEnd === null) conditional++;
        else skipTo = loopEnd;
        continue;
      }
      if (name === "csname") {
        // A name built here can define or change anything; never trust its literal value.
        const built = /^\s*([A-Za-z]+)\s*\\endcsname/u.exec(rest);
        if (built) macros.set(built[1]!, null);
        continue;
      }
      if (name === "begingroup" || name === "bgroup") {
        local++;
        continue;
      }
      if (name === "endgroup" || name === "egroup") {
        local = Math.max(0, local - 1);
        continue;
      }
      if (PACKAGE_LOADS.has(name)) {
        // A project's own package or class can redefine any name; what it defines is unknown.
        const loaded = /^\s*(?:\[[^\]]*\]\s*)?\{([^{}]*)\}/u.exec(rest);
        for (const item of loaded?.[1]?.split(",") ?? [])
          forgetPackage(directories, item.trim(), /class/iu.test(name) ? ".cls" : ".sty");
        continue;
      }
      if (DEFINITION_COMMANDS.has(name)) {
        skipTo = definition(
          name,
          clean,
          after,
          end,
          depth === 0 && local === 0 && conditional === 0,
        );
        tokens.lastIndex = Math.max(tokens.lastIndex, skipTo);
        continue;
      }
      if (latexOpensConditional(name, rest, conditionals)) {
        conditional++;
        continue;
      }
      if (name === "fi") {
        conditional = Math.max(0, conditional - 1);
        continue;
      }
      if (name === "end" && depth === 0 && conditional === 0 && /^\s*\{document\}/u.test(rest)) {
        // TeX ignores the remainder after the root's document environment.
        end = after + /^\s*\{document\}/u.exec(rest)![0].length;
        break;
      }
      if (name === "endinput" && depth === 0 && conditional === 0) {
        // TeX stops reading the file at the end of this line; the rest of the line is read.
        const line = /^[^\r\n]*/u.exec(clean.slice(after, end))![0];
        if (/\S/u.test(line)) {
          end = after + line.length;
          continue;
        }
        end = at;
        break;
      }
      if (name === "includeonly" && depth === 0 && conditional === 0) {
        const args = /^\s*\{([^{}]*)\}/u.exec(rest);
        if (args)
          includeOnly = new Set(
            args[1]!.split(",").map((item) => item.trim().replace(/\.tex$/u, "")),
          );
        continue;
      }
      if (!INCLUDE_COMMANDS.has(name)) continue;
      // From here on an include either expands or stays in place as source.
      if (depth !== 0 || conditional !== 0 || options.fragment) {
        result.incomplete = true;
        continue;
      }
      const imported = /^(?:sub)?(?:import|inputfrom|includefrom)$/u.test(name);
      const nextSubfile = name === "subfile" || name === "subfileinclude";
      const pageBreak = /include/u.test(name);
      const star = imported ? (/^\s*\*/u.exec(rest)?.[0].length ?? 0) : 0;
      const bare =
        name === "input" && !/^\s*\{/u.test(rest)
          ? bareFileName(source.slice(after, Math.min(end, after + 4096)))
          : null;
      const args = imported
        ? /^\s*\{([^{}]*)\}\s*\{([^{}]+)\}/u.exec(rest.slice(star))
        : bare
          ? [source.slice(after, after + bare.length), bare.name]
          : /^\s*\{([^{}]+)\}/u.exec(rest);
      if (!args) {
        result.incomplete = true;
        continue;
      }
      const consumed = star + args[0]!.length;
      const rawTarget = expandMacros((imported ? args[2]! : args[1]!).trim());
      const rawDirectory = imported ? expandMacros(args[1]!.trim()) : "";
      if (rawTarget === null || rawDirectory === null) {
        result.incomplete = true;
        continue;
      }
      // A braced name may be quoted as a whole; any other quote is not a plain path.
      let target = rawTarget.trim();
      if (bare === null && /^".*"$/su.test(target)) target = target.slice(1, -1);
      if (/"/u.test(target)) {
        result.incomplete = true;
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
          result.incomplete = true;
          continue;
        }
        nextImports = [`${current}${extension}`, ...imports];
        target = `${current}${extension}${target}`;
      }
      if (
        pageBreak &&
        includeOnly &&
        !includeOnly.has(target.replace(/\.tex$/u, "")) &&
        !includeOnly.has(target)
      ) {
        // LaTeX compares the name \include is given, with its import path. An excluded
        // \include still ends the page; its file is not read.
        append(source.slice(cursor, at), path, cursor, occurrence);
        cursor = after + consumed;
        append("\n\\clearpage\n", null, 0, occurrence);
        continue;
      }
      const bases = nextImports.length
        ? [
            ...nextImports.map((entry) => importDirectory(entry)!),
            ...directories.slice(1),
            rootDirectory,
          ]
        : directories;
      if (asked.size >= READ_LIMIT) {
        result.incomplete = true;
        continue;
      }
      const { path: targetPath, tried } = locate(bases, target, pageBreak);
      for (const candidate of tried) {
        asked.add(candidate);
        // One created later is read instead.
        if (candidate !== targetPath) absent.add(candidate);
      }
      if (targetPath === null) continue;
      const included = files.get(targetPath);
      if (!included && options.unreadable?.has(targetPath)) {
        visited.add(targetPath);
        result.incomplete = true;
        continue;
      }
      // Read in batches; the rest stay in place until those arrive.
      if (!included && result.missing.length >= BATCH_LIMIT) continue;
      const circular = [...stack, path].includes(targetPath);
      // An unbounded inline code span may hide or expose an include: the file is not read here.
      if (included && !uncertain.has(targetPath))
        uncertain.set(targetPath, latexUncertainLiterals(included.contents).length > 0);
      const tail = reserve + end - (after + consumed);
      if (
        circular ||
        included?.truncated ||
        uncertain.get(targetPath) === true ||
        stack.length + 1 >= DEPTH_LIMIT ||
        occurrences >= INCLUDE_LIMIT ||
        (included && length + (at - cursor) + included.contents.length + tail > SOURCE_LIMIT)
      ) {
        // Kept in place. A file already read stays part of the document's inputs; past a
        // limit its own includes are not known.
        if (included) visited.add(targetPath);
        if (!circular) result.incomplete = true;
        continue;
      }
      append(source.slice(cursor, at), path, cursor, occurrence);
      cursor = after + consumed;
      if (pageBreak) append("\n\\clearpage\n", null, 0, occurrence);
      expand(targetPath, [...stack, path], nextImports, nextSubfile, tail);
      // File EOF ends a TeX input line, including an unterminated comment.
      if (last !== "\n") append("\n", null, 0, occurrence);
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
   * Record a macro definition starting after its command and return where it ends. Only a
   * parameterless definition with a literal body, made at the top level and unconditionally,
   * gives its name a usable value; any other definition makes the name unknown.
   */
  const definition = (
    command: string,
    clean: string,
    after: number,
    end: number,
    certain: boolean,
  ): number => {
    const rest = clean.slice(after, Math.min(end, after + 65536));
    if (command === "let") {
      const assignment = /^\s*\\([A-Za-z@]+)\s*=?\s*(?:\\(?:[A-Za-z]+|[^\r\n])|[^\s])/u.exec(rest);
      if (!assignment) return after;
      macros.set(assignment[1]!, null);
      return after + assignment[0].length;
    }
    const latex = !/^[gex]?def$/u.test(command);
    const head = latex
      ? /^\s*\*?\s*(?:\{\s*\\([A-Za-z@]+)\s*\}|\\([A-Za-z@]+))\s*(\[[^\]]*\]\s*)?(\[[^\]]*\]\s*)?/u.exec(
          rest,
        )
      : /^\s*\\([A-Za-z@]+)([^{]*)/u.exec(rest);
    if (!head) return after;
    const name = (head[1] ?? head[2])!;
    const parameters = latex ? head[3] !== undefined : (head[2] ?? "").trim() !== "";
    const bodyFrom = after + head[0].length;
    const bodyEnd = groupEnd(clean, bodyFrom);
    if (bodyEnd === null) {
      macros.set(name, null);
      return bodyFrom;
    }
    const body = clean.slice(bodyFrom + 1, bodyEnd - 1);
    // A command that includes files when used makes the inputs unknowable here.
    if (INCLUDE_PATTERN.test(body)) result.incomplete = true;
    if (command === "providecommand" && macros.has(name)) return bodyEnd;
    const literal =
      certain &&
      !parameters &&
      !/[{}#%]/u.test(body) &&
      /^[^\\]*(?:\\[A-Za-z]+(?![A-Za-z])[^\\]*)*$/u.test(body);
    // `\edef` and `\xdef` keep the value their body has now, not what its macros mean later.
    macros.set(
      name,
      !literal ? null : /^[ex]def$/u.test(command) ? expandMacros(body.trim()) : body.trim(),
    );
    return bodyEnd;
  };
  expand(root, [], [], false, 0);
  result.source = chunks.join("");
  result.paths = [...visited];
  result.missing = [...new Set(result.missing)];
  result.absent = [...absent].filter((path) => !files.has(path));
  result.errors = [...new Set(result.errors)];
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

function insertionSpan(
  document: VisualProjectDocument,
  offset: number,
  affinity: LatexOwnedSourcePatch["insertionAffinity"],
): SourceSpan | undefined {
  const interior = document.spans.find(
    (span) => span.path !== null && span.from < offset && offset < span.to,
  );
  if (interior) return interior;
  if (!affinity) return undefined;
  const spans = document.spans.filter(
    (span) =>
      span.path !== null && (affinity === "before" ? span.to === offset : span.from === offset),
  );
  // Empty includes can share an assembled offset. Never guess which occurrence owns it.
  return spans.length === 1 ? spans[0] : undefined;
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

/** Map already-owned original-coordinate patches; never infer an edit from a text diff. */
export function planVisualProjectEdit(
  document: VisualProjectDocument,
  edit: LatexSourceEdit,
  files: ReadonlyMap<string, VisualProjectFile>,
  root: string,
): VisualProjectEditPlan {
  const refused = (error: string): VisualProjectEditPlan => ({
    edits: new Map(),
    error,
  });
  if (edit.source !== document.source)
    return refused("The source changed while this edit was being prepared.");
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
      const start = span.sourceFrom + patch.start - span.from;
      const end = start + patch.end - patch.start;
      const expected = document.source.slice(patch.start, patch.end);
      if (file.contents.slice(start, end) !== expected)
        return refused("The source map is no longer current. Reopen the document before editing.");
      append(span.path, { start, end, replacement: patch.replacement, expected });
      const byAppearance = appearances.get(span.path) ?? new Map<number, string[]>();
      byAppearance.set(span.occurrence, [
        ...(byAppearance.get(span.occurrence) ?? []),
        JSON.stringify([start, end, patch.replacement]),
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
    if (byFile.size > 1)
      return refused(
        "This edit also changes another file. Add the required declaration in Source, then retry the edit.",
      );
    // A file shown more than once changes in every appearance, also ones the edit did not
    // touch, and each may read it under other definitions: none may change a locked piece.
    for (const [path, patches] of byFile) {
      const spans = document.spans.filter((span) => span.path === path);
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
      errors: [],
    },
    edit,
    new Map([[path, file]]),
    path,
  );
}

const placedAnchors = new WeakMap<LatexBuildPageAnchors, LatexSourcePageAnchors>();
/** Per build and file: the contents last checked and whether they were compiled. */
const checkedFiles = new WeakMap<
  LatexBuildPageAnchors,
  Map<string, { readonly contents: string; readonly compiled: boolean }>
>();

function contentRevisions(contents: string) {
  const encoder = new TextEncoder();
  return [contents, `\uFEFF${contents}`].map(
    (text) => `sha256:${bytesToHex(sha256(encoder.encode(text)))}`,
  );
}

/**
 * Place build page anchors only while every displayed source revision matches the build. Cache
 * hashes per contents and placement per build; stale pages cannot describe an edited assembled
 * document.
 */
export function placeBuildPageAnchors(
  build: LatexBuildPageAnchors,
  document: VisualProjectDocument,
  files: ReadonlyMap<string, VisualProjectFile>,
): LatexSourcePageAnchors | null {
  const placed = placedAnchors.get(build);
  if (placed) return placed;
  let checked = checkedFiles.get(build);
  if (!checked) checkedFiles.set(build, (checked = new Map()));
  for (const path of document.paths) {
    const contents = files.get(path)?.contents;
    if (contents === undefined) continue;
    let entry = checked.get(path);
    if (entry?.contents !== contents) {
      const revision = build.sourceRevisions[path];
      entry = {
        contents,
        compiled: revision !== undefined && contentRevisions(contents).includes(revision),
      };
      checked.set(path, entry);
    }
    if (!entry.compiled) return null;
  }
  const lineStarts = new Map<string, number[]>();
  const starts = (contents: string, path: string) => {
    let result = lineStarts.get(path);
    if (!result) {
      result = [0];
      for (let index = 0; index < contents.length; index++)
        if (contents.charCodeAt(index) === 10) result.push(index + 1);
      lineStarts.set(path, result);
    }
    return result;
  };
  // Pages run forward through the document; several can begin on one long
  // source line. A file included more than once gives a page several possible
  // places after the previous page; such a page is left without a marker.
  const anchors: { page: number; offset: number }[] = [];
  let floor = 0;
  for (const anchor of [...build.anchors].toSorted((a, b) => a.page - b.page)) {
    const contents = files.get(anchor.relativePath)?.contents;
    if (contents === undefined) continue;
    const offset = starts(contents, anchor.relativePath)[anchor.line - 1];
    if (offset === undefined) continue;
    const candidates: number[] = [];
    for (const span of document.spans) {
      if (span.path !== anchor.relativePath) continue;
      if (offset < span.sourceFrom || offset >= span.sourceFrom + (span.to - span.from)) continue;
      const candidate = span.from + offset - span.sourceFrom;
      if (candidate >= floor) candidates.push(candidate);
    }
    if (candidates.length !== 1) continue;
    floor = candidates[0]!;
    anchors.push({ page: anchor.page, offset: floor });
  }
  const result = { key: build.key, source: document.source, pageCount: build.pageCount, anchors };
  placedAnchors.set(build, result);
  return result;
}
