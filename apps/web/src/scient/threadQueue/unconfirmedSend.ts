import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { createElement } from "react";
import { type M, msg } from "gt-react";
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

export function restoredSubmission(draft: ComposerThreadDraftState | null, target: string) {
  const original = draft?.unconfirmedSend;
  return original?.target === target ? original : undefined;
}

// Restored drafts outlive the toast and the window that issued the command.
export function watchRestoredSubmission(ref: ScopedThreadRef, id: MessageId, clear: () => void) {
  const inspect = () => {
    if (pending.has(keyOf(ref, id)) || !readStreamedAdmission(ref, id)) return;
    if (useComposerDraftStore.getState().getComposerDraft(ref)?.unconfirmedSend?.messageId !== id)
      return;
    retire(ref, id);
    clear();
  };
  const stop = appAtomRegistry.subscribe(environmentThreadDetails.threadAtom(ref), inspect);
  inspect();
  return stop;
}

function retire(ref: ScopedThreadRef, id: MessageId) {
  try {
    acknowledgeQueueSubmission(composerTargetKey(ref), id);
  } catch {
    // A retained id can only replay the committed command.
  }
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
  restored,
  detail,
  clearRestored,
}: {
  ref: ScopedThreadRef;
  messageId: MessageId;
  m: M;
  recover: (() => boolean) | undefined;
  accepted: (releaseAttachments: boolean) => void;
  restored: boolean;
  detail: string | undefined;
  clearRestored: () => boolean;
}) {
  const key = keyOf(ref, messageId);
  closeUnconfirmedSend(ref, messageId);
  let recovered = restored;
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
    retire(ref, messageId);
    // A newer draft may still own the restored attachments.
    const canRelease =
      !recovered ||
      (useComposerDraftStore.getState().getComposerDraft(ref)?.unconfirmedSend?.messageId ===
        messageId &&
        clearRestored());
    accepted(canRelease);
    return true;
  };
  const description = (restoredDraft: boolean) => {
    const explanation = restoredDraft
      ? m(msg("Draft restored. If the host confirms delivery, the unchanged draft will clear."))
      : m(
          msg(
            "The host may have received your message. Check the conversation and queue before sending again.",
          ),
        );
    // Keep the host's original diagnostic distinct from the local recovery advice,
    // including when the two use different writing directions.
    return detail
      ? [createElement("bdi", { key: "reason" }, detail), " ", explanation]
      : explanation;
  };
  const toastId = toastManager.add({
    ...stackedThreadToast({
      type: "warning",
      title: m(msg("Delivery unconfirmed")),
      description: description(recovered),
      timeout: 0,
      data: { threadRef: ref, ...(detail ? { copyText: detail } : {}) },
      ...(recover && !recovered
        ? {
            actionProps: {
              children: m(msg("Restore draft")),
              onClick: () => {
                if (inspect() || recovered) return;
                if (recover()) {
                  recovered = true;
                  toastManager.update(toastId, {
                    actionProps: { children: null },
                    description: description(true),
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
