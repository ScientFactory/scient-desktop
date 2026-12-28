import { toastManager } from "../../components/ui/toast";
import { useCloudRecordingChoices } from "./cloudDictation";
import { useChatGptDictation } from "./chatGptDictation";
import { TranscriptionSelect } from "./TranscriptionSelect";
import { VoiceLanguagePicker } from "./VoiceLanguagePicker";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { DEFAULT_RECORDING_DEFAULTS } from "@t3tools/contracts/settings";
import { VOICE_TRANSCRIPTION_LANGUAGE_CODES } from "@t3tools/contracts/voice";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { useOptionalSettingsScope } from "../../components/settings/SettingsScopeContext";
import {
  useScopedSettings,
  useUpdateScopedSettings,
} from "../../components/settings/useScopedSettings";
import { CleanupModelRow, type useVoiceModels } from "../../components/settings/VoiceSettingsPanel";
import { Button } from "../../components/ui/button";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Switch } from "../../components/ui/switch";
import { ProjectRecordingStorage } from "../transcription/WordsPanel";
import {
  updateClientSettings,
  useClientSettings,
  useEnvironmentSettings,
  useUpdateEnvironmentSettings,
} from "../../hooks/useSettings";
import { listBrowserMicrophones, type BrowserMicrophone } from "../../speech/browserMicrophones";
import { useEnvironmentScope } from "../../state/session";
import {
  engineKey,
  transcribingChatGpt,
  useRecordingEngineGroups,
} from "../recordings/recordingEngines";

const selectClass = "max-w-full rounded border border-border bg-background p-2 text-sm";

/**
 * How sessions are recorded and transcribed, set once and used by Record, Add and Transcribe.
 * "Automatic" lets the session type choose: speakers for meetings and interviews.
 */
export function RecordingDefaultsSettings({
  prepared,
  catalog,
}: {
  prepared: PreparedConnection;
  catalog: ReturnType<typeof useVoiceModels>;
}) {
  const gt = useGT();
  const environmentId = prepared.environmentId;
  const defaults =
    useEnvironmentSettings(environmentId, (settings) => settings.recordingDefaults) ??
    DEFAULT_RECORDING_DEFAULTS;
  const update = useUpdateEnvironmentSettings(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const context = useOptionalSettingsScope();
  const { choices, choose } = useCloudRecordingChoices(environmentId);
  const { connection } = useChatGptDictation(environmentId);
  const language = defaults.language ?? "auto";
  const groups = useRecordingEngineGroups({
    chatgpt: transcribingChatGpt(connection.signedIn),
    local: catalog.models
      .filter(
        (model) =>
          model.state === "installed" &&
          (language === "auto"
            ? model.supportsLanguageDetection && model.languages.length > 1
            : model.languages.includes(language)),
      )
      .map((model) => ({ id: model.id, name: model.name })),
    cloud: choices
      .filter((choice) => !choice.reconnect && !choice.needsModel)
      .map((choice) => ({
        id: choice.id,
        model: choice.model,
        account:
          choice.origin && URL.canParse(choice.origin)
            ? new URL(choice.origin).host
            : (choice.provider ?? gt`Cloud`),
      })),
  });
  const options = groups.flatMap((group) => group.options);
  const saved = defaults.engines?.[language] ?? defaults.engines?.auto;
  const value = saved ? engineKey(saved) : "";
  const missing = Boolean(value) && !options.some((option) => option.key === value);
  const labels = { off: gt`Off`, quick: gt`Quick`, thorough: gt`Thorough` };
  // Only the speaker models this computer can run; a saved one it can't shows as Automatic.
  const speakerFinders = prepared.descriptor?.capabilities.speakerFinders ?? [];
  const speakerFinder =
    speakerFinders.find((engine) => engine === defaults.speakerFinder) ?? "auto";

  const saveEngine = async (key: string) => {
    const route = options.find((option) => option.key === key)?.selection;
    if (route?.kind === "cloud") {
      const choice = choices.find((entry) => entry.id === route.engineId);
      if (!choice) return;
      const result = await choose({
        environmentId,
        input: { id: choice.id, origin: choice.origin, model: choice.model },
      });
      if (result._tag !== "Success") {
        toastManager.add({
          type: "error",
          title: gt`Could not select this engine`,
          description: gt`Check its connection in Cloud engines.`,
        });
        return;
      }
    }
    // One engine for every recording; the language row decides what it listens for.
    update({
      recordingDefaults: { ...defaults, models: {}, engines: route ? { auto: route } : {} },
    });
  };

  return (
    <SettingsSection id="recordings-defaults" title={gt`Recordings`}>
      <SettingsRow
        compactControl
        id="recording-transcription-engine"
        title={gt`Transcribe with`}
        control={
          <Select
            value={value}
            disabled={!canWrite}
            onValueChange={(next) => {
              if (next !== null) void saveEngine(next);
            }}
          >
            <SelectTrigger size="sm" width="content" aria-label={gt`Transcribe with`}>
              <SelectValue>
                {missing
                  ? gt`Unavailable`
                  : value
                    ? (() => {
                        const group = groups.find((entry) =>
                          entry.options.some((option) => option.key === value),
                        );
                        const option = group?.options.find((entry) => entry.key === value);
                        return group && option ? `${group.label} · ${option.label}` : "";
                      })()
                    : gt`Automatic`}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              <SelectItem value="">{gt`Automatic`}</SelectItem>
              {groups.map((group) => (
                <SelectGroup key={group.key}>
                  <SelectSeparator />
                  <SelectGroupLabel>{group.label}</SelectGroupLabel>
                  {group.options.map((option) => (
                    <SelectItem key={option.key} value={option.key}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        compactControl
        id="recording-language"
        title={gt`Language`}
        control={
          <VoiceLanguagePicker
            label={gt`Recording language`}
            value={language}
            languages={VOICE_TRANSCRIPTION_LANGUAGE_CODES}
            special={{ value: "auto", label: gt`Automatic` }}
            onChange={(next) => {
              const { language: _previous, ...rest } = defaults;
              update({ recordingDefaults: next === "auto" ? rest : { ...rest, language: next } });
            }}
          />
        }
      />
      <SettingsRow
        compactControl
        id="recording-correction"
        title={gt`Correction`}
        control={
          <TranscriptionSelect
            label={gt`Correction`}
            value={defaults.correction}
            disabled={!canWrite}
            options={Object.entries(labels).map(([value, label]) => ({
              value: value as keyof typeof labels,
              label,
            }))}
            onChange={(correction) => update({ recordingDefaults: { ...defaults, correction } })}
          />
        }
      />
      {context && defaults.correction !== "off" ? <CleanupModelRow recordings /> : null}
      {speakerFinders.length ? (
        <SettingsRow
          id="recording-speaker-finder"
          title={gt`Find speakers with`}
          control={
            <TranscriptionSelect
              label={gt`Find speakers with`}
              value={speakerFinder}
              disabled={!canWrite}
              options={[
                { value: "auto" as const, label: gt`Automatic` },
                ...speakerFinders.map((engine) => ({
                  value: engine,
                  // oxlint-disable-next-line t3code/no-untranslated-copy -- model names
                  label: engine === "nemotron" ? "Nemotron" : "pyannote",
                })),
              ]}
              onChange={(next) => {
                const { speakerFinder: _previous, ...rest } = defaults;
                update({
                  recordingDefaults: next === "auto" ? rest : { ...rest, speakerFinder: next },
                });
              }}
            />
          }
        />
      ) : null}
      <RecordingMicrophoneRow />
      <SettingsRow
        compactControl
        id="recording-words"
        title={gt`Words`}
        control={
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" render={<Link to="/settings/transcription" />}>
              {gt`Edit`}
            </Button>
            <Switch
              aria-label={gt`Use Words`}
              checked={!defaults.skipWords}
              disabled={!canWrite}
              onCheckedChange={(checked) => {
                const { skipWords: _previous, ...rest } = defaults;
                update({ recordingDefaults: checked ? rest : { ...rest, skipWords: true } });
              }}
            />
          </div>
        }
      />
      <SettingsRow
        compactControl
        title={gt`Notify when done`}
        control={
          <Switch
            aria-label={gt`Notify when a transcription finishes`}
            checked={defaults.notify}
            disabled={!canWrite}
            onCheckedChange={(notify) => update({ recordingDefaults: { ...defaults, notify } })}
          />
        }
      />
      {context?.scope.kind === "project" || context?.scope.kind === "checkout" ? (
        <RecordingNotesRecipe />
      ) : null}
      {context?.target?.projectId ? (
        <ProjectRecordingStorage
          key={context.target.projectId}
          projectId={context.target.projectId}
          environmentId={context.target.environmentId}
        />
      ) : null}
    </SettingsSection>
  );
}

/** The microphone sessions record from, kept on this device. */
function RecordingMicrophoneRow() {
  const gt = useGT();
  const selected = useClientSettings((settings) => settings.recordingMicrophone) ?? "";
  const [microphones, setMicrophones] = useState<readonly BrowserMicrophone[]>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the browser's device inventory once for the picker.
  useEffect(() => {
    let current = true;
    void listBrowserMicrophones()
      .then((list) => {
        if (current) setMicrophones(list);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);
  return (
    <SettingsRow
      compactControl
      id="recording-microphone"
      title={gt`Microphone`}
      devicePreference
      control={
        <TranscriptionSelect
          label={gt`Recording microphone`}
          value={selected}
          options={[
            { value: "", label: gt`Same as dictation` },
            ...microphones
              .filter((item) => item.deviceId && item.deviceId !== "default")
              .map((item) => ({ value: item.deviceId, label: item.label })),
          ]}
          onChange={(recordingMicrophone) => void updateClientSettings({ recordingMicrophone })}
        />
      }
    />
  );
}

function RecordingNotesRecipe() {
  const gt = useGT();
  const recipe = useScopedSettings((settings) => settings.recordingNotesRecipe);
  const update = useUpdateScopedSettings();
  return (
    <SettingsRow
      compactControl
      serverScoped
      settingKeys={["recordingNotesRecipe"]}
      title={gt`Make notes with a recipe`}
      description={gt`Uses the correction model to make notes from the transcript. Leave blank to keep automatic notes off.`}
      control={
        <input
          key={recipe}
          aria-label={gt`Notes recipe`}
          className={selectClass}
          maxLength={2000}
          defaultValue={recipe ?? ""}
          placeholder={gt`Off`}
          onBlur={(event) => {
            const value = event.target.value.trim() || null;
            if (value !== recipe) update({ recordingNotesRecipe: value });
          }}
        />
      }
    />
  );
}
