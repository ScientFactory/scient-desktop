// SCIENT-OWNED: Scient's dictation destinations beside T3's environment, cloud and device ones.
// They live in T3's audio grant, so one choice drives every dictated field and the grant still
// binds each recording to the act of consent that chose it.
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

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
