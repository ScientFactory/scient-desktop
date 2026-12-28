import type { ClientSettings, RecordingEngineSelection } from "@t3tools/contracts/settings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { readEnvironmentSettings } from "../../hooks/useSettings";
import { readAudioChoice } from "../../speech/voiceConsent";
import { readEnvironmentProviders } from "../../state/environments";
import { resolveChatGptConnection } from "./chatGptDictation";

/** Stop and Retry use the current preference. Migration settings can still name an old account. */
export function dictationRecordingEngine(
  settings: Pick<ClientSettings, "voiceChatGptInstanceId">,
  environmentId: EnvironmentId | null,
): RecordingEngineSelection | undefined {
  const choice = readAudioChoice();
  if (!choice || choice === "off" || !environmentId) return undefined;
  const { destination } = choice;
  if (destination.kind === "device" || destination.environmentId !== environmentId)
    return undefined;

  switch (destination.kind) {
    case "engine":
      return { kind: "cloud", engineId: destination.engineId };
    case "environment": {
      const { speechModelId } = readEnvironmentSettings(environmentId);
      return speechModelId ? { kind: "local", modelId: speechModelId } : undefined;
    }
    case "chatgpt": {
      const instanceId =
        settings.voiceChatGptInstanceId ??
        resolveChatGptConnection(readEnvironmentProviders(environmentId) ?? []).selected
          ?.instanceId;
      return instanceId ? { kind: "chatgpt", instanceId } : undefined;
    }
    case "cloud":
      // Provider-only destinations have no Accounts engine ID for Sessions.
      return undefined;
  }
}
