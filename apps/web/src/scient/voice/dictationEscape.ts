// SCIENT-OWNED: Esc in a composer whose dictation failed dismisses it, as the pill's × does, so what
// it heard stays in the draft. A menu, suggestion or held send that took the key first keeps it.

import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";

type EscapeEvent = {
  readonly key: string;
  readonly defaultPrevented: boolean;
  readonly nativeEvent: { readonly isComposing: boolean };
  readonly preventDefault: () => void;
};

/** Dismisses this composer's failed dictation on Esc; true when it took the key. */
export function dismissDictationErrorOnEscape(
  event: EscapeEvent,
  speech: { readonly state: VoiceInputState; readonly cancel: () => void },
): boolean {
  if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing)
    return false;
  if (speech.state.phase !== "error") return false;
  event.preventDefault();
  speech.cancel();
  return true;
}
