import type { ClientSettings, RecordingEngineSelection } from "@t3tools/contracts/settings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

/** The dictation engine as a recording engine, tried when no recording engine was chosen. */
export function dictationRecordingEngine(
  settings: Pick<
    ClientSettings,
    | "voiceDictationEngine"
    | "voiceCatalogModelId"
    | "voiceCloudSelection"
    | "voiceChatGptInstanceId"
  >,
  environmentId: EnvironmentId | null,
): RecordingEngineSelection | undefined {
  switch (settings.voiceDictationEngine) {
    case "local":
      return settings.voiceCatalogModelId
        ? { kind: "local", modelId: settings.voiceCatalogModelId }
        : undefined;
    case "cloud":
      return settings.voiceCloudSelection &&
        settings.voiceCloudSelection.environmentId === environmentId
        ? { kind: "cloud", engineId: settings.voiceCloudSelection.engineId }
        : undefined;
    case "chatgpt":
      return settings.voiceChatGptInstanceId
        ? { kind: "chatgpt", instanceId: settings.voiceChatGptInstanceId }
        : undefined;
    default:
      return undefined;
  }
}
