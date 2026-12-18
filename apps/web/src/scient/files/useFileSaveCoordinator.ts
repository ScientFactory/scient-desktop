import { useStableCallback } from "~/hooks/useStableCallback";
import {
  AuthFilesystemWriteScope,
  type EnvironmentId,
  type ProjectWriteFileResult,
  type ProjectFilePublicationAttention,
} from "@t3tools/contracts";
import { createRef, useEffect, useLayoutEffect, useRef, useState } from "react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { projectFileOperationKey } from "@t3tools/client-runtime/state/projects";
import {
  indexedDbMarkdownDrafts,
  type DocumentRenameIntent,
} from "~/scient/markdownEditor/persistence/markdownDraftCheckpoint";
import type { MarkdownPersistenceTarget } from "~/scient/markdownEditor/persistence/markdownPersistenceTransport";
import { type FileSaveResolution } from "~/scient/fileSurfaces/useWorkspaceFileRefresh";

import { projectEnvironment } from "~/state/projects";
import { environmentSession, readEnvironmentScope, sessionHasScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  classifyMarkdownPersistenceFailure,
  createMarkdownPersistenceTransport,
} from "~/scient/markdownEditor/persistence/markdownPersistenceTransport";
import {
  describeDocumentPublicationAttention,
  documentPublicationOutcome,
} from "~/scient/markdownEditor/persistence/documentFailureReason";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  setProjectFileQueryData,
  getProjectFileQueryAtom,
} from "~/components/files/projectFilesQueryState";

import type {
  WorkspaceFileSaveCoordinator,
  FileSaveResolutionAction,
} from "./workspaceFileSaveCoordinator";
import { confirmSavedProjectFile } from "./confirmSavedProjectFile";
import { notifyWorkspaceFileSaved } from "./workspaceFileSaves";
import {
  WorkspaceFileSessionRegistry,
  type WorkspaceFileSessionLease,
} from "./workspaceFileSessionRegistry";

const FILE_SAVE_DEBOUNCE_MS = 500;
const workspaceFileSessions = new WorkspaceFileSessionRegistry<ProjectWriteFileResult, unknown>();

export function clearWorkspaceFileSessionsForTests(): void {
  workspaceFileSessions.clear();
}

/** The server's editor flush saves the file sessions of one folder. */
export const workspaceFileSessionFlush: Pick<
  WorkspaceFileSessionRegistry,
  "flushWhere" | "sessionTargets" | "unsavedWhere"
> = {
  flushWhere: (select) => workspaceFileSessions.flushWhere(select),
  sessionTargets: () => workspaceFileSessions.sessionTargets(),
  unsavedWhere: (select) => workspaceFileSessions.unsavedWhere(select),
};

export interface FileSaveOptions {
  enabled?: boolean;
  debounceMs?: number;
  environmentId: EnvironmentId;
  cwd: string;
  relativePath: string;
  onPendingChange: (relativePath: string, pending: boolean) => void;
  revision: string;
  /** Authoritative read source; optimistic query caches are only projections. */
  initialSource: string;
  publicationAttention?: ProjectFilePublicationAttention;
  onSaveFailure: (relativePath: string, error: unknown, contents?: string) => void;
  onSaveConfirmed: (relativePath: string, contents: string, revision: string) => void;
  onSaveResolutionApplied: (action: FileSaveResolutionAction) => void;
  /** The latest read found the file gone. */
  readMissing?: boolean;
  /** A complete, successful read in the owning panel. Never the last readable fallback. */
  readableRevision?: string | undefined;
  /** Unsaved text came back after a restart with a refused save that needs a choice. */
  onSaveRefusalRestored?: ((relativePath: string) => void) | undefined;
  saveResolution: FileSaveResolution | null;
}

/** Component boundary for a path-bound, durably journaled generic rename. */
export interface GenericFileRenameJournal {
  readonly beginRename: (destinationRelativePath: string) => Promise<DocumentRenameIntent | null>;
  readonly isCurrent: (intent: DocumentRenameIntent) => boolean;
  readonly acknowledgeRename: (
    intent: DocumentRenameIntent,
    acknowledgement: NonNullable<DocumentRenameIntent["acknowledgement"]>,
  ) => Promise<boolean>;
  readonly rejectRename: (intent: DocumentRenameIntent, error: unknown) => Promise<boolean>;
  readonly pendingRename: DocumentRenameIntent | null;
}

export interface FileSaveSessionActions extends Pick<
  WorkspaceFileSaveCoordinator,
  | "change"
  | "setSuspended"
  | "flush"
  | "ready"
  | "resolveRetainedAttention"
  | "reviewUnchangedRefusal"
  | "noteMutationFailure"
  | "recreateMissingCurrent"
  | "beginRename"
  | "acknowledgeRename"
  | "rejectRename"
  | "getRenameIntent"
  | "isRenameCurrent"
  | "getDraftSource"
> {
  readonly publicationAttention: ProjectFilePublicationAttention | null;
  readonly reviewRequired: boolean;
  readonly currentMissing: boolean;
}

export function useFileSaveCoordinator({
  enabled = true,
  debounceMs = FILE_SAVE_DEBOUNCE_MS,
  environmentId,
  cwd,
  relativePath,
  onPendingChange,
  revision,
  initialSource,
  publicationAttention,
  onSaveFailure,
  onSaveConfirmed,
  onSaveResolutionApplied,
  onSaveRefusalRestored,
  readMissing = false,
  readableRevision,
  saveResolution,
}: FileSaveOptions): FileSaveSessionActions {
  const writeFile = useProjectFileWriter();
  const latestRevision = useRef(revision);
  const latestSource = useRef(initialSource);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latestSource in step with the incoming source for the imperative save session
  useLayoutEffect(() => {
    latestSource.current = initialSource;
  }, [initialSource]);
  const [retainedAttention, setRetainedAttention] =
    useState<ProjectFilePublicationAttention | null>(publicationAttention ?? null);
  const [, setRenameIntent] = useState<DocumentRenameIntent | null>(null);
  const [reviewRequired, setReviewRequired] = useState(false);
  const [currentMissing, setCurrentMissing] = useState(false);
  const latestAttention = useRef(publicationAttention);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latestAttention in step with publication attention for the imperative save session
  useLayoutEffect(() => {
    latestAttention.current = publicationAttention;
  }, [publicationAttention]);
  const latestCallbacks = useRef({
    onPendingChange,
    onSaveConfirmed,
    onSaveFailure,
    onSaveResolutionApplied,
    onSaveRefusalRestored,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latestCallbacks current so the save session reaches the latest handlers
  useLayoutEffect(() => {
    latestCallbacks.current = {
      onPendingChange,
      onSaveConfirmed,
      onSaveFailure,
      onSaveResolutionApplied,
      onSaveRefusalRestored,
    };
  }, [
    onPendingChange,
    onSaveConfirmed,
    onSaveFailure,
    onSaveResolutionApplied,
    onSaveRefusalRestored,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latestRevision in step with the revision prop for the imperative save session
  useEffect(() => {
    latestRevision.current = revision;
  }, [revision]);
  // The shared revisioned lease outlives compiler cache eviction.
  const readRevision = useStableCallback(() => latestRevision.current);
  const readSource = useStableCallback(() => latestSource.current);
  const readAttention = useStableCallback(() => latestAttention.current);
  const readCallbacks = useStableCallback(() => latestCallbacks.current);
  const inputs = {
    environmentId,
    cwd,
    relativePath,
    debounceMs,
    writeFile,
    readRevision,
    readSource,
    readAttention,
    readCallbacks,
    setRetainedAttention,
    setRenameIntent,
    setReviewRequired,
    setCurrentMissing,
  };
  const [current, setCurrent] = useState(() => ({
    inputs,
    session: createFileSaveSession(inputs),
  }));
  if (
    current.inputs.environmentId !== environmentId ||
    current.inputs.cwd !== cwd ||
    current.inputs.relativePath !== relativePath ||
    current.inputs.debounceMs !== debounceMs ||
    current.inputs.writeFile !== writeFile
  ) {
    setCurrent({ inputs, session: createFileSaveSession(inputs) });
  }
  const session = current.session;

  // StrictMode replays effect setup. Retired leases stay inert, while deferred
  // final cleanup lets the replay rejoin the same live persistence session.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sets up the persistence session lease while enabled and releases it on unmount
  useEffect(() => (enabled ? session.setup() : undefined), [session, enabled]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs revision and source into the imperative file-save session
  useEffect(
    () => session.syncRevision(revision, initialSource),
    [session, revision, initialSource],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- feeds publication attention into the imperative file-save session
  useEffect(() => session.observeAttention(publicationAttention), [session, publicationAttention]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the imperative file-save session that a read found the file gone
  useEffect(() => {
    if (readMissing) session.checkMissing();
  }, [session, readMissing]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconcile a verified file with the shared save session after a refusal
  useEffect(() => {
    if (!enabled || !readableRevision || (!currentMissing && !reviewRequired)) return;
    // On remount the missing-file hold can outlive the original conflict notice.
    if (currentMissing) session.requestReturnedFileReview();
    session.reconcileMatchingFile(readableRevision);
  }, [enabled, session, readableRevision, currentMissing, reviewRequired]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies an external save resolution to the imperative file-save session
  useEffect(() => {
    if (saveResolution?.relativePath === relativePath) session.resolve(saveResolution);
  }, [session, relativePath, saveResolution]);
  return {
    change: session.change,
    getDraftSource: session.getDraftSource,
    setSuspended: session.setSuspended,
    getRenameIntent: session.getRenameIntent,
    isRenameCurrent: session.isRenameCurrent,
    beginRename: session.beginRename,
    acknowledgeRename: session.acknowledgeRename,
    ready: session.ready,
    rejectRename: session.rejectRename,
    flush: session.flush,
    resolveRetainedAttention: session.resolveRetainedAttention,
    publicationAttention: retainedAttention,
    reviewUnchangedRefusal: session.reviewUnchangedRefusal,
    noteMutationFailure: session.noteMutationFailure,
    reviewRequired,
    currentMissing,
    recreateMissingCurrent: session.recreateMissingCurrent,
  };
}

function useProjectFileWriter() {
  return useAtomCommand(projectEnvironment.writeFile);
}

/**
 * As T3's fileSaveSessions: a dropped connection keeps the stale grant while waiting,
 * and reconnecting resolves the same grant, so only a settled grant counts as regained access.
 */
function subscribeRegainedWriteAccess(
  environmentId: EnvironmentId,
  onWritable: () => void,
): () => void {
  const sessionStateAtom = environmentSession.sessionStateAtom(environmentId);
  const settledWritable = (state: Parameters<typeof sessionHasScope>[0]) =>
    !state.waiting && sessionHasScope(state, AuthFilesystemWriteScope);
  let writable = settledWritable(appAtomRegistry.get(sessionStateAtom));
  return appAtomRegistry.subscribe(sessionStateAtom, (state) => {
    const next = settledWritable(state);
    if (next && !writable) onWritable();
    writable = next;
  });
}

/** Shares writes and revisions between mounted file surfaces. */
function createFileSaveSession({
  environmentId,
  cwd,
  relativePath,
  debounceMs,
  writeFile,
  readRevision,
  readSource,
  readAttention,
  readCallbacks,
  setRetainedAttention,
  setRenameIntent,
  setReviewRequired,
  setCurrentMissing,
}: Pick<FileSaveOptions, "environmentId" | "cwd" | "relativePath"> & {
  debounceMs: number;
  writeFile: ReturnType<typeof useProjectFileWriter>;
  readRevision: () => string;
  readSource: () => string;
  readAttention: () => ProjectFilePublicationAttention | undefined;
  readCallbacks: () => Pick<
    FileSaveOptions,
    | "onPendingChange"
    | "onSaveConfirmed"
    | "onSaveFailure"
    | "onSaveResolutionApplied"
    | "onSaveRefusalRestored"
  >;
  setRetainedAttention: (value: ProjectFilePublicationAttention | null) => void;
  setRenameIntent: (value: DocumentRenameIntent | null) => void;
  setReviewRequired: (value: boolean) => void;
  setCurrentMissing: (value: boolean) => void;
}) {
  const leaseRef = createRef<WorkspaceFileSessionLease>();
  const recovery = createMarkdownPersistenceTransport({ environmentId, cwd, relativePath });
  return {
    change: (contents: string) => leaseRef.current?.change(contents),
    getDraftSource: () => leaseRef.current?.getDraftSource() ?? readSource(),
    flush: () => leaseRef.current?.flush() ?? Promise.resolve(false),
    ready: () => leaseRef.current?.ready() ?? Promise.resolve(false),
    getRenameIntent: () => leaseRef.current?.getRenameIntent() ?? null,
    isRenameCurrent: (intent: DocumentRenameIntent) =>
      leaseRef.current?.isRenameCurrent(intent) ?? false,
    beginRename: (from: MarkdownPersistenceTarget, destination: MarkdownPersistenceTarget) =>
      leaseRef.current?.beginRename(from, destination) ?? Promise.resolve(null),
    acknowledgeRename: (
      intent: DocumentRenameIntent,
      acknowledgement: NonNullable<DocumentRenameIntent["acknowledgement"]>,
    ) => leaseRef.current?.acknowledgeRename(intent, acknowledgement) ?? Promise.resolve(false),
    rejectRename: (intent: DocumentRenameIntent, error: unknown) =>
      leaseRef.current?.rejectRename(intent, error) ?? Promise.resolve(false),
    setSuspended: (suspended: boolean) => leaseRef.current?.setSuspended(suspended),
    syncRevision: (value: string, source: string) =>
      leaseRef.current?.syncConfirmedFileRevision(value, source),
    checkMissing: () => leaseRef.current?.checkMissing(),
    requestReturnedFileReview: () => readCallbacks().onSaveRefusalRestored?.(relativePath),
    reconcileMatchingFile: (revision: string) => leaseRef.current?.reconcileMatchingFile(revision),
    observeAttention: (value: ProjectFilePublicationAttention | undefined) =>
      leaseRef.current?.observePublicationAttention(value),
    resolveRetainedAttention: (recoveryId: string, currentRevision: string | null) =>
      leaseRef.current?.resolveRetainedAttention(recoveryId, currentRevision) ??
      Promise.resolve(false),
    reviewUnchangedRefusal: (currentRevision: string | null) =>
      leaseRef.current?.reviewUnchangedRefusal(currentRevision) ?? Promise.resolve(false),
    recreateMissingCurrent: (contents?: string) =>
      leaseRef.current?.recreateMissingCurrent(contents) ?? false,
    noteMutationFailure: (error: unknown, mutationId: string) =>
      leaseRef.current?.noteMutationFailure(error, mutationId),
    resolve: (resolution: FileSaveResolution) => {
      if (resolution.action === "resend") leaseRef.current?.resendPending(resolution.id);
      else if (resolution.action === "discard")
        leaseRef.current?.discardPending(resolution.revision, resolution.id);
      else leaseRef.current?.retryPending(resolution.revision, resolution.id);
    },
    setup: () => {
      const initialAttention = readAttention();
      const lease = workspaceFileSessions.acquire({
        key: projectFileOperationKey({ environmentId, cwd, relativePath }),
        target: { environmentId, cwd, relativePath },
        debounceMs,
        canPersist: () => readEnvironmentScope(environmentId, AuthFilesystemWriteScope),
        subscribeWritable: (onWritable) => subscribeRegainedWriteAccess(environmentId, onWritable),
        initialRevision: readRevision(),
        initialSource: readSource(),
        journalStore: indexedDbMarkdownDrafts,
        ...(initialAttention === undefined ? {} : { initialAttention }),
        classifyFailure: classifyMarkdownPersistenceFailure,
        readForRecovery: recovery.readForReview ?? recovery.read,
        describeAttention: describeDocumentPublicationAttention,
        publicationOutcome: documentPublicationOutcome,
        ...(recovery.resolve === undefined ? {} : { resolveRecovery: recovery.resolve }),
        persist: (nextContents, expectedRevision, mutationId, createOnly) =>
          writeFile({
            environmentId,
            input: {
              cwd,
              relativePath,
              contents: nextContents,
              mutationId,
              ...(createOnly
                ? { createOnly: true }
                : expectedRevision === undefined
                  ? {}
                  : { expectedRevision }),
            },
          }),
        revisionFromResult: (result) => result.revision,
        onPersisted: (confirmedContents, result) => {
          // A confirmed save is news for features that follow a folder.
          notifyWorkspaceFileSaved({ environmentId, cwd, relativePath });
          return confirmSavedProjectFile(
            environmentId,
            cwd,
            relativePath,
            confirmedContents,
            result.revision,
          );
        },
        callbacks: {
          onRestoredSource: (contents) =>
            setProjectFileQueryData(environmentId, cwd, relativePath, contents),
          onRenameIntentChange: setRenameIntent,
          onPendingChange: (pending) => readCallbacks().onPendingChange(relativePath, pending),
          onConfirmed: (confirmedContents, result) =>
            readCallbacks().onSaveConfirmed(relativePath, confirmedContents, result.revision),
          onFailure: (contents, result) => {
            readCallbacks().onSaveFailure(relativePath, squashAtomCommandFailure(result), contents);
          },
          onAttentionChange: (attention) => {
            setRetainedAttention(attention);
            if (attention !== null) {
              setReviewRequired(false);
              readCallbacks().onSaveFailure(relativePath, attention);
            } else {
              appAtomRegistry.refresh(getProjectFileQueryAtom(environmentId, cwd, relativePath));
              readCallbacks().onSaveResolutionApplied("retry");
            }
          },
          onRecoveryFailure: (error) => readCallbacks().onSaveFailure(relativePath, error),
          onReviewRequiredChange: setReviewRequired,
          onCurrentMissingChange: setCurrentMissing,
          onResolutionApplied: (action) => readCallbacks().onSaveResolutionApplied(action),
          onRestoredRefusal: () => readCallbacks().onSaveRefusalRestored?.(relativePath),
        },
      });
      leaseRef.current = lease;
      setRetainedAttention(lease.publicationAttention);
      setCurrentMissing(lease.currentMissing);
      setRenameIntent(lease.getRenameIntent());
      return () => {
        leaseRef.current = null;
        lease.release();
      };
    },
  };
}
