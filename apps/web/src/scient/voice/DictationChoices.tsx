import {
  CLOUD_SPEECH_LABELS,
  type CloudSpeechProvider,
  type EnvironmentId,
} from "@t3tools/contracts";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { selectEnvironmentSpeechModel } from "@t3tools/client-runtime/voice-input";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { CloudVoiceConfiguration } from "../../components/settings/CloudVoiceConfiguration";
import type { useVoiceModels } from "../../components/settings/VoiceSettingsPanel";
import { SettingsRow, scrollToSettingsTarget } from "../../components/settings/settingsLayout";
import { toastManager } from "../../components/ui/toast";
import { andFinally } from "../../lib/compilerSafe";
import { useAppleSpeechLocales } from "../../speech/appleSpeech";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { APPLE_SPEECH_LABEL } from "../../speech/useEnvironmentSpeechInput";
import {
  chooseAudioDestination,
  resetAudioDestination,
  useAudioChoice,
} from "../../speech/voiceConsent";
import { useEnvironments } from "../../state/environments";
import { TranscriptionSelect } from "./TranscriptionSelect";
import { useCloudRecordingChoices } from "./cloudDictation";

// T3's cloud providers that Accounts engines do not already list.
const T3_CLOUD_PROVIDERS = ["elevenlabs", "openrouter"] as const satisfies CloudSpeechProvider[];
// Not a destination: it takes the person to the page's Speech models section.
const DOWNLOAD_LOCAL_MODEL = "local-download";

/** Where dictation goes: the same audio grant the microphone buttons read. */
export function DictationChoices({
  catalog,
  localPrepared,
  chatGptSignedIn,
  environmentId,
  pending,
  onPendingChange,
}: {
  readonly catalog: ReturnType<typeof useVoiceModels>;
  /** This computer's environment, whose installed models dictate locally. */
  readonly localPrepared: PreparedConnection | null;
  readonly chatGptSignedIn: boolean;
  readonly environmentId: EnvironmentId;
  readonly pending: boolean;
  readonly onPendingChange: (pending: boolean) => void;
}) {
  const gt = useGT();
  const choice = useAudioChoice();
  const { choices, choose, loading: cloudLoading } = useCloudRecordingChoices(environmentId);
  const appleSpeechAvailable = useAppleSpeechLocales().length > 0;
  const { environments } = useEnvironments();
  const [pendingCloud, setPendingCloud] = useState<CloudSpeechProvider | null>(null);
  // The download entry moves focus to Speech models; closing the menu keeps it there.
  const focusTargetRef = useRef<HTMLElement | null>(null);
  const environment = environments.find((item) => item.environmentId === environmentId);
  const t3Cloud =
    environment?.serverConfig?.environment.capabilities.cloudVoiceTranscription === true;
  const localModels = catalog.models.filter((model) => model.state === "installed");
  // Without an installed model, local dictation would not be listed at all.
  const offerLocalDownload =
    localPrepared !== null &&
    catalog.status?.supported === true &&
    catalog.models.length > 0 &&
    localModels.length === 0;
  const localModelId = catalog.status?.supported ? catalog.status.modelId : null;
  const cloudEngines = choices.filter((engine) => !engine.reconnect && !engine.needsModel);
  const destination = choice === null || choice === "off" ? null : choice.destination;
  const value =
    choice === null
      ? "auto"
      : choice === "off" || !destination
        ? "off"
        : destination.kind === "chatgpt"
          ? "chatgpt"
          : destination.kind === "engine"
            ? `cloud:${destination.engineId}`
            : destination.kind === "device"
              ? "device"
              : destination.kind === "cloud"
                ? `t3:${destination.provider}`
                : destination.environmentId === localPrepared?.environmentId
                  ? `local:${localModelId ?? ""}`
                  : `environment:${destination.environmentId}`;
  const options: { value: string; label: string; disabled?: boolean }[] = [
    { value: "auto", label: gt`Automatic` },
    {
      value: "chatgpt",
      label: chatGptSignedIn ? "ChatGPT" : gt`ChatGPT (sign-in required)`,
      disabled: !chatGptSignedIn,
    },
    ...localModels.map((model) => ({ value: `local:${model.id}`, label: model.name })),
    ...(offerLocalDownload
      ? [{ value: DOWNLOAD_LOCAL_MODEL, label: gt`This computer: download a model…` }]
      : []),
    ...(appleSpeechAvailable || value === "device"
      ? [{ value: "device", label: APPLE_SPEECH_LABEL, disabled: !appleSpeechAvailable }]
      : []),
    ...cloudEngines.map((engine) => ({
      value: `cloud:${engine.id}`,
      label: `${engine.model} · ${engine.origin.replace(/^https?:\/\//u, "")}`,
    })),
    ...(t3Cloud
      ? T3_CLOUD_PROVIDERS.map((provider) => ({
          value: `t3:${provider}`,
          label: CLOUD_SPEECH_LABELS[provider],
        }))
      : []),
    { value: "off", label: gt({ context: "dictation engine" })`Off` },
  ];
  if (!options.some((option) => option.value === value)) {
    const loading = value.startsWith("local:")
      ? catalog.loading
      : value.startsWith("cloud:") && cloudLoading;
    const label =
      value.startsWith("environment:") || value === "local:"
        ? gt`Local model`
        : loading
          ? gt`Loading…`
          : value.startsWith("t3:") && destination?.kind === "cloud"
            ? CLOUD_SPEECH_LABELS[destination.provider]
            : gt`Selected engine unavailable`;
    options.push({ value, label, disabled: true });
  }

  const selectEngine = (next: string) => {
    setPendingCloud(null);
    if (next === DOWNLOAD_LOCAL_MODEL) {
      if (scrollToSettingsTarget("voice-models"))
        focusTargetRef.current = document.getElementById("voice-models");
      return;
    }
    if (next === "auto") return resetAudioDestination();
    if (next === "off") return chooseAudioDestination(null);
    if (next === "chatgpt") return chooseAudioDestination({ kind: "chatgpt", environmentId });
    if (next === "device") return chooseAudioDestination({ kind: "device" });
    const provider = T3_CLOUD_PROVIDERS.find((item) => `t3:${item}` === next);
    if (provider) return setPendingCloud(provider);
    const local = localModels.find((model) => `local:${model.id}` === next);
    if (local && localPrepared) {
      if (pending) return;
      onPendingChange(true);
      // The catalog reports a failure and reads the environment's model again afterwards.
      void andFinally(
        () =>
          catalog.run(gt`Could not select the model`, async () => {
            await runEnvironmentSpeech(selectEnvironmentSpeechModel(localPrepared, local.id));
            chooseAudioDestination({
              kind: "environment",
              environmentId: localPrepared.environmentId,
            });
          }),
        () => onPendingChange(false),
      );
      return;
    }
    const engine = cloudEngines.find((item) => `cloud:${item.id}` === next);
    if (!engine || pending) return;
    onPendingChange(true);
    void andFinally(
      async () => {
        const result = await choose({
          environmentId,
          input: { id: engine.id, origin: engine.origin, model: engine.model },
        });
        if (result._tag !== "Success") {
          toastManager.add({
            type: "error",
            title: gt`Could not select this engine`,
            description: gt`Check its account in Accounts & secrets.`,
          });
          return;
        }
        chooseAudioDestination({ kind: "engine", environmentId, engineId: engine.id });
      },
      () => onPendingChange(false),
    );
  };

  return (
    <>
      <SettingsRow
        id="voice-transcription-destination"
        title={gt`Dictate with`}
        description={gt`Automatic chooses on the first dictation. ChatGPT and cloud engines send audio to their providers.`}
        descriptionSize="compact"
        control={
          <div className="w-full @min-[32rem]/settings-row:w-60">
            <TranscriptionSelect
              label={gt`Dictate with`}
              value={value}
              options={options}
              disabled={pending}
              onChange={selectEngine}
              width="fluid"
              finalFocus={() => {
                const target = focusTargetRef.current;
                focusTargetRef.current = null;
                return target ?? true;
              }}
            />
          </div>
        }
      />
      {pendingCloud && environment ? (
        <CloudVoiceConfiguration
          key={pendingCloud}
          provider={pendingCloud}
          environment={environment}
          active={destination?.kind === "cloud" && destination.provider === pendingCloud}
          close={() => setPendingCloud(null)}
        />
      ) : null}
    </>
  );
}
