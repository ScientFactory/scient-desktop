import { useEffect, useState, useSyncExternalStore } from "react";
import type { MarkdownPersistenceLease } from "~/scient/markdownEditor/persistence/markdownPersistenceRegistry";
import { documentWasSaved } from "~/scient/markdownEditor/persistence/documentPublication";
import {
  checkpointVisualDraft,
  confirmVisualDraft,
  discardFileDraft,
  discardVisualDraft,
  flushVisualDraft,
} from "../scientTeX/visualDrafts";
import {
  isRecoveryStored,
  journalAppliedRecovery,
  readStartupRecovery,
  readStoredRecovery,
  removeRecovery,
  type LatexVisualRecovery,
} from "../scientTeX/visualRecovery";

const noCopy = () => false;
const noSubscription = () => () => {};

/** Accepted Source and Visual edits share the existing, explicitly applied recovery store. */
export function useLatexSourceRecovery(
  lease: MarkdownPersistenceLease | null,
  key: string,
  presentation = "source",
) {
  const [offered, setOffered] = useState<{
    key: string;
    recovery: LatexVisualRecovery | null;
  } | null>(null);
  const [storageFailed, setStorageFailed] = useState(false);
  const separateCopy = useSyncExternalStore(
    lease?.subscribe ?? noSubscription,
    lease?.hasBlockedDraft ?? noCopy,
  );
  const recovery = offered?.key === key ? offered.recovery : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the lease snapshot stream to checkpoint and confirm recovery drafts in the recovery store
  useEffect(() => {
    if (lease === null) return;
    let previous = lease.getSnapshot();
    // oxlint-disable-next-line react/set-state-in-effect -- Reading startup recovery parks stored drafts, which render must not do; the offer follows that read.
    setOffered({
      key,
      recovery: readStartupRecovery(key, { source: previous.draftSource }).recovery,
    });
    let ownDraft: { source: string; baseRevision: string } | null = null;
    const checkpoint = (previousSource: string) => {
      const snapshot = lease.getSnapshot();
      // Undo can return to the disk text while a different version is being
      // published. That undo is still an unsaved edit if the write lands.
      if (!snapshot.pending) return;
      if (
        snapshot.draftSource === snapshot.baselineSource &&
        (snapshot.publicationSource === null || snapshot.publicationSource === snapshot.draftSource)
      ) {
        // While a choice is open the lease stays pending: the undone draft is not kept until then.
        if (snapshot.conflict && ownDraft) {
          discardVisualDraft(key, ownDraft);
          ownDraft = null;
        }
        return;
      }
      ownDraft = { source: snapshot.draftSource, baseRevision: snapshot.baselineRevision };
      checkpointVisualDraft(
        key,
        ownDraft.source,
        ownDraft.baseRevision,
        undefined,
        snapshot.conflict ? undefined : { source: previousSource },
      );
    };
    checkpoint(previous.draftSource);
    const stop = lease.subscribe(() => {
      const next = lease.getSnapshot();
      const before = previous;
      previous = next;
      // "Use disk": also what Visual keeps for the project goes now, before Visual can offer it.
      if (
        before.conflict &&
        !next.conflict &&
        next.recoverySource === before.draftSource &&
        next.draftSource === next.baselineSource
      ) {
        const { environmentId, cwd, relativePath } = lease.target;
        discardFileDraft(
          `${environmentId}\0${cwd}\0project-visual:`,
          relativePath,
          before.draftSource,
          next.baselineRevision,
        );
      }
      if (documentWasSaved(before, next)) {
        confirmVisualDraft(key, next.baselineSource);
        if (ownDraft?.source === next.baselineSource) ownDraft = null;
        if (!next.pending) setStorageFailed(false);
      }
      if (next.pending && next.draftSource !== before.draftSource) checkpoint(before.draftSource);
      else if (!next.pending && ownDraft !== null) {
        // Acknowledgement, undo to disk, or an explicit choice of disk retires
        // only the accepted draft observed by this subscriber.
        discardVisualDraft(key, ownDraft);
        ownDraft = null;
      }
    });
    const failed = (event: Event) => {
      if ((event as CustomEvent<string>).detail === key) setStorageFailed(true);
    };
    const flush = () => {
      flushVisualDraft(key);
    };
    window.addEventListener("scient-latex-recovery-error", failed);
    window.addEventListener("pagehide", flush);
    return () => {
      stop();
      flush();
      window.removeEventListener("scient-latex-recovery-error", failed);
      window.removeEventListener("pagehide", flush);
    };
  }, [key, lease]);

  // Visual can resolve the same offered record while Source is hidden.
  // Refresh parked records on view changes, without parking the live draft.
  const [shownPresentation, setShownPresentation] = useState(presentation);
  if (shownPresentation !== presentation) {
    setShownPresentation(presentation);
    setOffered((shown) => {
      if (shown?.key !== key) return shown;
      if (shown.recovery && !shown.recovery.parked && isRecoveryStored(key, shown.recovery))
        return shown;
      const next = readStoredRecovery(key);
      return next?.identity === shown.recovery?.identity ? shown : { key, recovery: next };
    });
  }

  const settle = (shown: LatexVisualRecovery, resolved: boolean) => {
    if (!resolved && isRecoveryStored(key, shown)) return;
    const current = lease?.getSnapshot();
    setOffered({
      key,
      recovery: current
        ? readStartupRecovery(key, { source: current.draftSource }).recovery
        : readStoredRecovery(key),
    });
  };
  return {
    recovery,
    storageFailed: storageFailed && !separateCopy,
    blocked: recovery !== null && !recovery.parked,
    apply: (comparedSource: string) => {
      if (lease === null || recovery?.source == null) return false;
      if (!isRecoveryStored(key, recovery)) {
        settle(recovery, false);
        return false;
      }
      const before = lease.getSnapshot();
      if (
        before.draftSource !== comparedSource ||
        !lease.change(recovery.source, before.editVersion)
      )
        return false;
      const resolved = journalAppliedRecovery(
        key,
        { ...recovery, source: recovery.source },
        {
          source: before.draftSource,
          revision: before.baselineRevision,
        },
      );
      settle(recovery, resolved);
      return true;
    },
    discard: () => {
      if (recovery !== null) settle(recovery, removeRecovery(key, recovery));
    },
  };
}
