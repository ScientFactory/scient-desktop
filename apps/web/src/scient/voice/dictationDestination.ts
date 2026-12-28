// SCIENT-OWNED: what Scient's dictation destinations need in the web client. The destinations
// themselves (ChatGPT and Accounts engines) live in T3's audio grant, in client-runtime.
import type { ScientDictationDestination } from "@t3tools/client-runtime/voice-input";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import type { ChatGptDictationTarget } from "./chatGptDictation";

export type { ScientDictationDestination };

export function isScientDictationDestination(destination: {
  readonly kind: string;
}): destination is ScientDictationDestination {
  return destination.kind === "chatgpt" || destination.kind === "engine";
}

/** What a Scient destination needs from the draft that records, resolved while it is on screen. */
export type ScientDictationContext = {
  /** The ChatGPT connection that transcribes, or null while none is signed in. */
  readonly chatGptInstanceId: ProviderInstanceId | null;
  /** Why ChatGPT cannot transcribe while `chatGptInstanceId` is null. */
  readonly chatGptUnavailableMessage: string;
  /** While none is signed in: a sign-in still being checked, or a pinned connection that is gone. */
  readonly chatGptWait?: "pending" | "pin-missing" | null;
  /** The connection a dictation started now is for, signed in or not. */
  readonly chatGptTarget?: ChatGptDictationTarget;
};
