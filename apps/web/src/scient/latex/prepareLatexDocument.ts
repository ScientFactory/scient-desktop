import {
  getOptimisticProjectFileQueryData,
  getPendingOptimisticProjectFilePaths,
} from "~/components/files/projectFilesQueryState";
import {
  markdownPersistenceRegistry,
  type MarkdownPersistenceRegistry,
  type MarkdownPersistenceLease,
  type MarkdownPersistenceTarget,
} from "../markdownEditor/persistence/markdownPersistenceRegistry";
import { createMarkdownPersistenceTransport } from "../markdownEditor/persistence/markdownPersistenceTransport";
import { assembleVisualProject, type VisualProjectFile } from "./latexProjectVisual";
import { visualProjectContext } from "./latexProjectContext";
import { latexWithoutComments } from "./latexSourceSyntax";
import { latexDocumentInputs, type LatexDocumentInputs } from "./latexDocumentInputs";
import { ProjectReadFileError } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";
import { m } from "~/scient/bidi/englishInterfaceMessages";

const isReadFailure = Schema.is(ProjectReadFileError);
// Files that can declare for a document: packages, classes and a subfile's main document.
const DECLARATION_FILE = /\.(?:sty|cls|tex)$/iu;

/**
 * Whether a failed read says nothing exists at this path. TeX finds no such file either, so its
 * include stays in place; a refused or failed read of a file that is there is another error.
 */
export function latexReadFoundNothing(
  error: unknown,
  target: { readonly cwd: string; readonly relativePath: string },
): boolean {
  const failures = Cause.isCause(error)
    ? error.reasons.map((reason) => (reason._tag === "Fail" ? reason.error : null))
    : [error];
  return (
    failures.length > 0 &&
    failures.every(
      (failure) =>
        isReadFailure(failure) &&
        failure.failure === "operation_failed" &&
        failure.reason === "not_found" &&
        failure.operation !== "realpath-workspace-root" &&
        failure.cwd === target.cwd &&
        failure.relativePath === target.relativePath,
    )
  );
}

interface PreparationOptions {
  readonly selected?: MarkdownPersistenceLease;
  readonly registry?: MarkdownPersistenceRegistry;
  readonly inputs?: LatexDocumentInputs;
  readonly read?: (target: MarkdownPersistenceTarget) => Promise<{
    source: string;
    revision: string;
    truncated?: boolean;
  }>;
  readonly pendingPaths?: (target: MarkdownPersistenceTarget) => readonly string[];
  readonly optimistic?: (target: MarkdownPersistenceTarget) => string | null;
}

export type LatexDocumentPreparation =
  | { readonly ok: false; readonly message: string }
  | {
      readonly ok: true;
      readonly revisions: ReadonlyMap<string, string>;
      readonly isCurrent: () => boolean;
    };

/**
 * Settle the physical files of this document, whether or not Visual was mounted.
 * Unopened dependencies are read, not given another saver. Recheck actual session
 * state after awaits so a React reporting delay cannot admit an unfinished edit.
 */
export async function prepareLatexDocument(
  target: MarkdownPersistenceTarget,
  options: PreparationOptions = {},
): Promise<LatexDocumentPreparation> {
  const registry = options.registry ?? markdownPersistenceRegistry;
  const inputs = options.inputs ?? latexDocumentInputs;
  const pendingPaths =
    options.pendingPaths ??
    ((file) => getPendingOptimisticProjectFilePaths(file.environmentId, file.cwd));
  const read = options.read ?? ((file) => createMarkdownPersistenceTransport(file).read());
  const optimistic =
    options.optimistic ??
    ((file) =>
      getOptimisticProjectFileQueryData(file.environmentId, file.cwd, file.relativePath)
        ?.contents ?? null);
  if (
    options.selected &&
    (options.selected.target.environmentId !== target.environmentId ||
      options.selected.target.cwd !== target.cwd)
  )
    return { ok: false, message: m(msg("The selected file belongs to another workspace.")) };
  const snapshotOf = (file: MarkdownPersistenceTarget) =>
    options.selected?.target.relativePath === file.relativePath
      ? options.selected.getSnapshot()
      : registry.getTargetSnapshot(file);
  const blocked = (message: string): LatexDocumentPreparation => ({ ok: false, message });
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const files = new Map<string, VisualProjectFile>();
      // Included paths with no file: TeX reports them, the document keeps their commands.
      const absent = new Set<string>();
      const load = async (path: string, declarations = false) => {
        const file = { ...target, relativePath: path };
        // A watcher hint may still be in flight when an outside edit introduces
        // another chapter. Verify owned source before discovering its includes.
        const selected = options.selected?.target.relativePath === path ? options.selected : null;
        if (selected) {
          if (!(await selected.refresh()))
            throw new Error(`Resolve the unsaved changes in ${path} before continuing.`);
        } else if (registry.has(file) || registry.isOpening(file)) {
          const lease = await registry.open(file);
          try {
            if (!(await lease.refresh()))
              throw new Error(`Resolve the unsaved changes in ${path} before continuing.`);
          } finally {
            lease.release();
          }
        }
        const snapshot = snapshotOf(file);
        if (snapshot) {
          files.set(path, {
            contents: snapshot.draftSource,
            revision: snapshot.baselineRevision,
            truncated: false,
          });
        } else {
          let disk: Awaited<ReturnType<typeof read>>;
          try {
            disk = await read(file);
          } catch (error) {
            // A declarations file that cannot be read only leaves its declarations unknown.
            if (
              path === target.relativePath ||
              (!declarations && !latexReadFoundNothing(error, file))
            )
              throw error;
            absent.add(path);
            return;
          }
          const pending = optimistic(file);
          if (pending !== null && pending !== disk.source)
            throw new Error(`Save ${path} in its editor before continuing.`);
          if (disk.truncated)
            throw new Error(`Cannot check all of ${path} before saving this document.`);
          files.set(path, { contents: disk.source, revision: disk.revision, truncated: false });
        }
      };
      await load(target.relativePath);
      let document = assembleVisualProject(target.relativePath, files, { absent });
      while (document.missing.length > 0 || document.pendingPackages.length > 0) {
        await Promise.all([
          ...document.missing.map((path) => load(path)),
          ...document.pendingPackages.map((path) => load(path, true)),
        ]);
        document = assembleVisualProject(target.relativePath, files, { absent });
      }
      // Project packages and classes, and a subfile's main document, are inputs too, never
      // written here. TeX reads them from disk, so they are read only while a file of that kind
      // outside the document has unsaved work.
      const own = new Set(document.paths);
      const declarationsPending = () =>
        pendingPaths(target).some((path) => !own.has(path) && DECLARATION_FILE.test(path)) ||
        registry
          .getSnapshot()
          .some(
            (file) =>
              file.environmentId === target.environmentId &&
              file.cwd === target.cwd &&
              !own.has(file.relativePath) &&
              DECLARATION_FILE.test(file.relativePath) &&
              (file.pending || file.attention),
          );
      const readsDeclarations = declarationsPending();
      let context = readsDeclarations
        ? visualProjectContext(target.relativePath, document, files, { absent })
        : null;
      while (document.missing.length > 0 || (context?.missing.length ?? 0) > 0) {
        await Promise.all([
          ...document.missing.map((path) => load(path)),
          ...(context?.missing ?? []).map((path) => load(path, true)),
        ]);
        // A package read now can change what a path macro means.
        document = assembleVisualProject(target.relativePath, files, { absent });
        context = visualProjectContext(target.relativePath, document, files, { absent });
      }
      const paths = new Set([...document.paths, ...document.packages, ...(context?.paths ?? [])]);
      if (options.selected && !paths.has(options.selected.target.relativePath)) {
        await load(options.selected.target.relativePath);
        paths.add(options.selected.target.relativePath);
      }
      // The Visual graph covers literal TeX includes. Ancillary file commands
      // require TeX/recorder evidence; they cannot establish complete ownership.
      const incomplete =
        document.errors.length > 0 ||
        document.incomplete ||
        [...files.values()].some((file) =>
          /\\(?:bibliography|addbibresource|includegraphics|lstinputlisting|verbatiminput|inputminted|openin)\b/u.test(
            latexWithoutComments(file.contents),
          ),
        );
      // Unknown dependencies must not silently skip independently pending work, nor may a file
      // an include names that is not there yet.
      const outside = (path: string) => (incomplete ? !paths.has(path) : absent.has(path));
      const unknownPending = () =>
        pendingPaths(target).some(outside) ||
        (incomplete && inputs.unknownPending(target, paths)) ||
        registry
          .getSnapshot()
          .some(
            (file) =>
              file.environmentId === target.environmentId &&
              file.cwd === target.cwd &&
              outside(file.relativePath) &&
              (file.pending || file.attention),
          );
      if (unknownPending())
        return blocked(
          m(
            msg(
              "This document has unresolved includes and unsaved files. Save those files before continuing.",
            ),
          ),
        );
      if (!inputs.finish(target, paths) || inputs.pending(target, paths))
        return blocked(
          m(msg("Finish or resolve the pending text in this document before continuing.")),
        );
      let saved = true;
      for (const path of paths) {
        const file = { ...target, relativePath: path };
        if (options.selected?.target.relativePath === path) {
          if (!(await options.selected.flushNow())) saved = false;
          continue;
        }
        if (!registry.has(file) && !registry.isOpening(file)) continue;
        const lease = await registry.open(file);
        try {
          if (!(await lease.flushNow())) saved = false;
        } finally {
          lease.release();
        }
      }
      if (!saved)
        return blocked(m(msg("Resolve the unsaved changes in this document before continuing.")));
      if (inputs.pending(target, paths))
        return blocked(
          m(msg("Finish or resolve the pending text in this document before continuing.")),
        );
      // Whether a file still holds what this attempt read, and once revisions
      // are recorded, at the same baseline.
      const fileMatches = (path: string, revision?: string) => {
        const file = { ...target, relativePath: path };
        if (registry.isOpening(file)) return false;
        const current = snapshotOf(file);
        if (current)
          return (
            !current.pending &&
            !current.reading &&
            !current.conflict &&
            !current.error &&
            current.draftSource === files.get(path)!.contents &&
            (revision === undefined || current.baselineRevision === revision)
          );
        const pending = optimistic(file);
        return pending === null || pending === files.get(path)!.contents;
      };
      if ([...paths].every((path) => fileMatches(path))) {
        const revisions = new Map<string, string>();
        for (const path of paths) {
          const current = snapshotOf({ ...target, relativePath: path });
          revisions.set(path, current?.baselineRevision ?? files.get(path)!.revision);
        }
        const isCurrent = () =>
          !unknownPending() &&
          (readsDeclarations || !declarationsPending()) &&
          !inputs.pending(target, paths) &&
          [...paths].every((path) => fileMatches(path, revisions.get(path)!));
        if (isCurrent()) return { ok: true, revisions, isCurrent };
      }
    }
    return blocked(
      m(msg("The document changed while preparing it. Try again after finishing your edit.")),
    );
  } catch (error) {
    return blocked(
      error instanceof Error ? error.message : m(msg("Could not save the document's files.")),
    );
  }
}
