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
import { type VisualProjectFile } from "./latexProjectVisual";
import { assembleLatexProject, latexProjectOwners } from "./latexProjectContext";
import { latexWithoutComments } from "./latexSourceSyntax";
import { latexDocumentInputs, type LatexDocumentInputs } from "./latexDocumentInputs";
import { ProjectReadFileError } from "@t3tools/contracts/project";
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
  // The revision each path was first sampled at, null when nothing was there, or the one this
  // session saved for the exact draft we sampled.
  const sampled = new Map<string, string | null>();
  // An absent path must still be absent. Read errors other than "not found" stop the build.
  const onDisk = async (
    paths: ReadonlySet<string>,
    absent: ReadonlySet<string>,
    acceptSave?: (path: string, revision: string) => boolean,
  ) => {
    const matches = await Promise.all(
      [...paths, ...absent].map(async (relativePath) => {
        const file = { ...target, relativePath };
        const expected = sampled.get(relativePath);
        try {
          const { revision } = await read(file);
          return revision === expected || acceptSave?.(relativePath, revision);
        } catch (error) {
          if (latexReadFoundNothing(error, file)) return expected === null;
          throw error;
        }
      }),
    );
    return matches.every(Boolean);
  };
  // A build prepares the files as sampled, or not at all: when one moves, it stops.
  const moved = () =>
    blocked(
      m(msg("The document changed while preparing it. Try again after finishing your edit.")),
    );
  const acquired = new Set<MarkdownPersistenceLease>();
  const release = () => {
    for (const lease of acquired) lease.release();
    acquired.clear();
  };
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      release();
      const files = new Map<string, VisualProjectFile>();
      const sessions = new Map<
        string,
        { lease: MarkdownPersistenceLease; version: number; dirty: boolean }
      >();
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
          // Pin the file identity until this attempt finishes, including across async reads.
          if (!selected) acquired.add(lease);
          if (clean(lease.getSnapshot()) && !(await lease.refresh()))
            throw new Error(`Resolve the unsaved changes in ${path} before continuing.`);
          const snapshot = lease.getSnapshot();
          sessions.set(path, { lease, version: snapshot.editVersion, dirty: !clean(snapshot) });
          files.set(path, {
            contents: snapshot.draftSource,
            revision: snapshot.baselineRevision,
            truncated: false,
          });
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
      let project = assembleLatexProject(target.relativePath, files, { absent });
      while (project.document.missing.length > 0 || project.context.missing.length > 0) {
        // Finish all acquisitions before releasing the leases, even if one read failed.
        const results = await Promise.allSettled(
          [...new Set([...project.document.missing, ...project.context.missing])].map(load),
        );
        for (const result of results) if (result.status === "rejected") throw result.reason;
        project = assembleLatexProject(target.relativePath, files, { absent });
      }
      const { document, context } = project;
      // Only the files the document proves it owns, and the open file, are saved here. Others
      // it reads, such as an include kept in place, are dependencies that must already be saved.
      const proved = new Set(latexProjectOwners(target.relativePath, project));
      if (options.selected) {
        if (!files.has(options.selected.target.relativePath))
          await load(options.selected.target.relativePath);
        proved.add(options.selected.target.relativePath);
      }
      for (const [path, revision] of [
        ...[...files].map(([path, file]) => [path, file.revision] as const),
        ...[...absent].map((path) => [path, null] as const),
      ]) {
        if (sampled.has(path) && sampled.get(path) !== revision) return moved();
        sampled.set(path, revision);
      }
      const paths = new Set([...document.paths, ...context.paths, ...proved]);
      // The Visual graph covers literal TeX includes. Ancillary file commands
      // require TeX/recorder evidence; they cannot establish complete ownership.
      const incomplete =
        document.errors.length > 0 ||
        document.incomplete ||
        // TeX reads a file Visual cannot know, such as one a macro names.
        context.uncertain ||
        [...files.values()].some((file) =>
          /\\(?:bibliography|addbibresource|includegraphics|lstinputlisting|verbatiminput|inputminted|openin)\b/u.test(
            latexWithoutComments(file.contents),
          ),
        );
      // Unknown dependencies must not silently skip independently pending work, nor may a file
      // the document reads but does not own, or one an include names that is not there yet.
      const outside = (path: string) =>
        proved.has(path) ? !sessions.has(path) : incomplete || paths.has(path) || absent.has(path);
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
      const writes = [...proved].flatMap((path) => {
        const session = sessions.get(path);
        return session?.dirty ? [session.lease] : [];
      });
      // A chapter's own timer can publish the sampled draft during a disk read
      // or another file's flush. Accept only that same edit, now fully saved.
      const acceptSave = (path: string, revision: string) => {
        const session = sessions.get(path);
        if (!session?.dirty) return false;
        const current = session.lease.getSnapshot();
        if (
          current.editVersion !== session.version ||
          current.baselineRevision !== revision ||
          !clean(current) ||
          current.draftSource !== files.get(path)?.contents
        )
          return false;
        sampled.set(path, revision);
        return true;
      };
      if (writes.length && !(await onDisk(paths, absent, acceptSave))) return moved();
      // Only the sessions sampled during discovery may write. Recheck before each
      // flush, since a previous save can outlive an edit to the root or a package.
      const stillOwned = () => {
        if (inputs.pending(target, paths) || unknownPending()) return false;
        for (const [path, { lease, version }] of sessions) {
          const current = lease.getSnapshot();
          if (
            lease.target.relativePath !== path ||
            current.editVersion !== version ||
            (current.baselineRevision !== sampled.get(path) &&
              !acceptSave(path, current.baselineRevision)) ||
            lease.getPendingInput() !== null
          )
            return false;
        }
        return true;
      };
      for (const lease of writes) {
        if (!stillOwned()) return moved();
        if (clean(lease.getSnapshot())) continue;
        if (!(await lease.flushNow({ stopOnConflict: true })))
          return blocked(m(msg("Resolve the unsaved changes in this document before continuing.")));
        sampled.set(lease.target.relativePath, lease.getSnapshot().baselineRevision);
      }
      // Typing in the last file may have been saved by its own coordinator. Rediscover
      // that text before returning, without granting any more writes to the old graph.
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
      const revisions = new Map([...paths].map((path) => [path, sampled.get(path)!]));
      const isCurrent = () =>
        !unknownPending() &&
        !inputs.pending(target, paths) &&
        [...paths].every((path) => fileMatches(path, revisions.get(path)!));
      // Disk is read again after the saves: nothing moved while they ran.
      if (!(await onDisk(paths, absent)) || !isCurrent()) return moved();
      return { ok: true, revisions, isCurrent };
    }
    return moved();
  } catch (error) {
    return blocked(
      error instanceof Error ? error.message : m(msg("Could not save the document's files.")),
    );
  } finally {
    release();
  }
}
