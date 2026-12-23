import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { useMessages, msg } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type ProjectFileErrorReason,
  type ProjectFileFailure,
  type ProjectListEntriesResult,
  ProjectReadFileError,
  type ProjectReadFileResult,
} from "@t3tools/contracts/project";
import { T3_PROJECT_FILE_NAME } from "@t3tools/contracts/t3ProjectFile";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { MessageResolver } from "~/i18n/messages";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { projectEnvironment } from "~/state/projects";
import type { OptimisticProjectFile } from "@t3tools/client-runtime/state/projects";
import { useProjectPathSearch } from "~/state/queries";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";

const EMPTY_PROJECT_FILE_PATH = "";
const EMPTY_PROJECT_ENTRIES_QUERY_ATOM = Atom.make(
  AsyncResult.initial<ProjectListEntriesResult, never>(false),
);
const EMPTY_PROJECT_FILE_QUERY_ATOM = Atom.make(
  AsyncResult.initial<ProjectReadFileResult, never>(false),
).pipe(Atom.withLabel("project-file-query:empty"));
const projectFilesRefreshSignal = Atom.family((key: string) =>
  Atom.make(0).pipe(Atom.withLabel(`project-files-refresh:${key}`)),
);
// Only identities are indexed; the atoms remain authoritative for pending state and contents.
const optimisticFileTargets: Map<
  string,
  { readonly environmentId: EnvironmentId; readonly cwd: string; readonly relativePath: string }
> = import.meta.hot?.data?.optimisticFileTargets ?? new Map();
if (import.meta.hot?.data) import.meta.hot.data.optimisticFileTargets = optimisticFileTargets;

/** Refresh both query-backed pickers and mounted lazy trees after known workspace writes. */
export function refreshProjectFiles(environmentId: EnvironmentId, cwd: string): void {
  appAtomRegistry.refresh(getProjectEntriesQueryAtom(environmentId, cwd));
  appAtomRegistry.update(
    projectFilesRefreshSignal(JSON.stringify([environmentId, cwd])),
    (n) => n + 1,
  );
}

/** A tree loads on mount; this signal only requests subsequent, workspace-scoped refreshes. */
export function subscribeProjectFilesRefresh(
  environmentId: EnvironmentId,
  cwd: string,
  refresh: () => void,
): () => void {
  const signal = projectFilesRefreshSignal(JSON.stringify([environmentId, cwd]));
  // Initialize before subscribing so the first write is not also an initial-value notification.
  appAtomRegistry.get(signal);
  return appAtomRegistry.subscribe(signal, refresh);
}

export function optimisticFileAtom(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
) {
  return projectEnvironment.optimisticFile({ environmentId, cwd, relativePath });
}

// Dirty contents must survive a closed preview, including failed or unauthorized saves.
const unsavedFileMounts = new Map<ReturnType<typeof optimisticFileAtom>, () => void>();

function releaseUnsavedFile(atom: ReturnType<typeof optimisticFileAtom>): void {
  const unmount = unsavedFileMounts.get(atom);
  unsavedFileMounts.delete(atom);
  unmount?.();
}

export interface ProjectQueryState<A> {
  readonly data: A | null;
  readonly error: string | null;
  readonly isPending: boolean;
  readonly refresh: () => void;
}

export interface ProjectFileQueryState extends ProjectQueryState<ProjectReadFileResult> {
  readonly authoritativeData: ProjectReadFileResult | null;
  readonly readError: ProjectReadFileError | null;
  readonly isNotFile: boolean;
  /** The server's classification of a failed read, when it gave one. */
  readonly failure: ProjectFileFailure | null;
  /** The operating system's reason for a failed read, when the server gave one. */
  readonly failureReason: ProjectFileErrorReason | null;
  /** The operating system's own error code for a failed read, when the server gave one. */
  readonly failureOsErrorCode: string | null;
  readonly isFile: boolean;
  /** The server reported that nothing exists at this path. */
  readonly isMissing?: boolean;
  /** A save was refused, because the file has another text on disk. */
  readonly changedOnDisk: boolean;
  /** The person decided to save over that text, and the save has no answer yet. */
  readonly isOverwriting: boolean;
}

function getProjectEntriesQueryAtom(
  environmentId: EnvironmentId,
  cwd: string,
  directoryPath?: string,
) {
  return projectEnvironment.listEntries({
    environmentId,
    input: { cwd, ...(directoryPath !== undefined ? { directoryPath } : {}) },
  });
}

export function refreshProjectEntriesQuery(environmentId: EnvironmentId, cwd: string): void {
  appAtomRegistry.refresh(getProjectEntriesQueryAtom(environmentId, cwd));
}

export function getProjectFileQueryAtom(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string | null,
) {
  return projectEnvironment.readFile({
    environmentId,
    input: {
      cwd,
      relativePath: relativePath ?? EMPTY_PROJECT_FILE_PATH,
      ...(relativePath === T3_PROJECT_FILE_NAME ? { allowMissing: true } : {}),
    },
  });
}

/** `shown` is the text that the edit was made in, which is what its save may replace on disk. */
export function setProjectFileQueryData(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
  contents: string,
  // SCIENT-FORK:START — `shown` defaults to the text the editor showed: the draft, else the read.
  // Scient's saves also need the revision the draft was edited from.
  shown?: string,
  revision?: string,
): void {
  const optimisticAtom = optimisticFileAtom(environmentId, cwd, relativePath);
  const previous = appAtomRegistry.get(optimisticAtom);
  const read = Option.getOrUndefined(
    AsyncResult.value(
      appAtomRegistry.get(getProjectFileQueryAtom(environmentId, cwd, relativePath)),
    ),
  );
  const currentRevision = revision ?? previous?.data.revision ?? read?.revision;
  if (!currentRevision) return;
  const shownContents = shown ?? previous?.data.contents ?? read?.contents;
  optimisticFileTargets.set(JSON.stringify([environmentId, cwd, relativePath]), {
    environmentId,
    cwd,
    relativePath,
  });
  // SCIENT-FORK:END
  if (!unsavedFileMounts.has(optimisticAtom))
    unsavedFileMounts.set(optimisticAtom, appAtomRegistry.mount(optimisticAtom));
  appAtomRegistry.set(optimisticAtom, {
    ...(previous?.saved === false
      ? previous
      : {
          saved: false,
          // SCIENT-FORK: no text is known for a draft of a file that was never read.
          replaces: shownContents === undefined ? [] : [fileContentRevision(shownContents)],
          changedOnDisk: false,
        }),
    data: {
      relativePath,
      contents,
      byteLength: new TextEncoder().encode(contents).byteLength,
      truncated: false,
      revision: currentRevision,
    },
  });
}

export function getOptimisticProjectFileQueryData(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
): ProjectReadFileResult | null {
  return appAtomRegistry.get(optimisticFileAtom(environmentId, cwd, relativePath))?.data ?? null;
}

/** Unconfirmed writes in this exact workspace, including files without a document session. */
export function getPendingOptimisticProjectFilePaths(
  environmentId: EnvironmentId,
  cwd: string,
): readonly string[] {
  const paths: string[] = [];
  for (const [key, target] of optimisticFileTargets) {
    if (target.environmentId !== environmentId || target.cwd !== cwd) continue;
    const optimistic = appAtomRegistry.get(
      optimisticFileAtom(target.environmentId, target.cwd, target.relativePath),
    );
    if (optimistic === null || optimistic.saved) {
      optimisticFileTargets.delete(key);
    } else {
      paths.push(target.relativePath);
    }
  }
  return paths;
}

type UnsavedProjectFile = OptimisticProjectFile & { readonly saved: false };

export function getUnsavedProjectFile(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
): UnsavedProjectFile | null {
  const optimistic = appAtomRegistry.get(optimisticFileAtom(environmentId, cwd, relativePath));
  return optimistic?.saved === false ? optimistic : null;
}

export function updateUnsavedProjectFile(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
  update: Partial<Pick<UnsavedProjectFile, "replaces" | "changedOnDisk">>,
): void {
  const unsaved = getUnsavedProjectFile(environmentId, cwd, relativePath);
  if (unsaved === null) return;
  appAtomRegistry.set(optimisticFileAtom(environmentId, cwd, relativePath), {
    ...unsaved,
    ...update,
  });
}

/** Whether a file has typed text that is not on disk, going by the finished saves. */
export const hasUnsavedProjectFile = (): boolean =>
  [...unsavedFileMounts.keys()].some((atom) => {
    const file = appAtomRegistry.get(atom);
    if (file?.saved !== false) return false;
    // An edit taken back leaves the text the file already holds.
    const revision = fileContentRevision(file.data.contents);
    const isFileText =
      !file.changedOnDisk &&
      !!file.replaces?.length &&
      file.replaces.every((replaced) => replaced === revision);
    return !isFileText;
  });

export function confirmProjectFileQueryData(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
  contents: string,
  // SCIENT-FORK: optional so T3's retained fileSaveSessions.ts still compiles. Scient's saves
  // call confirmSavedProjectFile, which requires it.
  revision?: string,
): boolean {
  const atom = optimisticFileAtom(environmentId, cwd, relativePath);
  const optimisticFile = appAtomRegistry.get(atom);
  if (optimisticFile?.data.contents !== contents) {
    // A newer draft now replaces what this save left on disk.
    if (optimisticFile?.saved === false) {
      appAtomRegistry.set(atom, {
        ...optimisticFile,
        replaces: [fileContentRevision(contents)],
        changedOnDisk: false,
      });
    }
    return false;
  }

  const queryAtom = getProjectFileQueryAtom(environmentId, cwd, relativePath);
  appAtomRegistry.set(atom, {
    // SCIENT-FORK:START — record the revision the save confirmed.
    data: { ...optimisticFile.data, revision: revision ?? optimisticFile.data.revision },
    // SCIENT-FORK:END
    saved: true,
    confirmingQuery: queryAtom,
  });
  // Refresh first: it restarts the idle read's TTL, so the read never outlives this overlay.
  appAtomRegistry.refresh(queryAtom);
  releaseUnsavedFile(atom);
  return true;
}

export function resolveProjectFileQueryData(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string | null,
  data: ProjectReadFileResult | null,
): ProjectReadFileResult | null {
  if (relativePath === null) return data;
  return appAtomRegistry.get(optimisticFileAtom(environmentId, cwd, relativePath))?.data ?? data;
}

export function clearProjectFileQueryData(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
): void {
  optimisticFileTargets.delete(JSON.stringify([environmentId, cwd, relativePath]));
  const atom = optimisticFileAtom(environmentId, cwd, relativePath);
  appAtomRegistry.set(atom, null);
  releaseUnsavedFile(atom);
}

function failureCause<A>(result: AsyncResult.AsyncResult<A, unknown>): unknown {
  return result._tag === "Failure" ? Cause.squash(result.cause) : null;
}

function errorMessage(cause: unknown, resolve: MessageResolver): string | null {
  if (cause === null) return null;
  return thrownErrorMessage(cause, resolve) ?? resolve(msg("Workspace query failed."));
}

const isProjectReadFileError = Schema.is(ProjectReadFileError);

/** Why the operating system refused or could not find a file that was read. */
export interface ProjectReadFailure {
  readonly reason: ProjectFileErrorReason;
  readonly osErrorCode: string | null;
}

/**
 * The operating system's reason inside an error kept from a failed read,
 * whether it is the read error itself or the Effect cause that carried it.
 * Anything else, including a cause with several failures, has no single
 * reason to report.
 */
export function projectReadFailure(error: unknown): ProjectReadFailure | null {
  const failure = Cause.isCause(error) ? Cause.squash(error) : error;
  if (!isProjectReadFileError(failure) || failure.reason === undefined) return null;
  return { reason: failure.reason, osErrorCode: failure.osErrorCode ?? null };
}

/** `revision` is the workspace mutation id; a new one refetches the listing. */
export function useProjectEntriesQuery(
  environmentId: EnvironmentId,
  cwd: string,
  directoryPath?: string,
  revision?: string | null,
  providedResolve?: MessageResolver,
): ProjectQueryState<ProjectListEntriesResult> {
  const currentMessages = useMessages();
  const resolve = providedResolve ?? currentMessages;
  const fileAccess = useFilesystemReadAccess(environmentId, resolve);
  const { canReadFiles } = fileAccess;
  const atom = canReadFiles
    ? getProjectEntriesQueryAtom(environmentId, cwd, directoryPath)
    : EMPTY_PROJECT_ENTRIES_QUERY_ATOM;
  const result = useAtomValue(revisionedQuery(atom, canReadFiles ? revision : undefined));
  const refreshAtom = useAtomRefresh(atom);
  const refresh = () => refreshAtom();
  return {
    data: AsyncResult.getOrElse(result, () => null),
    error: fileAccess.isPending
      ? null
      : canReadFiles
        ? errorMessage(failureCause(result), resolve)
        : (fileAccess.error ?? resolve(msg("This connection cannot read host files."))),
    isPending: fileAccess.isPending || result.waiting,
    refresh,
  };
}

/** Empty queries return frecency-ranked files without transferring the full workspace listing. */
export function useProjectFilePickerQuery(
  environmentId: EnvironmentId,
  cwd: string,
  query: string,
  limit: number,
  options?: { readonly imageOnly?: boolean },
  providedResolve?: MessageResolver,
) {
  const currentMessages = useMessages();
  const resolve = providedResolve ?? currentMessages;
  const search = useProjectPathSearch(
    {
      environmentId,
      cwd,
      query,
      kind: "file",
      ...(options?.imageOnly ? { imageOnly: true } : {}),
    },
    limit,
    { allowEmptyQuery: true },
    resolve,
  );

  return {
    // Kept entries answer the earlier query, so pickers must not open one while this is pending.
    entries: search.entries,
    error: search.error,
    isPending: search.isPending,
    matchedQuery: search.searchedQuery,
  };
}

export function useProjectFileQuery(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string | null,
  enabled = true,
  providedResolve?: MessageResolver,
  // SCIENT-FORK:START — an optional presentation subscription for the file panel.
  draftView?: (
    draft: ReturnType<typeof optimisticFileAtom>,
  ) => Atom.Atom<Atom.Type<ReturnType<typeof optimisticFileAtom>>>,
  // SCIENT-FORK:END
): ProjectFileQueryState {
  const currentMessages = useMessages();
  const resolve = providedResolve ?? currentMessages;
  // Read media-like paths too; a failed read is how folders with those names are detected.
  const fileAccess = useFilesystemReadAccess(environmentId, resolve);
  const { canReadFiles } = fileAccess;
  const isQueryEnabled = enabled;
  const atom =
    enabled && canReadFiles
      ? getProjectFileQueryAtom(environmentId, cwd, relativePath)
      : EMPTY_PROJECT_FILE_QUERY_ATOM;
  const result = useAtomValue(atom);
  const refreshAtom = useAtomRefresh(atom);
  const refresh = () => refreshAtom();
  const cause = failureCause(result);
  const readError = isProjectReadFileError(cause) ? cause : null;
  // The host rejected this path (gone, renamed, now a folder); kept contents would autosave it back.
  const readData = readError ? null : AsyncResult.getOrElse(result, () => null);
  const isMissing = readData?.exists === false;
  // SCIENT-FORK:START — all other readers observe the original draft directly.
  const draft = optimisticFileAtom(environmentId, cwd, relativePath ?? EMPTY_PROJECT_FILE_PATH);
  const optimisticResult = useAtomValue(draftView ? draftView(draft) : draft);
  // SCIENT-FORK:END
  const optimisticFile =
    !enabled || relativePath === null || (readError !== null && optimisticResult?.saved)
      ? null
      : optimisticResult;
  const data = canReadFiles ? (optimisticFile?.data ?? (isMissing ? null : readData)) : null;
  const isNotFile = readError?.failure === "path_not_file";

  return {
    data,
    error:
      !isQueryEnabled || fileAccess.isPending
        ? null
        : canReadFiles
          ? isMissing && !optimisticFile
            ? resolve(msg`'${{ path: relativePath }}' does not exist.`)
            : errorMessage(cause, resolve)
          : (fileAccess.error ?? resolve(msg("This connection cannot read host files."))),
    isPending: isQueryEnabled && (fileAccess.isPending || result.waiting),
    readError,
    isNotFile,
    isMissing: isMissing && !optimisticFile,
    isFile: !isNotFile && (data !== null || readError?.failure === "binary_file"),
    // The file as last read, which your unsaved draft in `data` must not hide.
    authoritativeData: canReadFiles && !isMissing ? readData : null,
    failure: isProjectReadFileError(cause) ? (cause.failure ?? null) : null,
    failureReason: isProjectReadFileError(cause) ? (cause.reason ?? null) : null,
    failureOsErrorCode: isProjectReadFileError(cause) ? (cause.osErrorCode ?? null) : null,
    changedOnDisk: optimisticFile?.saved === false && optimisticFile.changedOnDisk,
    isOverwriting: optimisticFile?.saved === false && optimisticFile.replaces === null,
    refresh,
  };
}
