// SCIENT-OWNED: Esc in a composer whose dictation failed dismisses it, as the pill's × does, so what
// it heard stays in the draft. A menu, suggestion or held send that took the key keeps it, and an
// open layer or the thread's find closes first, as they do before Esc stops a turn.

import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";

import { ESCAPE_LAYER_SELECTOR } from "../../components/chat/composerFocusRedirect";
import { threadFindStoreOf } from "../../components/chat/threadFindStore";

type EscapeOwner = {
  readonly querySelector: (selectors: string) => Element | null;
  readonly defaultView: Window | null;
};

type EscapeEvent = {
  readonly key: string;
  readonly defaultPrevented: boolean;
  readonly nativeEvent: { readonly isComposing: boolean };
  readonly currentTarget: { readonly ownerDocument: EscapeOwner };
  readonly preventDefault: () => void;
};

/** Whether Esc closes an open layer or this thread's find before it reaches the composer's dictation. */
function escapeClosesAnotherLayer(owner: EscapeOwner, threadKey: string): boolean {
  if (owner.querySelector(ESCAPE_LAYER_SELECTOR) !== null) return true;
  const view = owner.defaultView;
  return view !== null && threadFindStoreOf(view).getState().threadKey === threadKey;
}

/** Dismisses this composer's failed dictation on Esc; true when it took the key. */
export function dismissDictationErrorOnEscape(
  event: EscapeEvent,
  speech: { readonly state: VoiceInputState; readonly cancel: () => void },
  /** The composer's thread, whose find takes Esc first while it is open. */
  threadKey: string,
): boolean {
  if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing)
    return false;
  if (speech.state.phase !== "error") return false;
  if (escapeClosesAnotherLayer(event.currentTarget.ownerDocument, threadKey)) return false;
  event.preventDefault();
  speech.cancel();
  return true;
}
