import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";

import {
  chooseAudioDestination,
  pendingCloudAudioChoice,
  resetAudioDestination,
} from "../../speech/voiceConsent";
import { dictationRecordingEngine } from "./dictationRecordingEngine";

const environmentId = EnvironmentId.make("primary");
const old = {
  ...DEFAULT_CLIENT_SETTINGS,
  voiceDictationEngine: "cloud" as const,
  voiceCloudSelection: { environmentId, engineId: "old" },
  voiceCatalogModelId: "old-local",
};

it("prefers only the active engine on this environment, even when the legacy setting disagrees", () => {
  using _choice = { [Symbol.dispose]: resetAudioDestination };
  chooseAudioDestination({ kind: "engine", environmentId, engineId: "current" });
  expect(dictationRecordingEngine(old, environmentId)).toEqual({
    kind: "cloud",
    engineId: "current",
  });
  expect(dictationRecordingEngine(old, EnvironmentId.make("other"))).toBeUndefined();
  expect(dictationRecordingEngine(old, null)).toBeUndefined();
  chooseAudioDestination({ kind: "environment", environmentId });
  expect(dictationRecordingEngine(old, environmentId)).toEqual({
    kind: "local",
    modelId: DEFAULT_SERVER_SETTINGS.speechModelId,
  });
  const instanceId = ProviderInstanceId.make("codex-pinned");
  chooseAudioDestination({ kind: "chatgpt", environmentId });
  expect(
    dictationRecordingEngine({ ...old, voiceChatGptInstanceId: instanceId }, environmentId),
  ).toEqual({ kind: "chatgpt", instanceId });
});

it("does not resurrect a cloud account after Off, Automatic or switching to on-device speech", () => {
  using _choice = { [Symbol.dispose]: resetAudioDestination };
  chooseAudioDestination(null);
  expect(dictationRecordingEngine(old, environmentId)).toBeUndefined();
  resetAudioDestination();
  expect(dictationRecordingEngine(old, environmentId)).toBeUndefined();
  chooseAudioDestination({ kind: "device" });
  expect(dictationRecordingEngine(old, environmentId)).toBeUndefined();
});

it("keeps the previous engine until a pending choice is acknowledged", () => {
  using _choice = { [Symbol.dispose]: resetAudioDestination };
  chooseAudioDestination({ kind: "engine", environmentId, engineId: "current" });
  const acknowledge = pendingCloudAudioChoice({ kind: "cloud", provider: "openai", environmentId });
  expect(dictationRecordingEngine(old, environmentId)).toEqual({
    kind: "cloud",
    engineId: "current",
  });
  acknowledge();
  expect(dictationRecordingEngine(old, environmentId)).toBeUndefined();
});
