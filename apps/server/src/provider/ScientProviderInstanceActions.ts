/**
 * Scient's per-instance action lookups: connection, managed-runtime, skill and
 * plugin actions and voice transcript correction.
 */
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import type { ProviderInstanceRegistryShape } from "./ProviderInstanceRegistry.ts";
import type { ScientProviderInstance } from "./ScientProviderInstance.ts";

export function makeScientProviderInstanceActions(
  /** Instances currently attached as live snapshot sources; trails the instance registry. */
  liveSubsRef: Ref.Ref<ReadonlyMap<ProviderInstanceId, ScientProviderInstance>>,
  instanceRegistry: Pick<ProviderInstanceRegistryShape, "getInstance">,
) {
  /** Reads one field of the live instance, traced under the getter's name. */
  const liveField = <K extends keyof ScientProviderInstance>(spanName: string, key: K) =>
    Effect.fn(spanName)(function* (instanceId: ProviderInstanceId) {
      const instance = (yield* Ref.get(liveSubsRef)).get(instanceId);
      return instance?.[key];
    });

  // Plugin actions change provider configuration, so they come from the
  // instance registry's current generation, never the trailing live map.
  const getProviderPluginActionsForInstance = Effect.fn("getProviderPluginActionsForInstance")(
    function* (instanceId: ProviderInstanceId) {
      const instance = yield* instanceRegistry.getInstance(instanceId);
      return instance?.pluginActions;
    },
  );

  return {
    getProviderConnectionActionsForInstance: liveField(
      "getProviderConnectionActionsForInstance",
      "connectionActions",
    ),
    getProviderManagedRuntimeActionsForInstance: liveField(
      "getProviderManagedRuntimeActionsForInstance",
      "managedRuntimeActions",
    ),
    getProviderSkillActionsForInstance: liveField(
      "getProviderSkillActionsForInstance",
      "skillActions",
    ),
    getProviderPluginActionsForInstance,
    getVoiceTranscriptCorrectionForInstance: liveField(
      "getVoiceTranscriptCorrectionForInstance",
      "voiceTranscriptCorrection",
    ),
  };
}
