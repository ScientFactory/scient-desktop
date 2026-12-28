import type { RecordingEngineSelection, ServerSettings } from "@t3tools/contracts/settings";

export function recordingEngineForLanguage(
  defaults: ServerSettings["recordingDefaults"],
  language: string,
): RecordingEngineSelection | undefined {
  const legacyModel = defaults?.models[language];
  return (
    defaults?.engines?.[language] ??
    (legacyModel ? { kind: "local", modelId: legacyModel } : undefined)
  );
}
