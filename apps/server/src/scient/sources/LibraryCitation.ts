// oxlint-disable effecttsgo/node-builtin-import -- Rewrites project documents beside the Promise-based Sources store.
import {
  libraryDocumentsRoot,
  nestedLocation,
  readNestedLibraries,
} from "@scientfactory/scient-sources/project-files";
import * as NodeBuffer from "node:buffer";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  citationKeyComparisonValue,
  type ScientReferenceFindingKind,
  type ScientReferenceStatus,
  type ScientSourceActor,
  type ScientSourceRecord,
} from "@scientfactory/scient-sources";
import type {
  ScientLibraryLocation,
  ScientSourceStoreLocation,
} from "@scientfactory/scient-sources/library-root";
import {
  listScientProjectPinnedWorks,
  pinScientLibrarySource,
  readScientProjectPins,
  resolveScientProjectPins,
} from "@scientfactory/scient-sources/project-pins";
import {
  publishScientProjectFile,
  ScientProjectFilePublicationError,
} from "@scientfactory/scient-sources/project-files";
import {
  canonicalizeScientSourceRoot,
  listScientSourceRecords,
} from "@scientfactory/scient-sources/store";
import * as Schema from "effect/Schema";

import {
  checkReferences,
  SKIPPED_DIRECTORIES,
  type ResolveIdentifierBatch,
} from "../references/ReferenceCheck.ts";
import { createProjectCitationContext, projectCitationScope } from "./documentCitationContext.ts";
import { citationOccurrences } from "./citationOccurrences.ts";
import { renameCitationKeyInDocument } from "./citationKeyRename.ts";
import {
  syncManagedBibliography,
  syncPinnedBibliography,
  type ManagedBibliographyStatus,
} from "./ManagedBibliography.ts";

const isPublicationError = Schema.is(ScientProjectFilePublicationError);
const MAX_RENAMED_DOCUMENT_BYTES = 16 * 1024 * 1024;
const MAX_RENAME_DOCUMENTS = 20_000;
/** What matters before citing one source; document-level findings belong to a full check. */
const CITATION_FINDINGS: ReadonlySet<ScientReferenceFindingKind> = new Set([
  "identifier-not-found",
  "identifier-mismatch",
  "retracted",
  "editorial-notice",
  "published-version",
  "details-differ",
]);

function documentKind(path: string): "markdown" | "latex" | null {
  if (/\.(?:md|markdown|qmd|rmd)$/iu.test(path)) return "markdown";
  if (/\.(?:tex|ltx)$/iu.test(path)) return "latex";
  return null;
}

export interface CitationKeyRenameSkip {
  readonly path: string;
  readonly reason: string;
}

export interface CitationKeyRenameScan {
  readonly paths: ReadonlyArray<string>;
  readonly latexPaths?: readonly string[];
  readonly scope?: Awaited<ReturnType<typeof projectCitationScope>>;
  readonly skipped: ReadonlyArray<CitationKeyRenameSkip>;
}

/**
 * Markdown and LaTeX documents outside ignored and hidden folders, at any depth.
 * Hidden folders are reported, except .git and .scient; links are never followed.
 */
export async function scanCitationKeyRenameDocuments(
  root: string,
  mode: "rename" | "read" | "move" = "rename",
  previousKey?: string,
): Promise<CitationKeyRenameScan> {
  const storage = await canonicalizeScientSourceRoot(root);
  if (!(await libraryDocumentsRoot(storage))) return { paths: [], skipped: [] };
  const owner = nestedLocation(storage)?.owner ?? storage;
  const nodes = await readNestedLibraries(owner).catch((cause: unknown) => {
    if (mode === "rename" || owner !== storage)
      throw new Error(
        "Cannot determine citation ownership. Check .scient/library/libraries.json before renaming keys.",
        { cause },
      );
    return null;
  });
  const base = owner;
  const paths: string[] = [];
  const skipped: CitationKeyRenameSkip[] = [];
  if (!nodes)
    skipped.push({
      path: ".scient/library/libraries.json",
      reason: "Cannot read library folders. Only top-level documents were checked.",
    });
  const queue = [""];
  walk: while (queue.length > 0) {
    const directory = queue.shift()!;
    let entries;
    try {
      entries = await NodeFSP.readdir(NodePath.join(base, ...directory.split("/")), {
        withFileTypes: true,
      });
    } catch {
      skipped.push({ path: directory || ".", reason: "The folder could not be read." });
      continue;
    }
    for (const entry of entries.toSorted((left, right) => left.name.localeCompare(right.name))) {
      if (entry.name === ".git" || entry.name === ".scient") continue;
      const relative = directory ? `${directory}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!nodes) continue;
        const path = NodePath.join(base, relative);
        if (
          await NodeFSP.lstat(NodePath.join(path, ".scient/project.json")).then(
            () => true,
            (e: NodeJS.ErrnoException) => e.code !== "ENOENT",
          )
        )
          continue;
        if (entry.name.startsWith(".")) {
          // A hidden directory is outside the scan. An explicit include into it
          // is still an unresolved dependency and blocks a move.
          if (mode !== "move")
            skipped.push({ path: relative, reason: "Not searched: a hidden folder." });
        } else if (!SKIPPED_DIRECTORIES.has(entry.name)) queue.push(relative);
        continue;
      }
      if (documentKind(entry.name) === null) continue;
      if (!entry.isFile()) {
        skipped.push({
          path: relative,
          reason: "A link or special file; Scient does not follow it.",
        });
      } else if (paths.length >= MAX_RENAME_DOCUMENTS) {
        skipped.push({
          path: directory || ".",
          reason: `Not searched: the project has more than ${MAX_RENAME_DOCUMENTS.toLocaleString("en")} documents.`,
        });
        break walk;
      } else {
        paths.push(relative);
      }
    }
  }
  if (!nodes?.length) return { paths, skipped };
  const scope = await projectCitationScope(owner, nodes);
  const latexPaths = paths.filter((path) => documentKind(path) === "latex");
  // Read-only uses filter after matching keys to avoid reading every file twice.
  if (mode !== "rename") return { paths, skipped, scope, latexPaths };
  const context = createProjectCitationContext({ root: owner, latexPaths, works: [] });
  const selected: string[] = [];
  const id = nestedLocation(storage)?.id ?? ".";
  for (const path of paths) {
    const text = await context.text(path);
    if (typeof text !== "string") {
      skipped.push({ path, reason: text.problem });
      continue;
    }
    const doc = await context.document(path, documentKind(path)!, text);
    if (!scope.owners(path, doc.bibliographyPaths).has(id)) continue;
    if (
      previousKey &&
      doc.bibliographyPaths.some((p) => scope.managed(p) === id) &&
      doc.bibliographyPaths.some((p) => scope.managed(p) !== id) &&
      citationOccurrences(documentKind(path)!, text).some(
        (c) => citationKeyComparisonValue(c.key) === citationKeyComparisonValue(previousKey),
      )
    )
      throw new Error(
        "Check the multiple bibliographies used by " + path + " before renaming this citation key.",
      );
    selected.push(path);
  }
  return { paths: selected, skipped, scope, latexPaths };
}

async function renameInDocument(
  absolutePath: string,
  kind: "markdown" | "latex",
  from: string,
  to: string,
  owns: (text: string) => Promise<boolean>,
): Promise<"renamed" | "unchanged" | string> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const stats = await NodeFSP.lstat(absolutePath).catch(() => null);
    if (!stats?.isFile()) return "The file could not be read.";
    if (stats.size > MAX_RENAMED_DOCUMENT_BYTES) return "Larger than 16 MB.";
    const bytes = await NodeFSP.readFile(absolutePath).catch(() => null);
    if (bytes === null) return "The file could not be read.";
    if (!NodeBuffer.isUtf8(bytes))
      return "Not valid UTF-8; left unchanged to preserve the file's encoding.";
    const text = bytes.toString("utf8");
    if (!text.includes(from)) return "unchanged";
    const next = renameCitationKeyInDocument(kind, text, from, to);
    if (next === null) return "Used inside a LaTeX definition. Rename it in Source.";
    if (next === text) return "unchanged";
    if (!(await owns(text)))
      return "Check this document’s separate bibliography before renaming the citation.";
    const published = await publishScientProjectFile({
      filePath: absolutePath,
      expected: text,
      contents: next,
      mode: stats.mode & 0o777,
    });
    if (published.outcome === "written") return "renamed";
    if (published.keptPath !== null) {
      return `Changed while Scient renamed the key; that version is kept in ${NodePath.basename(published.keptPath)}.`;
    }
  }
  return "The file kept changing while Scient renamed the key.";
}

/**
 * Carries a deliberate key rename into the project's Markdown and LaTeX
 * documents found by `scanCitationKeyRenameDocuments`. Returns the changed
 * project-relative paths and every document the rename could not process.
 */
export async function renameCitationKeyInProject(
  root: string,
  from: string,
  to: string,
  scan?: CitationKeyRenameScan,
): Promise<{
  readonly renamedIn: ReadonlyArray<string>;
  readonly skipped: ReadonlyArray<CitationKeyRenameSkip>;
}> {
  if (from === to) return { renamedIn: [], skipped: [] };
  const storage = await canonicalizeScientSourceRoot(root);
  const loc = nestedLocation(storage);
  const base = loc?.owner ?? storage;
  const { paths, skipped, scope, latexPaths } =
    scan ?? (await scanCitationKeyRenameDocuments(storage, "rename", from));
  const context = scope
    ? createProjectCitationContext({
        root: base,
        latexPaths: latexPaths ?? [],
        works: [],
      })
    : null;
  const renamedIn: string[] = [];
  const notRenamed = [...skipped];
  for (const relativePath of paths) {
    const kind = documentKind(relativePath)!;
    const absolutePath = NodePath.join(base, ...relativePath.split("/"));
    const outcome = await renameInDocument(absolutePath, kind, from, to, async (text) => {
      if (!context || !scope) return true;
      const doc = await context.document(relativePath, kind, text);
      const id = loc?.id ?? ".";
      return (
        scope.owners(relativePath, doc.bibliographyPaths).has(id) &&
        doc.bibliographyPaths.every((path) => scope.managed(path) === id)
      );
    }).catch((error: unknown) =>
      isPublicationError(error)
        ? `The file could not be written; its previous text is kept in ${NodePath.basename(error.recoveryPath)}.`
        : "The file could not be written.",
    );
    if (outcome === "renamed") renamedIn.push(relativePath);
    else if (outcome !== "unchanged") notRenamed.push({ path: relativePath, reason: outcome });
  }
  return { renamedIn, skipped: notRenamed };
}

export interface LibraryCitationProblem {
  readonly kind: ScientReferenceFindingKind | "not-checked" | "no-identifier";
  readonly message: string;
}

export interface LibraryCitationResult {
  /** Ready to paste: `[@a; @b]` in Markdown, `\cite{a,b}` in LaTeX. */
  readonly citation: string;
  readonly sources: ReadonlyArray<{
    readonly sourceId: string;
    readonly citationKey: string;
    readonly title: string | null;
    readonly status: ScientReferenceStatus;
    readonly problems: ReadonlyArray<LibraryCitationProblem>;
  }>;
  readonly notFound: ReadonlyArray<string>;
  readonly bibliography: "current" | "edited" | "unmanaged" | "absent";
}

/**
 * Checks Library sources before they are cited (identifier resolves to the
 * same work, no retraction or notice) and returns their citation. Problems
 * are reported; they never stop the citation.
 */
export async function citeLibrarySources(
  input: {
    readonly root: string;
    readonly sources: ReadonlyArray<string>;
    readonly format: "markdown" | "latex";
  },
  options: { readonly resolveIdentifiers: ResolveIdentifierBatch },
): Promise<LibraryCitationResult> {
  // Writing the managed files first also gives keyless older sources their key.
  const bibliography = await syncManagedBibliography(input.root);
  const records = await listScientSourceRecords(input.root);
  const notFound: string[] = [];
  const picked = input.sources.flatMap((wanted) => {
    const lower = citationKeyComparisonValue(wanted);
    const record = records.find(
      (candidate) =>
        candidate.sourceId === wanted ||
        (candidate.citationKey !== undefined &&
          citationKeyComparisonValue(candidate.citationKey) === lower),
    );
    if (!record?.citationKey) {
      notFound.push(wanted);
      return [];
    }
    return [{ record, citationKey: record.citationKey }];
  });
  return citationOf(
    { root: input.root, format: input.format },
    picked,
    notFound,
    bibliography,
    options,
  );
}

async function citationOf(
  input: {
    readonly root: string;
    readonly format: "markdown" | "latex";
    readonly store?: ScientSourceStoreLocation;
  },
  picked: ReadonlyArray<{ readonly record: ScientSourceRecord; readonly citationKey: string }>,
  notFound: ReadonlyArray<string>,
  bibliography: ManagedBibliographyStatus,
  options: { readonly resolveIdentifiers: ResolveIdentifierBatch },
): Promise<LibraryCitationResult> {
  const unique = [...new Map(picked.map((entry) => [entry.record.sourceId, entry])).values()];
  const report =
    unique.length === 0
      ? null
      : await checkReferences(
          {
            root: input.root,
            target: { kind: "library", sourceIds: unique.map(({ record }) => record.sourceId) },
            ...(input.store ? { store: input.store } : {}),
          },
          options,
        );
  const keys = unique.map(({ citationKey }) => citationKey);
  return {
    citation:
      keys.length === 0
        ? ""
        : input.format === "latex"
          ? `\\cite{${keys.join(",")}}`
          : `[${keys.map((key) => `@${key}`).join("; ")}]`,
    sources: unique.map(({ record, citationKey }) => {
      const entry = report?.ledger.find((item) => item.sourceId === record.sourceId);
      const problems: LibraryCitationProblem[] = (report?.findings ?? [])
        .filter(
          (finding) =>
            finding.sourceId === record.sourceId &&
            !finding.ignored &&
            CITATION_FINDINGS.has(finding.kind),
        )
        .map((finding) => ({ kind: finding.kind, message: finding.message }));
      if (!entry || entry.status === "no-identifier") {
        problems.push({
          kind: "no-identifier",
          message: "This source has no DOI, PMID, arXiv ID or ISBN, so no registry could check it.",
        });
      } else if (entry.status === "unavailable") {
        problems.push({
          kind: "not-checked",
          message: "The registry did not answer, so this source could not be checked now.",
        });
      }
      return {
        sourceId: record.sourceId,
        citationKey,
        title: record.title,
        status: entry?.status ?? "no-identifier",
        problems,
      };
    }),
    notFound,
    bibliography:
      bibliography.files.find((file) => file.name === "references.bib")?.state ?? "absent",
  };
}

/**
 * Library backend: each source is pinned into the project first when it is not, then cited by
 * its project key, never the record's preferred key. Writing the managed files first hydrates
 * pins this library lacks, so the check reads library records.
 */
export async function citePinnedSources(
  input: {
    readonly root: string;
    readonly library: ScientLibraryLocation;
    readonly sources: ReadonlyArray<string>;
    readonly format: "markdown" | "latex";
    readonly actor: ScientSourceActor;
    readonly resolveLibraryId: (wanted: string) => Promise<string | null>;
  },
  options: { readonly resolveIdentifiers: ResolveIdentifierBatch },
): Promise<LibraryCitationResult> {
  const notFound: string[] = [];
  // The Library ID each request was pinned as: a merged ID names the record it was merged into.
  const pinnedAs = new Map<string, string>();
  for (const wanted of input.sources) {
    const lower = citationKeyComparisonValue(wanted);
    const pins = await readScientProjectPins(input.root);
    if (
      pins.some(
        (pin) => pin.sourceId === wanted || citationKeyComparisonValue(pin.citationKey) === lower,
      )
    ) {
      continue;
    }
    const records = await listScientSourceRecords(input.library);
    const byKey = records.find(
      (record) =>
        record.citationKey !== undefined &&
        citationKeyComparisonValue(record.citationKey) === lower,
    );
    const sourceId = byKey?.sourceId ?? (await input.resolveLibraryId(wanted));
    const pinned = sourceId
      ? await pinScientLibrarySource({
          projectRoot: input.root,
          library: input.library,
          sourceId,
          actor: input.actor,
        })
      : null;
    if (!pinned || pinned.outcome === "not-found") notFound.push(wanted);
    else if (sourceId) pinnedAs.set(wanted, sourceId);
  }
  const bibliography = await syncPinnedBibliography({
    root: input.root,
    library: input.library,
    access: "write",
    actor: input.actor,
  });
  const resolved = await resolveScientProjectPins({
    projectRoot: input.root,
    library: input.library,
    mode: "read",
    actor: input.actor,
  });
  const records = new Map(
    (await listScientSourceRecords(input.library)).map((record) => [record.sourceId, record]),
  );
  const works = await listScientProjectPinnedWorks({
    projectRoot: input.root,
    library: input.library,
  });
  const picked = input.sources.flatMap((wanted) => {
    if (notFound.includes(wanted)) return [];
    const lower = citationKeyComparisonValue(wanted);
    const match = resolved.find(
      ({ pin, resolution }) =>
        pin.sourceId === wanted ||
        citationKeyComparisonValue(pin.citationKey) === lower ||
        (resolution.kind === "resolved" &&
          (resolution.sourceId === wanted ||
            resolution.sourceId === pinnedAs.get(wanted) ||
            citationKeyComparisonValue(records.get(resolution.sourceId)?.citationKey ?? "") ===
              lower)),
    );
    if (!match) {
      notFound.push(wanted);
      return [];
    }
    const libraryId = match.resolution.kind === "resolved" ? match.resolution.sourceId : null;
    const record =
      (libraryId ? records.get(libraryId) : undefined) ??
      works.find((work) => work.projectSourceId === match.pin.sourceId)?.record;
    return record ? [{ record, citationKey: match.pin.citationKey }] : [];
  });
  return citationOf(
    { root: input.root, format: input.format, store: input.library },
    picked,
    notFound,
    bibliography,
    options,
  );
}
