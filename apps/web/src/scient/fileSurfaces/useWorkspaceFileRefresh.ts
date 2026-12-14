import { useStableCallback } from "~/hooks/useStableCallback";
import { msg } from "gt-react";
import { useLayoutEffect } from "react";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  ProjectWriteFileError,
  ProjectFilePublicationAttention,
  type EnvironmentId,
  type ProjectFileWatchEvent,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useRef, useState } from "react";
import type { DocumentPersistenceAttention } from "@scientfactory/scient-document";
import { classifyMarkdownPersistenceFailure } from "~/scient/markdownEditor/persistence/markdownPersistenceTransport";

import {
  clearProjectFileQueryData,
  useProjectFileQuery,
} from "~/components/files/projectFilesQueryState";
import { m } from "~/i18n/messages";
import { projectEnvironment } from "~/state/projects";
import { useWorkspaceMutationRefresh } from "~/hooks/useWorkspaceMutationRefresh";

const isPublicationAttention = Schema.is(ProjectFilePublicationAttention);

const isProjectWriteFileError = Schema.is(ProjectWriteFileError);
const EMPTY_FILE_CHANGES_ATOM = Atom.make(
  AsyncResult.initial<ProjectFileWatchEvent, never>(false),
).pipe(Atom.withLabel("scient-file-changes:empty"));

function useWorkspaceFileChanges(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string | null,
  enabled: boolean,
) {
  const atom =
    relativePath === null || !enabled
      ? EMPTY_FILE_CHANGES_ATOM
      : projectEnvironment.fileChanges({
          environmentId,
          input: { cwd, relativePath },
        });
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  return {
    change: Option.getOrNull(AsyncResult.value(result)),
    refresh,
    unavailable: enabled && relativePath !== null && result._tag === "Failure",
  };
}

/**
 * A document session watches its own file, so this panel's watcher is off for
 * it. This reads the health of that same subscription, and can restart it,
 * without reacting to the changes it reports.
 */
export function useSessionFileWatch(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string | null,
  enabled: boolean,
) {
  const { refresh, unavailable } = useWorkspaceFileChanges(
    environmentId,
    cwd,
    relativePath,
    enabled,
  );
  return { refresh, unavailable };
}

export interface FileSaveResolution {
  readonly id: number;
  readonly relativePath: string;
  readonly contents: string;
  readonly revision: string;
  readonly action: "discard" | "retry";
}

export interface FileReloadNotice {
  readonly kind: "external-change" | "manual-reload" | "confirm-overwrite";
  readonly relativePath: string;
  readonly contents: string | null;
  readonly revision: string;
  /** The file can't be read now, so this offers the copy read last; a reload reads again. */
  readonly unreadable?: true;
}

export interface FileSaveErrorNotice {
  readonly message: string;
  readonly relativePath: string;
  readonly attention?: DocumentPersistenceAttention;
  readonly error?: unknown;
}

/**
 * Scient's additive freshness seam for the inherited file surface. Native
 * watcher hints, manual reload, optimistic-editor conflict
 * detection, and binary-view cache invalidation stay here so FilePreviewPanel
 * only needs a narrow set of bindings when upstream changes it.
 */
export function useWorkspaceFileRefresh(input: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string | null;
  readonly loadAsText: boolean;
  readonly sourcePending: boolean;
  readonly workspaceMutationId: string | null;
  readonly watchChanges?: boolean;
}) {
  const file = useProjectFileQuery(
    input.environmentId,
    input.cwd,
    input.relativePath,
    input.loadAsText,
  );
  const fileChanges = useWorkspaceFileChanges(
    input.environmentId,
    input.cwd,
    input.relativePath,
    input.watchChanges !== false,
  );
  const [reloadNotice, setReloadNotice] = useState<FileReloadNotice | null>(null);
  const [saveError, setSaveError] = useState<FileSaveErrorNotice | null>(null);
  const [saveResolution, setSaveResolution] = useState<FileSaveResolution | null>(null);
  /** A conflict waiting for the next read, and the read failure already seen when it came. */
  const [awaitedRead, setAwaitedRead] = useState<{
    readonly conflict: unknown;
    readonly readError: unknown;
  } | null>(null);
  /** The last conflict a read answered; replayed to a remounted editor, it does not wait again. */
  const [answeredConflict, setAnsweredConflict] = useState<unknown>(null);
  const saveResolutionRef = useRef<FileSaveResolution | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the save resolution for async save handlers to read
  useLayoutEffect(() => {
    saveResolutionRef.current = saveResolution;
  });
  const [viewerRefreshKey, setViewerRefreshKey] = useState(0);
  // Advances only when the reader asks to reload: a preview that checks revisions reloads anyway.
  const [manualReloadKey, setManualReloadKey] = useState(0);
  const lastObservedChangeRef = useRef<object | null>(null);
  const publicationBlocked =
    saveError?.attention !== undefined ||
    file.authoritativeData?.publicationAttention !== undefined;

  const refreshAuthoritativeFile = () => {
    if (input.relativePath === null) return;
    file.refresh();
  };

  const refreshViewer = () => {
    refreshAuthoritativeFile();
    setViewerRefreshKey((current) => current + 1);
  };

  // The native watcher remains the freshness owner, including non-agent edits
  // and binary previews. Use T3's mutation hints only when watching is unavailable;
  // a dirty editor keeps the hint pending until its save/discard has settled.
  useWorkspaceMutationRefresh({
    enabled: fileChanges.unavailable && !input.sourcePending,
    mutationId: input.workspaceMutationId,
    refresh: refreshViewer,
    resourceKey: `file:${input.environmentId}:${input.cwd}:${input.relativePath ?? ""}`,
  });

  const [noticePath, setNoticePath] = useState(input.relativePath);
  if (noticePath !== input.relativePath) {
    setNoticePath(input.relativePath);
    setReloadNotice(null);
    setSaveError(null);
    setSaveResolution(null);
    setAwaitedRead(null);
    setAnsweredConflict(null);
  }
  const observedPath = useRef(input.relativePath);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets observed-change and confirmed-save refs when the workspace path changes
  useEffect(() => {
    if (observedPath.current === input.relativePath) return;
    observedPath.current = input.relativePath;
    lastObservedChangeRef.current = null;
  }, [input.relativePath]);

  // A retained publication read with the file blocks saving until it is reviewed.
  const publicationAttention = file.authoritativeData?.publicationAttention;
  const [observedAttention, setObservedAttention] = useState<{
    readonly attention: typeof publicationAttention;
    readonly relativePath: string | null;
  }>({ attention: undefined, relativePath: input.relativePath });
  if (
    observedAttention.attention !== publicationAttention ||
    observedAttention.relativePath !== input.relativePath
  ) {
    setObservedAttention({ attention: publicationAttention, relativePath: input.relativePath });
    if (publicationAttention && input.relativePath !== null)
      setSaveError({
        relativePath: input.relativePath,
        message: publicationAttention.message,
        attention: "recovery_required",
        error: publicationAttention,
      });
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-reads the file and viewer when the file-change subscription observes a change
  useEffect(() => {
    if (fileChanges.change === null || lastObservedChangeRef.current === fileChanges.change) {
      return;
    }
    lastObservedChangeRef.current = fileChanges.change;
    // Read once when the watcher becomes ready as well as after changes. This
    // closes the query-to-watcher race, bypasses a still-fresh cached read on
    // remount, and realigns the viewer after subscription reconnects.
    refreshViewer();
  }, [fileChanges.change, refreshViewer]);

  const [noticeSource, setNoticeSource] = useState(file.authoritativeData);
  if (noticeSource !== file.authoritativeData) {
    const authoritative = file.authoritativeData;
    setNoticeSource(authoritative);
    if (authoritative !== null) {
      if (awaitedRead !== null) setAnsweredConflict(awaitedRead.conflict);
      setAwaitedRead(null);
      setReloadNotice((current) =>
        current !== null &&
        current.relativePath === input.relativePath &&
        !(current.kind === "confirm-overwrite" && current.contents !== null)
          ? {
              kind: current.kind,
              relativePath: current.relativePath,
              contents: authoritative.contents,
              revision: authoritative.revision,
            }
          : current,
      );
    }
  }
  // The awaited read failed, or the file is not text: the choices come back over the copy read last.
  const unreadableCopy = file.authoritativeData;
  if (
    awaitedRead !== null &&
    !file.isPending &&
    file.readError !== null &&
    file.readError !== awaitedRead.readError
  ) {
    setAnsweredConflict(awaitedRead.conflict);
    setAwaitedRead(null);
    if (unreadableCopy !== null)
      setReloadNotice((current) =>
        current?.relativePath === input.relativePath && current.contents === null
          ? {
              ...current,
              contents: unreadableCopy.contents,
              revision: unreadableCopy.revision,
              unreadable: true,
            }
          : current,
      );
  }

  const handleSaveFailure = (path: string, error: unknown) => {
    if (path !== input.relativePath) return;
    if (
      publicationBlocked &&
      !(
        isProjectWriteFileError(error) &&
        (error.failure === "target_changed" ||
          error.failure === "recovery_required" ||
          error.failure === "mutation_unavailable" ||
          error.failure === "mutation_intent_conflict")
      ) &&
      !isPublicationAttention(error)
    )
      return;
    if (
      isProjectWriteFileError(error) &&
      error.failure === "revision_conflict" &&
      error.currentRevision !== undefined
    ) {
      // Replayed to a remounted editor after a read answered it: the notice already shows that read.
      if (error === answeredConflict) return;
      setSaveError(null);
      const authoritative = file.authoritativeData;
      const ready = authoritative?.revision === error.currentRevision;
      setReloadNotice({
        kind: "external-change",
        relativePath: path,
        contents: ready ? authoritative.contents : null,
        revision: error.currentRevision,
      });
      if (!ready)
        setAwaitedRead((current) =>
          current?.conflict === error ? current : { conflict: error, readError: file.readError },
        );
      refreshAuthoritativeFile();
      return;
    }
    const kind = classifyMarkdownPersistenceFailure(error);
    setSaveError({
      relativePath: path,
      error,
      ...(isPublicationAttention(error)
        ? { attention: "recovery_required" as const }
        : kind === "terminal" || kind === "operation"
          ? { attention: "outcome_unknown" as const }
          : kind === "target_changed" ||
              kind === "recovery_required" ||
              kind === "mutation_unavailable" ||
              kind === "mutation_intent_conflict" ||
              kind === "outcome_unknown"
            ? { attention: kind }
            : {}),
      message: isPublicationAttention(error)
        ? error.message
        : error instanceof Error && error.message.trim().length > 0
          ? error.message
          : m(msg("The workspace write failed.")),
    });
  };

  const handleSaveConfirmed = useStableCallback((path: string) => {
    setSaveError((current) =>
      current?.relativePath === path && current.attention === undefined ? null : current,
    );
    setReloadNotice((current) => (current?.relativePath === path ? null : current));
  });

  /** A surface-observed external change conflicts with the local draft. */
  const handleExternalConflict = (path: string, contents: string, revision: string) => {
    if (path !== input.relativePath) return;
    setSaveError((current) => (current?.attention ? current : null));
    setReloadNotice({ kind: "external-change", relativePath: path, contents, revision });
    refreshAuthoritativeFile();
  };

  const handleSaveResolutionApplied = useStableCallback(() => {
    const applied = saveResolutionRef.current;
    setSaveResolution(null);
    setSaveError(null);
    if (applied !== null) {
      setReloadNotice((current) =>
        current?.relativePath === applied.relativePath && current.revision === applied.revision
          ? null
          : current,
      );
    }
    refreshAuthoritativeFile();
  });

  const requestRetrySave = () => {
    if (input.relativePath === null || saveError?.relativePath !== input.relativePath) return;
    if (publicationBlocked) return;
    const authoritative = file.authoritativeData;
    if (authoritative === null) {
      refreshAuthoritativeFile();
      return;
    }
    setSaveResolution({
      id: (saveResolution?.id ?? 0) + 1,
      relativePath: input.relativePath,
      contents: authoritative.contents,
      revision: authoritative.revision,
      action: "retry",
    });
    setSaveError(null);
  };

  const requestManualReload = () => {
    if (input.relativePath === null) return;
    setManualReloadKey((current) => current + 1);
    fileChanges.refresh();
    if (publicationBlocked) {
      refreshViewer();
      return;
    }
    if (input.sourcePending && file.data !== null) {
      setReloadNotice({
        kind: "manual-reload",
        relativePath: input.relativePath,
        contents: file.authoritativeData?.contents ?? null,
        revision: file.authoritativeData?.revision ?? file.data.revision,
      });
      refreshViewer();
      return;
    }
    clearProjectFileQueryData(input.environmentId, input.cwd, input.relativePath);
    setReloadNotice(null);
    refreshViewer();
  };

  const resolveReloadNotice = (action: "discard" | "retry") => {
    if (publicationBlocked) return;
    if (reloadNotice === null || reloadNotice.contents === null || input.relativePath === null)
      return;
    // The file can't be read now: read again, and keep the draft and the notice until it can.
    if (action === "discard" && reloadNotice.unreadable) {
      refreshViewer();
      return;
    }
    setSaveResolution({
      id: (saveResolution?.id ?? 0) + 1,
      relativePath: input.relativePath,
      contents: reloadNotice.contents,
      revision: reloadNotice.revision,
      action,
    });
    if (action === "discard") {
      clearProjectFileQueryData(input.environmentId, input.cwd, input.relativePath);
      setReloadNotice(null);
      refreshViewer();
    }
  };

  const cancelReloadNotice = useStableCallback(() => {
    setReloadNotice((current) => {
      if (current?.kind === "confirm-overwrite") {
        return { ...current, kind: "external-change" };
      }
      return null;
    });
  });

  const requestOverwrite = useStableCallback(() => {
    setReloadNotice((current) =>
      current?.kind === "external-change" && current.contents !== null
        ? { ...current, kind: "confirm-overwrite" }
        : current,
    );
  });

  return {
    // A missing file has nothing to follow, which is not a paused watcher.
    automaticRefreshUnavailable: fileChanges.unavailable && file.failureReason !== "not_found",
    cancelReloadNotice,
    file,
    handleExternalConflict,
    handleSaveConfirmed,
    handleSaveFailure,
    handleSaveResolutionApplied,
    reloadNotice,
    requestRetrySave,
    requestManualReload,
    requestOverwrite,
    resolveReloadNotice,
    saveResolution,
    saveError,
    saveRetryReady: file.authoritativeData !== null && !publicationBlocked,
    viewerRefreshKey,
    manualReloadKey,
  };
}
