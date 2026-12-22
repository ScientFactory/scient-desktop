import { useStableCallback } from "~/hooks/useStableCallback";
import { msg, useMessages } from "gt-react";
import { useLayoutEffect } from "react";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  ProjectWriteFileError,
  ProjectFilePublicationAttention,
  type EnvironmentId,
  type ProjectFileWatchEvent,
  type ProjectReadFileResult,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useRef, useState } from "react";
import type { DocumentPersistenceAttention } from "@scientfactory/scient-document";
import { classifyMarkdownPersistenceFailure } from "~/scient/markdownEditor/persistence/markdownPersistenceTransport";
import { documentPublicationOutcome } from "~/scient/markdownEditor/persistence/documentFailureReason";
import { holdFileNoticeWithoutChoice } from "./fileNoticeWithoutChoice";

import {
  clearProjectFileQueryData,
  getProjectFileQueryAtom,
  useProjectFileQuery,
} from "~/components/files/projectFilesQueryState";
import { projectEnvironment } from "~/state/projects";
import { useWorkspaceMutationRefresh } from "~/hooks/useWorkspaceMutationRefresh";
import { panelDraft } from "./panelDraft";

const isPublicationAttention = Schema.is(ProjectFilePublicationAttention);

const isProjectWriteFileError = Schema.is(ProjectWriteFileError);
const NO_FILE_READ_ATOM = Atom.make(AsyncResult.initial<ProjectReadFileResult, unknown>(false));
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

/** Every choice gets its own id, so a choice is never mistaken for a later one. */
let lastSaveResolutionId = 0;
function nextSaveResolutionId() {
  return ++lastSaveResolutionId;
}

export interface FileSaveResolution {
  /** Unique within the page: the session applies each id at most once. */
  readonly id: number;
  readonly relativePath: string;
  readonly contents: string;
  readonly revision: string;
  /**
   * `discard` and `retry` are choices against `revision`; `retry` keeps the draft over it, as
   * **Try again** does after a failure that is not transient. `resend` is **Try again** after a
   * transient failure: it only sends the retained request again, so it never chooses a revision
   * or writes over another change.
   */
  readonly action: "discard" | "retry" | "resend";
}

export interface FileReloadNotice {
  readonly kind: "external-change" | "manual-reload" | "confirm-overwrite";
  readonly relativePath: string;
  readonly contents: string | null;
  readonly revision: string;
  /** Waiting, and the last read failed or the file is not text; the next read may work. */
  readonly readFailed?: true;
  /** Cancel returns to an unresolved conflict, using the latest read. */
  readonly returnToConflict?: boolean;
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
  const m = useMessages();
  const file = useProjectFileQuery(
    input.environmentId,
    input.cwd,
    input.relativePath,
    // The project root has no file to read; an empty path fails the read's input validation.
    input.loadAsText && input.relativePath !== null,
    undefined,
    import.meta.env.DEV ? panelDraft : undefined,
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
  /** The conflict last shown, so its replay to a remounted editor is known. */
  const [conflictSeen, setConflictSeen] = useState<unknown>(null);
  /** The notice waits for a read that settles after `from`, the query's result when it began. */
  const [awaitedRead, setAwaitedRead] = useState<{ readonly from: unknown } | null>(null);
  // Every settled read is a new result, also when it reuses the same file data.
  // Only a pending draft needs its last editing base when the host rejects a refresh.
  // A clean editor must disappear on deletion so an autosave cannot recreate the file.
  const keepDraft = input.sourcePending && file.readError != null && !file.isNotFile;
  const readAtom: Atom.Atom<AsyncResult.AsyncResult<ProjectReadFileResult, unknown>> =
    input.relativePath !== null && (file.authoritativeData !== null || keepDraft)
      ? getProjectFileQueryAtom(input.environmentId, input.cwd, input.relativePath)
      : NO_FILE_READ_ATOM;
  const readResult = useAtomValue(readAtom);
  // Keep the editor and its save session together. The previous bytes never authorize a
  // new save choice. Only a successful read can supply the current revision to a notice.
  const editBase =
    file.authoritativeData ?? (keepDraft ? Option.getOrNull(AsyncResult.value(readResult)) : null);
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
    setConflictSeen(null);
    setAwaitedRead(null);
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
    if (authoritative !== null || keepDraft)
      setReloadNotice((current) =>
        current === null || current.relativePath !== input.relativePath
          ? current
          : current.kind === "confirm-overwrite" &&
              current.contents !== null &&
              current.revision === authoritative?.revision
            ? current
            : {
                ...current,
                // A confirmation shown for an older copy is not offered over the newer one.
                ...(current.kind === "confirm-overwrite"
                  ? { kind: "external-change" as const }
                  : {}),
                contents: authoritative?.contents ?? null,
                revision: authoritative?.revision ?? "",
              },
      );
  }
  // The wait ends when a read settles readable, also when it returns the same file as before.
  const readable = file.error === null ? file.authoritativeData : null;
  if (awaitedRead !== null && readResult !== awaitedRead.from && !readResult.waiting) {
    if (readable === null) setAwaitedRead({ from: readResult });
    else {
      setAwaitedRead(null);
      setReloadNotice((current) =>
        current?.relativePath === input.relativePath && current.contents === null
          ? { ...current, contents: readable.contents, revision: readable.revision }
          : current,
      );
    }
  }

  /** A refused save waits for the file to be read again, then offers the choices against it. */
  const awaitCurrentFile = (path: string) => {
    setSaveError(null);
    setSaveResolution(null);
    setReloadNotice({ kind: "external-change", relativePath: path, contents: null, revision: "" });
    setAwaitedRead({ from: readResult });
    refreshAuthoritativeFile();
  };

  const handleSaveRefusalRestored = useStableCallback((path: string) => {
    if (path !== input.relativePath || publicationBlocked) return;
    if (reloadNotice?.relativePath === path || saveError?.relativePath === path) return;
    awaitCurrentFile(path);
  });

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
      setSaveError(null);
      const authoritative = file.authoritativeData;
      // Replayed to a remounted editor: a read on its way is left alone, a read settled since is current.
      const replayed = error === conflictSeen;
      const stillWaiting = replayed && awaitedRead !== null;
      const copy =
        replayed && !stillWaiting
          ? readable
          : authoritative?.revision === error.currentRevision
            ? authoritative
            : null;
      setConflictSeen(error);
      setReloadNotice({
        kind: "external-change",
        relativePath: path,
        contents: copy?.contents ?? null,
        revision: copy?.revision ?? error.currentRevision,
      });
      if (stillWaiting) return;
      if (copy === null) setAwaitedRead({ from: readResult });
      refreshAuthoritativeFile();
      return;
    }
    const kind = classifyMarkdownPersistenceFailure(error);
    // The server proved nothing was written: the choices come back against the file as it is now.
    if (
      kind !== "transient" &&
      kind !== "conflict" &&
      !isPublicationAttention(error) &&
      documentPublicationOutcome(error) === "unchanged"
    ) {
      awaitCurrentFile(path);
      return;
    }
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

  const handleSaveResolutionApplied = useStableCallback((action?: "discard" | "retry") => {
    // Try again chooses no revision, so a resend still held here is not what was applied.
    const held = saveResolutionRef.current;
    const applied = held?.action === "resend" ? null : held;
    setSaveResolution(null);
    setSaveError(null);
    // Only an accepted choice can retire the optimistic text. A matching disk copy
    // settles without a click and must also let future watcher reads reach the editor.
    if (action === "discard" && input.relativePath !== null) {
      clearProjectFileQueryData(input.environmentId, input.cwd, input.relativePath);
    }
    if (action === "discard" && applied === null) {
      // The shared session verified that disk and draft match, or a sibling view resolved it.
      setReloadNotice(null);
    }
    if (applied !== null) {
      setReloadNotice((current) =>
        current?.relativePath === applied.relativePath && current.revision === applied.revision
          ? null
          : current,
      );
    }
    refreshAuthoritativeFile();
  });

  // A transport retry resends the original guarded request, even if the most recent
  // read failed. Another failure's Try again keeps the draft over the current file.
  const transientSaveError =
    saveError !== null && classifyMarkdownPersistenceFailure(saveError.error) === "transient";
  const retryBase = file.authoritativeData ?? (transientSaveError ? editBase : null);
  const requestRetrySave = () => {
    if (input.relativePath === null || saveError?.relativePath !== input.relativePath) return;
    if (publicationBlocked) return;
    const authoritative = retryBase;
    if (authoritative === null) {
      refreshAuthoritativeFile();
      return;
    }
    setSaveResolution({
      id: nextSaveResolutionId(),
      relativePath: input.relativePath,
      contents: authoritative.contents,
      revision: authoritative.revision,
      action: transientSaveError ? "resend" : "retry",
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
        returnToConflict:
          reloadNotice !== null &&
          (reloadNotice.kind !== "manual-reload" || reloadNotice.returnToConflict === true),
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
    // Close the comparison while the coordinator verifies the choice. If typing
    // invalidates it, the review action remains available for the updated draft.
    if (reloadNotice.kind === "confirm-overwrite") {
      setReloadNotice({ ...reloadNotice, kind: "external-change" });
    }
    setSaveResolution({
      id: nextSaveResolutionId(),
      relativePath: input.relativePath,
      contents: reloadNotice.contents,
      revision: reloadNotice.revision,
      action,
    });
  };

  const cancelReloadNotice = useStableCallback(() => {
    setReloadNotice((current) => {
      if (current?.kind === "confirm-overwrite" || current?.returnToConflict) {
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

  // A notice whose read failed offers no working choice; departures must not send the user to it.
  const noticeWithoutChoice =
    file.failureReason !== "not_found" &&
    reloadNotice?.kind === "external-change" &&
    reloadNotice.relativePath === input.relativePath &&
    reloadNotice.contents === null &&
    file.error !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes this view's notice state to the app-wide departure guards, released when it changes or unmounts
  useEffect(() => {
    if (!noticeWithoutChoice || input.relativePath === null) return;
    return holdFileNoticeWithoutChoice({
      environmentId: input.environmentId,
      cwd: input.cwd,
      relativePath: input.relativePath,
    });
  }, [noticeWithoutChoice, input.environmentId, input.cwd, input.relativePath]);

  return {
    // A missing file has nothing to follow, which is not a paused watcher.
    automaticRefreshUnavailable: fileChanges.unavailable && file.failureReason !== "not_found",
    cancelReloadNotice,
    editBase,
    // A failed read can change the preview type, but must not hide editable unsaved text.
    previewBinary: file.readError?.failure === "binary_file" && editBase === null,
    file: file.data === null && keepDraft && editBase !== null ? { ...file, data: editBase } : file,
    handleExternalConflict,
    handleSaveConfirmed,
    handleSaveFailure,
    handleSaveRefusalRestored,
    handleSaveResolutionApplied,
    // A file found gone has the missing-file notice instead: nothing is offered over a copy it lost.
    reloadNotice:
      file.failureReason === "not_found"
        ? null
        : noticeWithoutChoice
          ? { ...reloadNotice, readFailed: true as const }
          : reloadNotice,
    retryRead: () => {
      fileChanges.refresh();
      refreshViewer();
    },
    readableRevision:
      readable && !readable.truncated && !readable.publicationAttention
        ? readable.revision
        : undefined,
    requestRetrySave,
    requestManualReload,
    requestOverwrite,
    resolveReloadNotice,
    saveResolution,
    saveError,
    saveRetryReady: retryBase !== null && !publicationBlocked,
    viewerRefreshKey,
    manualReloadKey,
  };
}
