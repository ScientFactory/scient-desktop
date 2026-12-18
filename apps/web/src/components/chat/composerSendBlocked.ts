import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { stackedThreadToast, toastManager } from "../ui/toast";

// One slot: pressing Enter again refreshes the notice instead of stacking copies of it.
const COMPOSER_SEND_BLOCKED_TOAST_ID = "composer-send-blocked";

/**
 * A send the composer cannot start yet says why, so Enter is never a silent no-op.
 * The draft stays in the composer; `reason` is the text the disabled send button shows.
 */
export function notifyComposerSendBlocked(reason: string, resolve: MessageResolver): void {
  toastManager.add({
    ...stackedThreadToast({
      type: "info",
      title: resolve(msg("Can't send yet")),
      description: reason,
    }),
    id: COMPOSER_SEND_BLOCKED_TOAST_ID,
  });
}

/**
 * Whether Enter would submit if the send were not blocked, so a blocked Enter only speaks up
 * when it had something to do. A pending question submits on its last step once answered and
 * advances on earlier steps only when they allow it; any other draft submits when it has a message.
 */
export function composerEnterWouldSubmit(input: {
  readonly hasMessageToSend: boolean;
  readonly pendingProgress: {
    readonly isLastQuestion: boolean;
    readonly canAdvance: boolean;
  } | null;
  readonly pendingAnswersResolved: boolean;
}): boolean {
  if (input.pendingProgress === null) return input.hasMessageToSend;
  return input.pendingProgress.isLastQuestion
    ? input.pendingAnswersResolved
    : input.pendingProgress.canAdvance;
}
