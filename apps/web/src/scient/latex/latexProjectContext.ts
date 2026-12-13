import {
  assembleVisualProject,
  latexPathDirectory,
  resolveLatexPath,
  type VisualProjectDocument,
  type VisualProjectFile,
} from "./latexProjectVisual";
import {
  latexDocumentBoundary,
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
}

const PACKAGE_LIMIT = 64;
const LOADS =
  /\\(usepackage|RequirePackage|documentclass|LoadClass)\s*(?:\[[^\]]*\]\s*)?\{([^{}]*)\}/gu;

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

/**
 * The declarations of a package or class Visual can read, as preamble text: each made at the
 * top level and unconditionally, in order. Everything else in the file is package code Visual
 * never runs; leaving it out keeps a standard environment the package redefines, or a statement
 * it declares conditionally, as it would be without the package.
 */
export function readablePackageDeclarations(text: string): string {
  const clean = maskLatexSource(text, { literals: true });
  const kept: string[] = [];
  const tokens = /\\([A-Za-z@]+|[^\r\n])|[{}]/gu;
  let depth = 0;
  let conditional = 0;
  const conditionals = new Set<string>();
  let stop = clean.length;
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
      const declared = /^\s*\\([A-Za-z@]+)/u.exec(clean.slice(after, after + 256));
      if (declared) {
        tokens.lastIndex = after + declared[0].length;
        conditionals.add(declared[1]!);
      }
      continue;
    }
    if (latexOpensConditional(name, clean.slice(after, after + 64), conditionals)) {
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
    if (!PACKAGE_DECLARATIONS.has(name)) continue;
    // The command, an optional star, a defined name and its bracket and brace groups.
    let end = after;
    const star = /^\s*\*/u.exec(clean.slice(end, end + 64));
    if (star) end += star[0].length;
    const defined = /^\s*\\[A-Za-z@]+/u.exec(clean.slice(end, end + 256));
    if (defined && name !== "theoremstyle") end += defined[0].length;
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
    if (depth !== 0 || conditional !== 0 || groups === 0) continue;
    const statement = clean.slice(token.index, end);
    // A package's internal commands, and commands that run TeX code, are its own business.
    if (
      ["newcommand", "providecommand", "renewcommand", "def", "DeclareMathOperator"].includes(
        name,
      ) &&
      (/@/u.test(statement) ||
        /\\(?:[egx]?def|let|if[A-Za-z]*|fi|else|csname|expandafter|catcode|futurelet|afterassignment)(?![A-Za-z])/u.test(
          statement.slice(token[0].length).replace(/^\s*\*?\s*\{?\s*\\[A-Za-z@]+/u, ""),
        ))
    )
      continue;
    if (["renewcommand", "def"].includes(name)) {
      // Only a literal name such as `\lemmaname`; a package's redefinition of anything else
      // would change what Visual shows for every document using it.
      const body = /\{([^{}]*)\}$/u.exec(statement)?.[1];
      if (body === undefined || /[\\#%$&_^~]/u.test(body) || /\]\s*\{[^{}]*\}$/u.test(statement))
        continue;
      if (name === "def" && !/^\\def\s*\\[A-Za-z@]+\s*\{/u.test(statement)) continue;
    }
    kept.push(statement);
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
  const none: VisualProjectContext = { setupSource: document.source, paths: [], missing: [] };
  const boundary = latexDocumentBoundary(document.source);
  if (!boundary) return none;
  const preambleEnd = latexPreambleEnd(document.source);
  const rootDirectory = latexPathDirectory(root);
  const directories = [rootDirectory];
  const missing = new Set<string>();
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
  const withPackages = (text: string): string => {
    const clean = maskLatexSource(text, { literals: true });
    let result = "";
    let cursor = 0;
    for (const load of clean.matchAll(LOADS)) {
      const extension = /class/iu.test(load[1]!) ? ".cls" : ".sty";
      const found: string[] = [];
      for (const name of load[2]!.split(",").map((item) => item.trim())) {
        if (!name || !/^[^\\#$%{}]+$/u.test(name) || packages.size >= PACKAGE_LIMIT) continue;
        const path = find(
          directories.map((base) =>
            resolveLatexPath(base, name.endsWith(extension) ? name : `${name}${extension}`),
          ),
        );
        if (path === null || packages.has(path)) continue;
        packages.add(path);
        // A package is read with `@` as a letter: `\th@plain` is one name, `\if@draft` a
        // condition and `\@ifnextchar` a macro taking arguments, not `\th` or `\if`.
        const contents = readablePackageDeclarations(files.get(path)!.contents).replace(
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
  if (!prefix && packages.size === 0) return { ...none, missing: [...missing] };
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
  };
}
