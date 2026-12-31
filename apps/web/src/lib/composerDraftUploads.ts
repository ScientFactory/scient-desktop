import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";

import {
  composerTargetKey,
  DraftId,
  queuedRunEditThreadRef,
  useComposerDraftStore,
} from "../composerDraftStore";
import { forgetVoiceDrafts } from "../scient/voice/voiceProcessing";
import { releaseDraftAttachments } from "./attachmentUploadQueue";

// SCIENT-FORK:START — dictation still running or kept for a retry, also in edits of queued messages.
function forgetDictation(target: ScopedThreadRef | DraftId): void {
  const key = composerTargetKey(target);
  forgetVoiceDrafts((draftKey) => {
    const editedThread = queuedRunEditThreadRef(draftKey);
    return draftKey === key || (editedThread !== null && scopedThreadKey(editedThread) === key);
  });
}
// SCIENT-FORK:END

/** Releases what a deleted thread's draft holds outside the draft store. */
export function releaseComposerDraftUploads(target: ScopedThreadRef | DraftId): void {
  forgetDictation(target);
  const draft = useComposerDraftStore.getState().getComposerDraft(target);
  if (draft) {
    releaseDraftAttachments([...draft.images, ...draft.files]);
  }
}

export function releaseProjectDraftUploads(
  projectRef: ScopedProjectRef,
  projectThreadRefs: ReadonlyArray<ScopedThreadRef> = [],
): void {
  const store = useComposerDraftStore.getState();
  for (const [draftKey, session] of Object.entries(store.draftThreadsByThreadKey)) {
    if (
      session.environmentId === projectRef.environmentId &&
      session.projectId === projectRef.projectId
    ) {
      forgetDictation(DraftId.make(draftKey));
      const draft = store.draftsByThreadKey[draftKey];
      releaseDraftAttachments(draft ? [...draft.images, ...draft.files] : []);
    }
  }
  for (const threadRef of projectThreadRefs) {
    forgetDictation(threadRef);
    const draft = store.draftsByThreadKey[scopedThreadKey(threadRef)];
    if (draft) {
      releaseDraftAttachments([...draft.images, ...draft.files]);
    }
  }
}
