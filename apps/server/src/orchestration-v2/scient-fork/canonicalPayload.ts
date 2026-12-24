import {
  OrchestrationV2ProviderThreadJson,
  OrchestrationV2SubagentJson,
  OrchestrationV2TurnItemJson,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/**
 * A projection row written from an event as the caller built it omits fields the codec fills in
 * on decode, while a read-back copy carries them. Re-encoding the stored row through the same
 * codec gives the form `writeIf…Unchanged` compares. An unreadable row matches nothing.
 */
const canonical = <T, E>(schema: Schema.Codec<T, E>) => {
  const codec = Schema.fromJsonString(schema);
  const decode = Schema.decodeUnknownEffect(codec);
  const encode = Schema.encodeEffect(codec);
  return (json: string): Effect.Effect<string | null> =>
    decode(json).pipe(
      Effect.flatMap((value) => encode(value)),
      Effect.orElseSucceed(() => null),
    );
};

export const canonicalProviderThreadPayload = canonical(OrchestrationV2ProviderThreadJson);
export const canonicalTurnItemPayload = canonical(OrchestrationV2TurnItemJson);
export const canonicalSubagentPayload = canonical(OrchestrationV2SubagentJson);
