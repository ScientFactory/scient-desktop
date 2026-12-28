// SCIENT-OWNED: Esc in a composer whose dictation failed dismisses it, as the pill's × does, so what
// it heard stays in the draft. A menu, suggestion or held send that took the key keeps it, and an
// open layer that handles this Esc, or the thread's find, closes first, as before Esc stops a turn.

import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";

import { stashDrawerTakesEscape } from "../../components/chat/ComposerStashMenu";
import { ESCAPE_LAYER_SELECTOR } from "../../components/chat/composerFocusRedirect";
import { threadFindStoreOf } from "../../components/chat/threadFindStore";
import { isElementOfAnyWindow } from "../../lib/ownerWindow";

type EscapeEvent = {
  readonly key: string;
  readonly defaultPrevented: boolean;
  readonly nativeEvent: { readonly isComposing: boolean };
  /** The composer that heard the key. */
  readonly currentTarget: Element;
  /** What had the keyboard. */
  readonly target: EventTarget | null;
  readonly preventDefault: () => void;
};

/**
 * Whether `layer` closes on this Esc before the composer's dictation, as the dictation shortcut
 * decides: not a layer around the composer, nor one in an inert part of the window, nor a stash
 * drawer that does not handle this target.
 */
function layerTakesEscape(layer: Element, target: Element, composer: Element): boolean {
  return (
    !layer.contains(composer) &&
    !layer.closest("[inert]") &&
    (!layer.matches('[data-composer-stash-drawer="true"]') || stashDrawerTakesEscape(layer, target))
  );
}

/** Whether Esc closes an open layer or this thread's find before it reaches the composer's dictation. */
function escapeClosesAnotherLayer(event: EscapeEvent, threadKey: string): boolean {
  const composer = event.currentTarget;
  const target = isElementOfAnyWindow(event.target) ? event.target : composer;
  const owner = composer.ownerDocument;
  const layers = owner.querySelectorAll(ESCAPE_LAYER_SELECTOR);
  if ([...layers].some((layer) => layerTakesEscape(layer, target, composer))) return true;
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
  if (escapeClosesAnotherLayer(event, threadKey)) return false;
  event.preventDefault();
  speech.cancel();
  return true;
}
