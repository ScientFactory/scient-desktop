import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type M, msg } from "gt-react";
import type { ComposerDispatchMode } from "@t3tools/client-runtime/state/composer-dispatch";
import {
  type ComposerThreadDraftState,
  composerTargetKey,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readThreadProjection } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { environmentThreadDetails } from "../../state/threads";
import { acknowledgeQueueSubmission } from "./submission";

export function readStreamedAdmission(ref: ScopedThreadRef, messageId: MessageId) {
  const projection = readThreadProjection(ref)?.projection;
  if (!projection) return null;
  // A queued message has a run before it has a turn item. A steer can join an existing run.
  const run = projection.runs.find((candidate) => candidate.userMessageId === messageId);
  if (run) return { queued: run.status === "queued" };
  if (
    projection.messages.some((message) => message.role === "user" && message.id === messageId) ||
    projection.turnItems.some(
      (item) => item.type === "user_message" && item.messageId === messageId,
    )
  ) {
    return { queued: false };
  }
  return null;
}

// Only the exact snapshot returned by Restore belongs to this retry. Even editing back
// to the same text creates another draft. A running turn may end before the user retries.
const restored = new WeakMap<
  ComposerThreadDraftState,
  { target: string; messageId: MessageId; delivery: ComposerDispatchMode }
>();
export function restoredSubmission(draft: ComposerThreadDraftState | null, target: string) {
  const original = draft && restored.get(draft);
  return original?.target === target ? original : undefined;
}

// A retry can settle before the delayed stream. Retire only its own recovery action.
const pending = new Map<string, () => void>();
const keyOf = (ref: ScopedThreadRef, id: MessageId) =>
  JSON.stringify([ref.environmentId, ref.threadId, id]);

export function closeUnconfirmedSend(ref: ScopedThreadRef, id: MessageId) {
  pending.get(keyOf(ref, id))?.();
}

/** The original draft stays recoverable until the user takes it back or the host shows it.
 * Restoring never sends. It leaves the identity journaled for a deliberate retry. */
export function showUnconfirmedSend({
  ref,
  messageId,
  m,
  recover,
  accepted,
  delivery,
  clearRestored,
}: {
  ref: ScopedThreadRef;
  messageId: MessageId;
  m: M;
  recover: (() => boolean) | undefined;
  accepted: (releaseAttachments: boolean) => void;
  delivery: ComposerDispatchMode;
  clearRestored: () => boolean;
}) {
  const key = keyOf(ref, messageId);
  closeUnconfirmedSend(ref, messageId);
  let recovered: ComposerThreadDraftState | null = null;
  const stop = () => {
    if (pending.get(key) !== close) return;
    pending.delete(key);
    unsubscribeThread();
    unsubscribeEnvironments();
  };
  const close = () => {
    stop();
    toastManager.close(toastId);
  };
  const inspect = () => {
    if (pending.get(key) !== close) return true;
    if (!appAtomRegistry.get(environmentPresentations.presentationsAtom).has(ref.environmentId)) {
      close();
      return true;
    }
    if (!readStreamedAdmission(ref, messageId)) return false;
    close();
    try {
      acknowledgeQueueSubmission(composerTargetKey(ref), messageId);
    } catch {
      // A retained id can only replay the committed command.
    }
    // A newer draft may still own the restored attachments.
    const canRelease =
      !recovered ||
      (useComposerDraftStore.getState().getComposerDraft(ref) === recovered && clearRestored());
    accepted(canRelease);
    return true;
  };
  const toastId = toastManager.add({
    ...stackedThreadToast({
      type: "warning",
      title: m(msg("Delivery unconfirmed")),
      description: m(
        msg(
          "The host may have received your message. Check the conversation and queue before sending again.",
        ),
      ),
      timeout: 0,
      data: { threadRef: ref },
      ...(recover
        ? {
            actionProps: {
              children: m(msg("Restore draft")),
              onClick: () => {
                if (inspect() || recovered) return;
                if (recover()) {
                  recovered = useComposerDraftStore.getState().getComposerDraft(ref);
                  if (recovered)
                    restored.set(recovered, {
                      target: composerTargetKey(ref),
                      messageId,
                      delivery,
                    });
                  toastManager.update(toastId, {
                    actionProps: { children: null },
                    description: m(
                      msg(
                        "Draft restored. If the host confirms delivery, the unchanged draft will clear.",
                      ),
                    ),
                  });
                } else
                  toastManager.update(toastId, {
                    description: m(
                      msg("Send, stash or clear that conversation's current draft first."),
                    ),
                  });
              },
            },
          }
        : {}),
    }),
    onRemove: stop,
  });
  const unsubscribeThread = appAtomRegistry.subscribe(
    environmentThreadDetails.threadAtom(ref),
    inspect,
  );
  const unsubscribeEnvironments = appAtomRegistry.subscribe(
    environmentPresentations.presentationsAtom,
    inspect,
  );
  pending.set(key, close);
  inspect();
}
