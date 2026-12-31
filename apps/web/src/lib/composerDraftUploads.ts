import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";

import { composerTargetKey, type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { forgetVoiceDraft } from "../scient/voice/voiceProcessing";
import { releaseDraftAttachments } from "./attachmentUploadQueue";

/** Releases what a deleted thread's draft holds outside the draft store. */
export function releaseComposerDraftUploads(target: ScopedThreadRef | DraftId): void {
  // SCIENT-FORK: its dictation, running or kept for a retry.
  forgetVoiceDraft(composerTargetKey(target));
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
      forgetVoiceDraft(draftKey);
      const draft = store.draftsByThreadKey[draftKey];
      releaseDraftAttachments(draft ? [...draft.images, ...draft.files] : []);
    }
  }
  for (const threadRef of projectThreadRefs) {
    forgetVoiceDraft(scopedThreadKey(threadRef));
    const draft = store.draftsByThreadKey[scopedThreadKey(threadRef)];
    if (draft) {
      releaseDraftAttachments([...draft.images, ...draft.files]);
    }
  }
}
