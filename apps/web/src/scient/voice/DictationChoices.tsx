import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useRef } from "react";

import type { useVoiceModels } from "../../components/settings/VoiceSettingsPanel";
import { SettingsRow, scrollToSettingsTarget } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { useClientSettings } from "../../hooks/useSettings";
import { andFinally } from "../../lib/compilerSafe";
import { useAppleSpeechLocales } from "../../speech/appleSpeech";
import { APPLE_SPEECH_LABEL } from "../../speech/useEnvironmentSpeechInput";
import { TranscriptionSelect } from "./TranscriptionSelect";
import type { ChatGptDictation } from "./chatGptDictation";
import { useCloudRecordingChoices } from "./cloudDictation";
import { chooseDictationEngine, useDictationEngine } from "./dictationEngine";

// Not an engine: it takes the person to the page's Speech models.
const DOWNLOAD_LOCAL_MODEL = "local-download";
export const SPEECH_MODELS_SECTION_ID = "voice-models";
export const CLOUD_ENGINES_SECTION_ID = "voice-cloud";

export function DictationChoices({
  catalog,
  chatGpt,
  environmentId,
  pending,
  onPendingChange,
}: {
  readonly catalog: ReturnType<typeof useVoiceModels>;
  readonly chatGpt: ChatGptDictation;
  readonly environmentId: EnvironmentId;
  readonly pending: boolean;
  readonly onPendingChange: (pending: boolean) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const engine = useDictationEngine();
  const appleSpeechAvailable = useAppleSpeechLocales().length > 0;
  // The download entry moves focus to Speech models; closing the menu keeps it there.
  const focusTargetRef = useRef<HTMLElement | null>(null);
  const localModel = useClientSettings((settings) => settings.voiceCatalogModelId);
  const cloud = useClientSettings((settings) => settings.voiceCloudSelection);
  const { choices, choose, loading: cloudLoading } = useCloudRecordingChoices(environmentId);
  const chatGptReady = chatGpt.transcriber !== null;
  const localModels = catalog.models.filter((model) => model.state === "installed");
  // Without an installed model, this computer's own dictation would not be listed at all.
  const offerLocalDownload =
    catalog.status?.supported === true && catalog.models.length > 0 && localModels.length === 0;
  const cloudEngines = choices.filter((choice) => !choice.reconnect && !choice.needsModel);
  const value =
    engine === "local"
      ? `local:${localModel ?? ""}`
      : engine === "cloud"
        ? `cloud:${cloud?.environmentId === environmentId ? cloud.engineId : ""}`
        : engine;
  const options: { value: string; label: string; disabled?: boolean }[] = [
    { value: "auto", label: gt`Automatic` },
    {
      value: "chatgpt",
      label: chatGptReady
        ? "ChatGPT"
        : chatGpt.connection.signInNeeded
          ? gt`ChatGPT: sign in…`
          : gt`ChatGPT: set up…`,
    },
    ...localModels.map((model) => ({ value: `local:${model.id}`, label: model.name })),
    ...(offerLocalDownload
      ? [{ value: DOWNLOAD_LOCAL_MODEL, label: gt`This computer: download a model…` }]
      : []),
    ...(appleSpeechAvailable || engine === "apple"
      ? [{ value: "apple", label: APPLE_SPEECH_LABEL, disabled: !appleSpeechAvailable }]
      : []),
    ...cloudEngines.map((choice) => ({
      value: `cloud:${choice.id}`,
      label: `${choice.model} · ${choice.origin.replace(/^https?:\/\//u, "")}`,
    })),
    { value: "off", label: gt({ context: "dictation engine" })`Off` },
  ];
  const loading = engine === "local" ? catalog.loading : engine === "cloud" && cloudLoading;
  const missing = !options.some((option) => option.value === value);
  if (missing) {
    const label =
      engine === "local" && localModel === null
        ? gt`Local model`
        : loading
          ? gt`Loading…`
          : gt`Selected engine unavailable`;
    options.push({ value, label, disabled: true });
  }

  const selectEngine = (next: string) => {
    if (next === DOWNLOAD_LOCAL_MODEL) {
      if (scrollToSettingsTarget(SPEECH_MODELS_SECTION_ID))
        focusTargetRef.current = document.getElementById(SPEECH_MODELS_SECTION_ID);
      return;
    }
    if (next === "chatgpt" && !chatGptReady) {
      void navigate({ to: "/settings/providers" });
      return;
    }
    if (next === "auto" || next === "chatgpt" || next === "apple" || next === "off") {
      void chooseDictationEngine(next, next === "auto" ? { voiceCatalogModelId: null } : {});
      return;
    }
    const local = localModels.find((model) => `local:${model.id}` === next);
    if (local) {
      void chooseDictationEngine("local", { voiceCatalogModelId: local.id });
      return;
    }
    const choice = cloudEngines.find((engine) => `cloud:${engine.id}` === next);
    if (!choice || pending) return;
    onPendingChange(true);
    void andFinally(
      async () => {
        const result = await choose({
          environmentId,
          input: { id: choice.id, origin: choice.origin, model: choice.model },
        });
        if (result._tag !== "Success") {
          toastManager.add({
            type: "error",
            title: gt`Could not select this engine`,
            description: gt`Check its account in Accounts & secrets.`,
          });
          return;
        }
        await chooseDictationEngine("cloud", {
          voiceCloudSelection: { environmentId, engineId: choice.id },
        });
      },
      () => onPendingChange(false),
    );
  };

  // The one step that makes the chosen engine work again.
  const repair =
    engine === "chatgpt" && !chatGptReady ? (
      <Button size="sm" variant="outline" render={<Link to="/settings/providers" />}>
        {chatGpt.connection.signInNeeded ? <T>Sign in</T> : <T>Set up</T>}
      </Button>
    ) : missing &&
      !loading &&
      (engine === "cloud" || (engine === "local" && !offerLocalDownload)) ? (
      <Button
        size="sm"
        variant="outline"
        onClick={() =>
          scrollToSettingsTarget(
            engine === "cloud" ? CLOUD_ENGINES_SECTION_ID : SPEECH_MODELS_SECTION_ID,
          )
        }
      >
        {engine === "cloud" ? <T>Cloud engines</T> : <T>Speech models</T>}
      </Button>
    ) : null;

  return (
    <SettingsRow
      id="voice-transcription-destination"
      title={gt`Dictate with`}
      description={gt`Automatic uses a local model. ChatGPT and cloud engines send audio to their providers.`}
      descriptionSize="compact"
      control={
        <div className="flex w-full items-center gap-2 @min-[32rem]/settings-row:w-auto">
          {repair}
          <div className="min-w-0 flex-1 @min-[32rem]/settings-row:w-60 @min-[32rem]/settings-row:flex-none">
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
        </div>
      }
    />
  );
}
