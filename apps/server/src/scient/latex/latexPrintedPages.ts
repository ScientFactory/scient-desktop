// oxlint-disable effecttsgo/node-builtin-import -- latexmk identifies files by MD5; input identity is a host SHA-256 digest.
/**
 * Shadow evidence, shown nowhere: the page a standard `\pageref{key}` expands to in one PDF, proved
 * by a last pass that read the auxiliary bytes it wrote. It does not prove the sources still match
 * (the surrounding build evidence does that), or that the document left `\pageref` alone.
 */
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  parseLatexmkDatabase,
  parseLatexPassOutputs,
  recordedWorkspacePath,
} from "./flsManifest.ts";
import { type LatexBuildEvidence, latexEvidenceIdentifiesInputs } from "./latexBuildEvidence.ts";
import type { LatexEngine, LatexInvocation, LatexToolchainKind } from "./latexCommand.ts";

const MAX_CHILD_AUXILIARIES = 64;
const MAX_LABELS = 20_000;
// SyncTeX reads the shared receipt for each source lookup. Limit the total
// addition, including tool inputs and escaped paths, even below MAX_LABELS.
const MAX_PAGE_RECEIPT_BYTES = 128 * 1024;
/** For every file one capture reads, together. */
const MAX_CAPTURE_BYTES = 32_000_000;

/** Literal keys whose use in a source can be matched without running TeX. */
const LABEL_KEY = /^(?! )(?!.* {2})[A-Za-z0-9:./_ -]{1,150}(?<! )$/u;
/** Arabic and Roman. Other page styles, and an empty page, are withheld rather than guessed. */
const PAGE = /^(?:[0-9]{1,32}|[ivxlcdm]{1,32}|[IVXLCDM]{1,32})$/u;
const Sha256 = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));

const LatexPrintedPagesRejection = Schema.Literals([
  /** Only pdfLaTeX under latexmk records what this proof needs. */
  "engine-unsupported",
  /** An input was not pinned to the same bytes on both sides of the run. */
  "inputs-unidentified",
  /** The recorder, latexmk's database or the log is missing, partial or reports a failed step. */
  "record-incomplete",
  /** A chapter's auxiliary file is missing or was not made by this run, as with `\includeonly`. */
  "chapter-not-built",
  "auxiliary-unsupported",
  /** The last pass read different auxiliary bytes from those it left behind. */
  "not-settled",
  /** LaTeX itself asked for another run or could not resolve a reference. */
  "references-unresolved",
  "too-large",
  "capture-failed",
]);
export type LatexPrintedPagesRejection = typeof LatexPrintedPagesRejection.Type;

const identity = {
  schemaVersion: Schema.Literal(1),
  /** Names the workspace and the root document. */
  documentKey: Schema.NonEmptyString,
  /** The one production this was read from; the PDF revision is on the surrounding evidence. */
  runId: Schema.NonEmptyString,
  recipe: Schema.Struct({
    engine: Schema.String,
    toolchain: Schema.String,
    version: Schema.NullOr(Schema.String),
    /** The command line without its throwaway output folder. Inherited variables are not in it. */
    commandSha256: Sha256,
  }),
};

export const LatexPrintedPages = Schema.Union([
  Schema.Struct({
    ...identity,
    status: Schema.Literal("candidate"),
    /** Key and page. Pairs, because a key may be any word, `__proto__` included. */
    pages: Schema.Array(
      Schema.Tuple([
        Schema.String.check(Schema.isPattern(LABEL_KEY)),
        Schema.String.check(Schema.isPattern(PAGE)),
      ]),
    ),
    /** Keys LaTeX recorded that are defined twice or outside the supported forms. */
    withheldKeys: Schema.Int,
    /** Workspace files only BibTeX or Biber read. The build evidence does not list them. */
    toolInputs: Schema.Array(
      Schema.Struct({ path: Schema.String, sha256: Sha256, byteLength: Schema.Int }),
    ),
    /**
     * Files read from outside the workspace, mostly the TeX distribution. Their contents were not
     * identified, so a reader cannot treat the input set as complete without deciding about them.
     */
    unidentifiedInputs: Schema.Int,
  }),
  Schema.Struct({
    ...identity,
    status: Schema.Literal("rejected"),
    reason: LatexPrintedPagesRejection,
  }),
]);
export type LatexPrintedPages = typeof LatexPrintedPages.Type;

const isPrintedPages = Schema.is(LatexPrintedPages);

/** Evidence files are only trusted for the document they were written for. */
export const latexPrintedPagesFor = (
  documentKey: string,
  value: unknown,
): LatexPrintedPages | undefined =>
  isPrintedPages(value) && value.documentKey === documentKey ? value : undefined;

/**
 * The balanced `{...}` groups that make up all of `source`, or `null` if anything else is there.
 * A bare `%` would hide the rest of the line from TeX.
 */
function bracedGroups(source: string): ReadonlyArray<string> | null {
  const groups: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (depth === 0 && character !== "{") return null;
    if (character === "%") return null;
    if (character === "\\") index += 1;
    else if (character === "{") {
      if (depth === 0) start = index + 1;
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0) groups.push(source.slice(start, index));
    }
  }
  return depth === 0 ? groups : null;
}

export interface LatexAuxiliaryRecord {
  /** One entry per definition. `null` when the key or its page is not in a supported form. */
  readonly labels: ReadonlyArray<readonly [key: string, page: string | null]>;
  /** Auxiliary files this one reads, in order. */
  readonly children: ReadonlyArray<string>;
}

/**
 * Reads label records as data, never running a command. `null` when a record or a child cannot be
 * told apart from its surroundings, since an unread one could redefine any key.
 */
export function parseLatexAuxiliary(source: string): LatexAuxiliaryRecord | null {
  const labels: Array<readonly [string, string | null]> = [];
  const children: string[] = [];
  for (const rawLine of source.split(/\r?\n/u)) {
    const line = rawLine.trim();
    const definitions = line.match(/\\newlabel\s*\{/gu)?.length ?? 0;
    if (/\\@input(?![A-Za-z@])/u.test(line)) {
      const child = /^\\@input\{([^{}\\%#"]+\.aux)\}$/u.exec(line)?.[1];
      if (child === undefined) return null;
      children.push(child);
    } else if (definitions > 0) {
      const record = /^\\newlabel\s*(?=\{)/u.exec(line);
      const groups =
        record && definitions === 1 ? bracedGroups(line.slice(record[0].length)) : null;
      if (groups?.length !== 2) return null;
      const [key, value] = groups as [string, string];
      // LaTeX writes two fields; hyperref and newer kernels write five.
      const fields = value.startsWith("{") ? bracedGroups(value) : null;
      const page = fields?.length === 2 || fields?.length === 5 ? fields[1]! : "";
      labels.push([key, LABEL_KEY.test(key) && PAGE.test(page) ? page : null]);
    }
  }
  return { labels, children };
}

/**
 * Whether LaTeX's own end-of-run checks leave anything open. Independent of the byte comparison:
 * latexmk keeps the state after the run for a file it first meets in the last pass.
 * The log wraps at a fixed width, so a message can be split anywhere.
 */
export const latexLogLeavesReferencesOpen = (log: string): boolean =>
  /Label\(s\) may have changed|There were undefined (?:references|citations)|re\)?run (?:to get|latex|biber|bibtex)/iu.test(
    log.replace(/\r?\n/gu, ""),
  );

class Rejected extends Schema.TaggedError<Rejected>()("LatexPrintedPagesRejected", {
  reason: LatexPrintedPagesRejection,
}) {}

const digest = (algorithm: "md5" | "sha256", bytes: Uint8Array | string) =>
  NodeCrypto.createHash(algorithm).update(bytes).digest("hex");

export interface LatexPrintedPagesInput {
  readonly documentKey: string;
  readonly runId: string;
  readonly engine: LatexEngine;
  readonly toolchain: { readonly kind: LatexToolchainKind; readonly version: string | null };
  readonly invocation: LatexInvocation;
  readonly workspaceRoot: string;
  readonly rootRelativePath: string;
  readonly compileDirectory: string;
  readonly workDirectory: string;
  /** Workspace inputs hashed before the engine started and after it finished. */
  readonly before: LatexBuildEvidence;
  readonly after: LatexBuildEvidence;
  /** Every file the run read, or `null` when that cannot be known. */
  readonly read: ReadonlyArray<string> | null;
}

const capture = Effect.fn("latexPrintedPages.capture")(function* (input: LatexPrintedPagesInput) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const reject = (reason: LatexPrintedPagesRejection) => Effect.fail(new Rejected({ reason }));

  if (input.toolchain.kind !== "latexmk" || input.engine !== "pdflatex") {
    return yield* reject("engine-unsupported");
  }
  if (input.read === null || !latexEvidenceIdentifiesInputs(input.before, input.after)) {
    return yield* reject("inputs-unidentified");
  }

  let remainingBytes = MAX_CAPTURE_BYTES;
  /** A name from a run's records, opened only as a plain file that really is under `root`. */
  const readInside = Effect.fn("latexPrintedPages.readInside")(function* (
    root: string,
    relativePath: string,
    missing: LatexPrintedPagesRejection,
  ) {
    const real = yield* Effect.all([
      fileSystem.realPath(root),
      fileSystem.realPath(path.resolve(root, relativePath)),
    ]).pipe(Effect.catchTags({ PlatformError: () => reject(missing) }));
    const inside = path.relative(real[0], real[1]);
    if (inside === "" || inside.split(/[\\/]/u)[0] === ".." || path.isAbsolute(inside)) {
      return yield* reject(missing);
    }
    const info = yield* fileSystem
      .stat(real[1])
      .pipe(Effect.catchTags({ PlatformError: () => reject(missing) }));
    if (info.type !== "File") return yield* reject(missing);
    if (info.size > BigInt(remainingBytes)) return yield* reject("too-large");
    const bytes = yield* fileSystem
      .readFile(real[1])
      .pipe(Effect.catchTags({ PlatformError: () => reject(missing) }));
    remainingBytes -= bytes.byteLength;
    return bytes;
  });
  const readOutput = (relativePath: string, missing: LatexPrintedPagesRejection) =>
    readInside(input.workDirectory, relativePath, missing);
  // Records may carry legacy-encoded text. One byte per character keeps every byte distinct.
  const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");

  const jobName = path.basename(input.invocation.pdfPath).replace(/\.pdf$/iu, "");
  const utf8 = new TextDecoder();
  const recorder = utf8.decode(yield* readOutput(`${jobName}.fls`, "record-incomplete"));
  const database = utf8.decode(yield* readOutput(`${jobName}.fdb_latexmk`, "record-incomplete"));
  const pass = parseLatexPassOutputs({ ...input, contents: recorder });
  const rules = parseLatexmkDatabase({ ...input, contents: database });
  const engineRule = rules?.find((rule) => rule.name === "pdflatex");
  if (
    !rules ||
    !engineRule ||
    rules.some((rule) => rule.lastResult !== "0") ||
    !["pdf", "log", "aux"].every((extension) => pass.written.has(`${jobName}.${extension}`))
  ) {
    return yield* reject("record-incomplete");
  }

  // The evidence hashes what the engine's recorder names. latexmk's database has the state of the
  // bibliographies when BibTeX read them, which pins those to the bytes on disk now.
  const identified = new Set(input.after.dependencies.map((dependency) => dependency.path));
  const toolPaths = new Set<string>();
  const outside = new Set<string>();
  for (const file of input.read) {
    const workspacePath = recordedWorkspacePath(input.workspaceRoot, file);
    if (workspacePath === null) outside.add(file);
    else if (!identified.has(workspacePath)) toolPaths.add(workspacePath);
  }
  const toolInputs: Array<{ path: string; sha256: string; byteLength: number }> = [];
  for (const toolPath of [...toolPaths].sort()) {
    const bytes = yield* readInside(input.workspaceRoot, toolPath, "inputs-unidentified");
    const states = rules
      .flatMap((rule) => rule.sources)
      .filter((source) => source.workspacePath === toolPath);
    if (states.length === 0 || !states.every((state) => matches(state, bytes))) {
      return yield* reject("inputs-unidentified");
    }
    toolInputs.push({
      path: toolPath,
      sha256: digest("sha256", bytes),
      byteLength: bytes.byteLength,
    });
  }

  /** Read by the last pass before it was written again, and left with the same bytes. */
  const readSettled = Effect.fn("latexPrintedPages.readSettled")(function* (
    name: string,
    missing: LatexPrintedPagesRejection,
  ) {
    if (!pass.readFirst.has(name) || !pass.written.has(name)) return yield* reject(missing);
    const state = engineRule.sources.find((source) => source.generatedPath === name);
    if (!state || engineRule.rewrittenBeforeRead.has(name)) return yield* reject("not-settled");
    const bytes = yield* readOutput(name, missing);
    if (!matches(state, bytes)) return yield* reject("not-settled");
    const record = parseLatexAuxiliary(text(bytes));
    return record ?? (yield* reject("auxiliary-unsupported"));
  });

  const root = yield* readSettled(`${jobName}.aux`, "not-settled");
  const children = new Set(root.children);
  if (children.size !== root.children.length || children.has(`${jobName}.aux`)) {
    return yield* reject("auxiliary-unsupported");
  }
  if (children.size > MAX_CHILD_AUXILIARIES) return yield* reject("too-large");
  const labels = [...root.labels];
  for (const child of children) {
    const record = yield* readSettled(child, "chapter-not-built");
    // `\include` cannot nest, so a deeper tree was written by something else.
    if (record.children.length > 0) return yield* reject("auxiliary-unsupported");
    labels.push(...record.labels);
  }
  if (labels.length > MAX_LABELS) return yield* reject("too-large");

  const log = text(yield* readOutput(`${jobName}.log`, "record-incomplete"));
  if (latexLogLeavesReferencesOpen(log)) return yield* reject("references-unresolved");

  const pages = new Map<string, string | null>();
  for (const [key, page] of labels) pages.set(key, pages.has(key) ? null : page);
  const supported = [...pages].filter((entry): entry is [string, string] => entry[1] !== null);
  return {
    pages: supported,
    withheldKeys: pages.size - supported.length,
    toolInputs,
    unidentifiedInputs: outside.size,
  };
});

const matches = (
  state: { readonly byteLength: string; readonly md5: string },
  bytes: Uint8Array,
): boolean => state.byteLength === String(bytes.byteLength) && state.md5 === digest("md5", bytes);

/**
 * Call between the engine's exit and publication, while the run's private folder still exists.
 * Never fails and never asks for another run: a build must end the same way with or without this.
 */
export const captureLatexPrintedPages = Effect.fn("latexPrintedPages.captureLatexPrintedPages")(
  function* (
    input: LatexPrintedPagesInput,
  ): Effect.fn.Return<LatexPrintedPages, never, FileSystem.FileSystem | Path.Path> {
    const path = yield* Path.Path;
    const throwaway = path.basename(input.workDirectory);
    const base = {
      schemaVersion: 1 as const,
      documentKey: input.documentKey,
      runId: input.runId,
      recipe: {
        engine: input.engine,
        toolchain: input.toolchain.kind,
        version: input.toolchain.version,
        commandSha256: digest(
          "sha256",
          [input.invocation.command, ...input.invocation.args]
            .map((argument) => argument.replaceAll(throwaway, "<output>"))
            .join("\0"),
        ),
      },
    };
    const rejected = (reason: LatexPrintedPagesRejection): LatexPrintedPages => ({
      ...base,
      status: "rejected",
      reason,
    });
    return yield* capture(input).pipe(
      Effect.map((found): LatexPrintedPages => {
        const candidate = { ...base, status: "candidate" as const, ...found };
        return Buffer.byteLength(JSON.stringify(candidate)) <= MAX_PAGE_RECEIPT_BYTES
          ? candidate
          : rejected("too-large");
      }),
      Effect.catch((error) => Effect.succeed(rejected(error.reason))),
      Effect.catchDefect(() => Effect.succeed(rejected("capture-failed"))),
    );
  },
);
