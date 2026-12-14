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
import type { ScientLatexIncludeCommands } from "@t3tools/contracts";
import { type VisualProjectFile } from "./latexProjectVisual";
import { assembleLatexProject, latexProjectOwners } from "./latexProjectContext";
import { latexWithoutComments } from "./latexSourceSyntax";
import { latexDocumentInputs, type LatexDocumentInputs } from "./latexDocumentInputs";
import { ProjectReadFileError } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";
import { m } from "~/scient/bidi/englishInterfaceMessages";

const isReadFailure = Schema.is(ProjectReadFileError);
/** A session with nothing of its own to save or resolve. */
const clean = (snapshot: ReturnType<MarkdownPersistenceLease["getSnapshot"]>) =>
  !snapshot.pending &&
  !snapshot.currentMissing &&
  snapshot.conflict === null &&
  snapshot.error === null &&
  snapshot.attention === null &&
  snapshot.draftSource === snapshot.baselineSource;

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
  /** Whether a TeX file of the workspace changes an include command; see `assembleLatexProject`. */
  readonly includeCommands?: ScientLatexIncludeCommands;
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
  /**
   * Whether disk still holds each file at the revision recorded, by default the one sampled for
   * the proof, and nothing at each path looked for and not found. A failed read is an error.
   */
  const onDisk = async (
    paths: ReadonlySet<string>,
    absent: ReadonlySet<string>,
    files: ReadonlyMap<string, VisualProjectFile>,
    revisions?: ReadonlyMap<string, string>,
  ): Promise<boolean> => {
    const checks = await Promise.all([
      ...[...paths].map(async (path) => {
        const file = { ...target, relativePath: path };
        let disk: Awaited<ReturnType<typeof read>>;
        try {
          disk = await read(file);
        } catch (error) {
          if (latexReadFoundNothing(error, file)) return false;
          throw error;
        }
        return disk.revision === (revisions?.get(path) ?? files.get(path)!.revision);
      }),
      ...[...absent].map(async (path) => {
        const file = { ...target, relativePath: path };
        try {
          await read(file);
          return false;
        } catch (error) {
          if (latexReadFoundNothing(error, file)) return true;
          throw error;
        }
      }),
    ]);
    return checks.every(Boolean);
  };
  // A build prepares the files as sampled, or not at all: when one moves, it stops.
  const moved = () =>
    blocked(
      m(msg("The document changed while preparing it. Try again after finishing your edit.")),
    );
  // The revision each path was first sampled at, null when nothing was there, or the one this
  // preparation's own save made. A later attempt that finds another stops.
  const sampled = new Map<string, string | null>();
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const files = new Map<string, VisualProjectFile>();
      // Paths TeX looks for that are not there: the document keeps their commands.
      const absent = new Set<string>();
      /**
       * Read a file for discovery, never writing it. A session's text is read as it stands: a
       * clean one is first brought up to date, so an outside change before its watch hint is
       * seen; a draft is never saved here. A file that is there but cannot be read stops this.
       */
      const load = async (path: string) => {
        const file = { ...target, relativePath: path };
        const selected = options.selected?.target.relativePath === path ? options.selected : null;
        const lease =
          selected ??
          (registry.has(file) || registry.isOpening(file) ? await registry.open(file) : null);
        if (lease) {
          try {
            if (clean(lease.getSnapshot()) && !(await lease.refresh()))
              throw new Error(`Resolve the unsaved changes in ${path} before continuing.`);
            const snapshot = lease.getSnapshot();
            files.set(path, {
              contents: snapshot.draftSource,
              revision: snapshot.baselineRevision,
              truncated: false,
            });
          } finally {
            if (!selected) lease.release();
          }
          return;
        }
        let disk: Awaited<ReturnType<typeof read>>;
        try {
          disk = await read(file);
        } catch (error) {
          if (path === target.relativePath || !latexReadFoundNothing(error, file)) throw error;
          absent.add(path);
          return;
        }
        const pending = optimistic(file);
        if (pending !== null && pending !== disk.source)
          throw new Error(`Save ${path} in its editor before continuing.`);
        if (disk.truncated)
          throw new Error(`Cannot check all of ${path} before saving this document.`);
        files.set(path, { contents: disk.source, revision: disk.revision, truncated: false });
      };
      // One discovery, as Visual makes it: the document, its packages and its main document.
      await load(target.relativePath);
      const assemble = () =>
        assembleLatexProject(target.relativePath, files, {
          absent,
          includeCommands: options.includeCommands,
        });
      let project = assemble();
      while (project.document.missing.length > 0 || project.context.missing.length > 0) {
        await Promise.all(
          [...new Set([...project.document.missing, ...project.context.missing])].map(load),
        );
        project = assemble();
      }
      const { document, context } = project;
      for (const [path, revision] of [
        ...[...files].map(([path, file]) => [path, file.revision] as const),
        ...[...absent].map((path) => [path, null] as const),
      ]) {
        if (sampled.has(path) && sampled.get(path) !== revision) return moved();
        sampled.set(path, revision);
      }
      // Only the files the document proves it owns, and the open file, are saved here. Others
      // it reads, such as an include kept in place, are dependencies that must already be saved.
      const proved = new Set(latexProjectOwners(target.relativePath, project));
      if (options.selected) {
        if (!files.has(options.selected.target.relativePath))
          await load(options.selected.target.relativePath);
        proved.add(options.selected.target.relativePath);
      }
      const paths = new Set([...document.paths, ...context.paths, ...proved]);
      // The Visual graph covers literal TeX includes. Ancillary file commands
      // require TeX/recorder evidence; they cannot establish complete ownership.
      const incomplete =
        document.errors.length > 0 ||
        document.incomplete ||
        // A package's own inputs are TeX's to read; Visual does not follow them.
        context.paths.some((path) =>
          /\\(?:@{0,2}i?input|include|subfile|(?:sub)?import|InputIfFileExists)(?![A-Za-z@])/u.test(
            latexWithoutComments(files.get(path)?.contents ?? ""),
          ),
        ) ||
        [...files.values()].some((file) =>
          /\\(?:bibliography|addbibresource|includegraphics|lstinputlisting|verbatiminput|inputminted|openin)\b/u.test(
            latexWithoutComments(file.contents),
          ),
        );
      // Unknown dependencies must not silently skip independently pending work, nor may a file
      // the document reads but does not own, or one an include names that is not there yet.
      const outside = (path: string) =>
        !proved.has(path) && (incomplete || paths.has(path) || absent.has(path));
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
          ) ||
        [...paths].some((path) => {
          if (proved.has(path)) return false;
          const current = snapshotOf({ ...target, relativePath: path });
          return current !== null && !clean(current);
        });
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
      // Finished input may change what the document reads: read it again before any save.
      const finished = [...files].some(([path, file]) => {
        const current = snapshotOf({ ...target, relativePath: path });
        return current !== null && current.draftSource !== file.contents;
      });
      if (finished) continue;
      // Before anything is written: every file sampled is still what disk holds, and every path
      // looked for is still not there. A read refused now stops here, not after a save.
      if (!(await onDisk(paths, absent, files))) return moved();
      let saved = true;
      // One file at a time; a conflict or a failed write stops the rest unwritten.
      for (const path of proved) {
        const file = { ...target, relativePath: path };
        // A conflict stops the save: the draft was made against what was sampled.
        if (options.selected?.target.relativePath === path) {
          saved = await options.selected.flushNow({ stopOnConflict: true });
        } else if (registry.has(file) || registry.isOpening(file)) {
          const lease = await registry.open(file);
          try {
            saved = await lease.flushNow({ stopOnConflict: true });
          } finally {
            lease.release();
          }
        }
        if (!saved) break;
      }
      if (!saved)
        return blocked(m(msg("Resolve the unsaved changes in this document before continuing.")));
      for (const path of proved) {
        const current = snapshotOf({ ...target, relativePath: path });
        if (current) sampled.set(path, current.baselineRevision);
      }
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
      if (![...paths].every((path) => fileMatches(path))) continue;
      // Only a file this preparation saved moves from the revision sampled.
      const revisions = new Map<string, string>();
      for (const path of paths) {
        const current = proved.has(path) ? snapshotOf({ ...target, relativePath: path }) : null;
        revisions.set(path, current?.baselineRevision ?? files.get(path)!.revision);
      }
      const isCurrent = () =>
        !unknownPending() &&
        !inputs.pending(target, paths) &&
        [...paths].every((path) => fileMatches(path, revisions.get(path)!));
      // Disk is read again after the saves: nothing moved while they ran.
      if (isCurrent() && (await onDisk(paths, absent, files, revisions)) && isCurrent())
        return { ok: true, revisions, isCurrent };
    }
    return moved();
  } catch (error) {
    return blocked(
      error instanceof Error ? error.message : m(msg("Could not save the document's files.")),
    );
  }
}
