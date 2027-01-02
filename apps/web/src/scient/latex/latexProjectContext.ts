import { latexAliasedDefinitions, latexDefinerAliases } from "@scientfactory/scient-document/latex";
import { latexDefinitionSites, latexPreambleDefinedNames } from "./latexCommandSignatures";
import { latexBodyDefinitionRun } from "./latexDocumentMacros";
import { latexDocumentOwnNames } from "./latexDocumentOwnCommands";
import {
  hideInternalNames,
  INPUTS,
  loadArgument,
  ProjectDeclarations,
  type DeferAt,
  type LoadAt,
} from "./latexPackageDeclarations";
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
  latexPreambleEnd,
  latexSourceCommands,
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
// An extension a file name carries of its own.
const TEXT_EXTENSION = /\.[A-Za-z0-9_]{1,8}$/u;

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
  // What was declared so far, in load order.
  const declarations = new ProjectDeclarations(project);
  const unknown = () => {
    uncertain = true;
    declarations.unknownFile();
    return "";
  };
  // File substitutions use the requested basename. A declaration in code that may
  // run is enough to withhold ownership. Conflicting replacements are not proved.
  const substitutions = new Map<string, string>();
  let anyReplaced = false;
  const register = (text: string) => {
    if (!text.includes("declare@file@substitution")) return;
    for (const [name, replacement] of includeFacts(text).substitutions) {
      if (!name || /[\\#]/u.test(name)) {
        uncertain = anyReplaced = true;
      } else if (substitutions.has(name) && substitutions.get(name) !== replacement)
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
    if (!declarations.declaresCommand(name)) return null;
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
        inserted += hideInternalNames(
          declarations.read(files.get(path)!.contents, {
            load: loadIn(owner && certain && !input),
            maybe: !certain || uncertain,
            defer: deferIn(false),
            classOptions,
          }),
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
      ? `${declarations.read(prefix, { own: true, load: loadIn(false), defer: deferIn(true) })}\n`
      : "") +
    declarations.read(ownPreamble, {
      own: true,
      load: loadIn(true),
      defer: deferIn(true),
      absentInclude,
    });
  // The document's files TeX may read but Visual does not show change what they change.
  const shown = new Set(document.spans.flatMap((span) => (span.path === null ? [] : [span.path])));
  let others = "";
  for (const path of options.others ?? document.paths) {
    const file = files.get(path);
    if (path === root || shown.has(path) || paths.has(path) || !file || file.truncated) continue;
    paths.add(path);
    register(file.contents);
    if (!substitutions.has(basename(path)))
      others += declarations.read(file.contents, { maybe: true, load: loadIn(false) });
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
    const read = declarations.read(hook.text, {
      own: hook.own,
      maybe: hook.maybe,
      load: loadIn(false),
      defer: deferIn(hook.own),
    });
    begin += hook.own ? `${read}\n` : hideInternalNames(read);
  }
  // Where any file may be replaced, each one read could have been another.
  if (anyReplaced) declarations.unknownFile();
  begin += declarations.unsettled(uncertain);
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
