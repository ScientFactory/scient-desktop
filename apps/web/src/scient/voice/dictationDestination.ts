// SCIENT-OWNED: Scient's dictation destinations beside T3's environment, cloud and device ones.
// They live in T3's audio grant, so one choice drives every dictated field and the grant still
// binds each recording to the act of consent that chose it.
import { EnvironmentId, type ProviderInstanceId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import type { ChatGptDictationTarget } from "./chatGptDictation";

export const ScientDictationDestination = Schema.Union([
  // ChatGPT through a provider's ChatGPT sign-in on this environment (Scient Agent or Codex).
  Schema.Struct({ kind: Schema.Literal("chatgpt"), environmentId: EnvironmentId }),
  // A cloud speech engine whose key is in Accounts on this environment.
  Schema.Struct({
    kind: Schema.Literal("engine"),
    environmentId: EnvironmentId,
    engineId: Schema.String,
  }),
]);
export type ScientDictationDestination = typeof ScientDictationDestination.Type;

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
