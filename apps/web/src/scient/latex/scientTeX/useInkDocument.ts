import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useGT } from "gt-react";
import { mountInk } from "@scientfactory/ink";
import { commitScientexEdit } from "@scientfactory/scientex-integration";
import { randomUUID } from "~/lib/utils";
import { useStableCallback } from "~/hooks/useStableCallback";
import {
  compileScientex,
  latexSourceEditKeepsLocks,
  type LatexVisualDocument,
} from "../latexVisualDocument";
import { latexRecoveryEdit } from "../latexRecoveryEdit";
import { prepareVisualTypingRecovery, type JournalOffer } from "./visualTypingJournal";
import { type LatexSourceEdit, type LatexVisualEditRequest } from "../latexSourceEditPlan";
import { createInkSession } from "./inkDocument";
import { processVisualDocument } from "./visualProcessing";
import { checkpointVisualDraft } from "./visualDrafts";
import {
  canApplyRecovery,
  discardHeldKey,
  heldIdentity,
  isRecoveryStored,
  journalAppliedRecovery,
  readStartupRecovery,
  readStoredRecovery,
  removeRecovery,
  type LatexVisualRecovery,
} from "./visualRecovery";
import type { LatexVisualEditorProps } from "./LatexVisualEditor";

const WORKER_REPROJECT_MIN_CHARS = 4_096;

export type InkDocumentOptions = {
  settings: LatexVisualEditorProps;
  projection: LatexVisualDocument;
  journalOffer?: JournalOffer | undefined;
  onJournalResolved: (() => void) | undefined;
  onUnavailable: () => void;
  setNotice: (message: string) => void;
};

export function useInkDocument({
  settings,
  projection,
  journalOffer,
  onJournalResolved,
  setNotice,
}: InkDocumentOptions) {
  const gt = useGT();
  const [storedRecovery, setStoredRecovery] = useState<LatexVisualRecovery | null>(() =>
    journalOffer
      ? null
      : readStartupRecovery(settings.draftKey, {
          source: settings.source,
          project: settings.projectRecovery,
        }).recovery,
  );
  const journalSettling = useRef(false);
  const refusal = useRef<string | null>(null);
  const write = useStableCallback((request: LatexVisualEditRequest) => {
    const result = commitScientexEdit(
      settings,
      request,
      (source, previous) =>
        checkpointVisualDraft(settings.draftKey, source, settings.fileRevision, undefined, {
          source: previous,
        }),
      randomUUID,
    );
    refusal.current = result.accepted ? null : result.reason;
    return result;
  });
  const reveal = useStableCallback((offset: number) => {
    if (settings.onOpenSourceAt) settings.onOpenSourceAt(offset);
    else settings.onOpenSource();
  });
  const read = useStableCallback(() => settings.readLiveProject?.() ?? null);
  const [activeView, setActiveView] = useState(() => ({
    projection,
    session: createInkSession(projection, settings.sourceSnapshot, {
      write,
      projectSelection: !!settings.projectRecovery,
      history: settings.sourceSession,
      identity: settings.sourceOwner,
      read: settings.readLiveProject ? read : undefined,
      reveal,
    }),
  }));
  const { session } = activeView;
  const activeProjection = session.projection();
  const identityRef = useRef(settings.sourceOwner);
  const bindingRef = useRef<ReturnType<typeof mountInk> | null>(null);
  const readSelectedText = useStableCallback(
    () => bindingRef.current?.snapshot().selectedText ?? "",
  );
  const [refreshError, setRefreshError] = useState<{ id: string; retrying: boolean } | null>(null);
  const failure =
    refreshError?.id === settings.sourceSnapshot.id && refreshError.id !== session.current().id
      ? refreshError
      : null;
  const commitHostEdit = useStableCallback((edit: LatexSourceEdit) => {
    if (failure) return false;
    if (bindingRef.current?.state() !== "clean") return false;
    const expected = session.current();
    if (edit.source !== expected.source) return false;
    // Never retry an edit with a second writer. Structural changes now
    // install the accepted projection on the same paper and history.
    refusal.current = null;
    const applied = session.editSource(edit, expected);
    if (!applied) setNotice(refusal.current ?? gt`This change is unavailable here.`);
    return applied === true;
  });
  const recovery = journalOffer?.recovery ?? storedRecovery;
  const hasBlockingRecovery = Boolean(recovery && !recovery.parked);
  const canOpen = session.canOpen;
  const locked = Boolean(settings.disabled || hasBlockingRecovery || failure);
  // Every tool stays off in an incomplete project. Only text typed on the page reaches the
  // project writer, which checks it there.
  const readOnly = locked || Boolean(settings.projectIncomplete);
  const typingLocked =
    locked || Boolean(settings.projectIncomplete && !settings.checksPartialEdits);

  const settleRecovery = useStableCallback((shown: LatexVisualRecovery, resolved: boolean) => {
    if (shown.parked) {
      setStoredRecovery(readStoredRecovery(settings.draftKey, settings.projectRecovery));
      return;
    }
    if (!resolved && isRecoveryStored(settings.draftKey, shown)) return;
    setStoredRecovery(readStoredRecovery(settings.draftKey, settings.projectRecovery));
  });

  const applyRecovery = useStableCallback((comparedSource: string) => {
    if (recovery?.source == null) return false;
    if (!isRecoveryStored(settings.draftKey, recovery)) {
      settleRecovery(recovery, false);
      return false;
    }
    const singleFile = settings.singleFileDocument !== false;
    if (!canApplyRecovery(recovery, comparedSource, { source: settings.source, singleFile }))
      return false;
    if (session.current().source !== comparedSource) return false;
    const edit = latexRecoveryEdit(activeProjection, comparedSource, recovery.source);
    if (!latexSourceEditKeepsLocks(activeProjection, edit)) {
      setNotice(gt`This edit is unavailable in Visual. Edit this part in Source.`);
      return false;
    }
    if (!commitHostEdit(edit)) return false;
    const resolved = journalAppliedRecovery(
      settings.draftKey,
      { ...recovery, source: recovery.source },
      { source: comparedSource, revision: settings.fileRevision },
    );
    settleRecovery(recovery, resolved);
    return true;
  });

  const retryJournalImport = useStableCallback(() => {
    if (journalSettling.current || !journalOffer) return;
    journalSettling.current = true;
    const offered = journalOffer.recovery.identity;
    void prepareVisualTypingRecovery(settings.draftKey).then(
      (next) => {
        if (next?.recovery.identity === offered) journalSettling.current = false;
        else onJournalResolved?.();
      },
      () => onJournalResolved?.(),
    );
  });

  const discardRecovery = useStableCallback(() => {
    if (!recovery) return;
    if (journalOffer?.recovery === recovery) {
      if (journalSettling.current) return;
      journalSettling.current = true;
      void journalOffer.discard().then(
        () => onJournalResolved?.(),
        () => onJournalResolved?.(),
      );
      return;
    }
    const held = heldIdentity(settings.draftKey, recovery);
    if (held) {
      const key = settings.draftKey;
      void discardHeldKey(key, recovery).then((done) => {
        settleRecovery(recovery, done);
      });
      return;
    }
    const removed = removeRecovery(settings.draftKey, recovery);
    settleRecovery(recovery, removed);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- surface storage errors and detached held input in Ink's recovery bar
  useEffect(() => {
    const failed = (event: Event) => {
      const key: unknown = (event as CustomEvent).detail;
      if (
        typeof key === "string" &&
        (key === settings.draftKey || key.startsWith(`${settings.draftKey}:`))
      ) {
        setNotice(gt`Recovery copy unavailable. Keep this document open until it saves.`);
      }
    };
    const detached = (event: Event) => {
      const { key, held } = (event as CustomEvent<{ key: string; held: LatexVisualRecovery }>)
        .detail;
      if (key === settings.draftKey) setStoredRecovery((shown) => shown ?? held);
    };
    window.addEventListener("scient-latex-recovery-error", failed);
    window.addEventListener("scient-latex-held-input", detached);
    return () => {
      window.removeEventListener("scient-latex-recovery-error", failed);
      window.removeEventListener("scient-latex-held-input", detached);
    };
  }, [settings.draftKey, gt, setNotice]);

  return {
    failure,
    setRefreshError,
    bindingRef,
    session,
    activeProjection,
    readOnly,
    typingLocked,
    canOpen,
    readSelectedText,
    commitHostEdit,
    reveal,
    recovery,
    applyRecovery,
    discardRecovery,
    retryJournalImport,
    write,
    read,
    identityRef,
    setActiveView,
    setStoredRecovery,
  };
}

// A composition can start while a worker is preparing the next projection.
// Leave the current input mounted until it commits or the user resolves it.
export function whenInkClean(view: InkBinding["current"], apply: () => void) {
  if (!view || view.state() === "clean") {
    apply();
    return;
  }
  const unsubscribe = view.subscribe(() => {
    if (view.state() !== "clean") return;
    unsubscribe();
    apply();
  });
  return unsubscribe;
}

// Run after the viewport has mounted so adoption can inspect pending edits.
export function useInkSourceSync(
  { settings, onUnavailable }: InkDocumentOptions,
  doc: ReturnType<typeof useInkDocument>,
) {
  const {
    bindingRef,
    session,
    canOpen,
    write,
    read,
    reveal,
    identityRef,
    setActiveView,
    setStoredRecovery,
    failure,
    setRefreshError,
    typingLocked,
  } = doc;
  // The viewport locks the page with the tools. Runs after it in every commit, a remount included.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep typing open in Ink where only the tools are off
  useLayoutEffect(() => {
    bindingRef.current?.setReadOnly(typingLocked);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- adopt compatible Source edits in place, or reproject cleanly into a fresh Ink session
  useLayoutEffect(() => {
    if (!canOpen) {
      onUnavailable();
      return;
    }
    if (failure && !failure.retrying) return;
    if (settings.sourceSnapshot.id !== session.current().id) {
      if (
        bindingRef.current?.state() === "clean" &&
        session.adopt(settings.sourceSnapshot, identityRef.current, settings.sourceOwner)
      ) {
        identityRef.current = settings.sourceOwner;
        session.retain(settings.sourceOwner);
        return;
      }
      let cancelled = false;
      const snapshot = settings.sourceSnapshot;
      let stopWaiting: (() => void) | undefined;
      const applyProjection = (nextProjection: LatexVisualDocument | null) => {
        if (cancelled) return;
        stopWaiting = whenInkClean(bindingRef.current, () => {
          if (cancelled) return;
          if (!nextProjection) {
            setRefreshError({ id: snapshot.id, retrying: false });
            return;
          }
          // A full projection may arrive after composition ends. Only the
          // original Source writer's receipt can extend this history.
          if (
            session.adoptSource(snapshot, identityRef.current, settings.sourceOwner, nextProjection)
          ) {
            identityRef.current = settings.sourceOwner;
            session.retain(settings.sourceOwner);
            setRefreshError(null);
            setActiveView({ projection: nextProjection, session });
            return;
          }
          const nextSession = createInkSession(nextProjection, snapshot, {
            write,
            projectSelection: !!settings.projectRecovery,
            history: settings.sourceSession,
            identity: settings.sourceOwner,
            read: settings.readLiveProject ? read : undefined,
            reveal,
          });
          if (nextSession.canOpen) {
            identityRef.current = settings.sourceOwner;
            setRefreshError(null);
            setActiveView({ projection: nextProjection, session: nextSession });
            setStoredRecovery(readStoredRecovery(settings.draftKey, settings.projectRecovery));
          } else {
            setRefreshError({ id: snapshot.id, retrying: false });
          }
        });
      };
      const useWorker =
        typeof Worker !== "undefined" &&
        Math.max(snapshot.source.length, snapshot.setupSource.length) >= WORKER_REPROJECT_MIN_CHARS;
      if (useWorker) {
        const cancelJob = processVisualDocument(
          { kind: "project", source: snapshot.source, setupSource: snapshot.setupSource },
          (output) => {
            if (cancelled) return;
            // Keep the last readable view on worker failure. Retry only on request.
            applyProjection(output?.kind === "project" ? output.projection : null);
          },
          { keepWorkerOnCancel: true },
        );
        return () => {
          cancelled = true;
          stopWaiting?.();
          cancelJob();
        };
      }
      queueMicrotask(() => {
        if (cancelled) return;
        applyProjection(compileScientex(snapshot.source, 0, snapshot.setupSource));
      });
      return () => {
        cancelled = true;
        stopWaiting?.();
      };
    }
    if (!session.valid()) {
      onUnavailable();
      return;
    }
    identityRef.current = settings.sourceOwner;
    session.retain(settings.sourceOwner);
  }, [
    bindingRef,
    identityRef,
    setActiveView,
    setStoredRecovery,
    failure,
    setRefreshError,
    settings.sourceOwner,
    settings.sourceSnapshot,
    settings.sourceSession,
    settings.readLiveProject,
    settings.draftKey,
    settings.projectRecovery,
    canOpen,
    session,
    write,
    read,
    reveal,
    onUnavailable,
  ]);
}
export type InkBinding = ReturnType<typeof useInkDocument>["bindingRef"];
