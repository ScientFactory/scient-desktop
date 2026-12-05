import type { ClientSettings, CloudDictationChoice, EnvironmentId } from "@t3tools/contracts";
import { AddCloudEngine, useCloudRecordingChoices } from "./cloudDictation";
import { useGT } from "gt-react";
import { PodcastIcon } from "lucide-react";
import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { TranscriptionSelect } from "./TranscriptionSelect";
import {
  PodcastSpeechModelSetup,
  supportsPodcastModelManagement,
} from "../podcast/PodcastSpeechModelSetup";
import { useEnvironmentProviders } from "../../state/environments";
import { cloudChoiceSupportsNarration, podcastGrokInstance } from "../podcast/podcastNarrator";

type CloudOption = {
  value: string;
  label: string;
  provider: "openai" | "xai" | "openrouter";
  id: string;
};
export function PodcastNarrationSettings({
  environmentId,
  revision,
  onEngineAdded,
}: {
  environmentId?: EnvironmentId | undefined;
  revision?: number;
  onEngineAdded?: () => void;
}) {
  return environmentId ? (
    <ConnectedNarrationSettings
      key={JSON.stringify([environmentId, revision])}
      environmentId={environmentId}
      onEngineAdded={onEngineAdded}
    />
  ) : (
    <NarrationSettings cloudOptions={[]} />
  );
}
function ConnectedNarrationSettings({
  environmentId,
  onEngineAdded,
}: {
  environmentId: EnvironmentId;
  onEngineAdded: (() => void) | undefined;
}) {
  const { choices } = useCloudRecordingChoices(environmentId);
  const cloudOptions = podcastCloudOptions(choices);
  return (
    <NarrationSettings
      environmentId={environmentId}
      cloudOptions={cloudOptions}
      onEngineAdded={onEngineAdded}
    />
  );
}
function NarrationSettings({
  environmentId,
  cloudOptions,
  onEngineAdded,
}: {
  environmentId?: EnvironmentId | undefined;
  cloudOptions: CloudOption[];
  onEngineAdded?: (() => void) | undefined;
}) {
  const gt = useGT();
  return (
    <SettingsSection
      title={gt`Narration`}
      icon={<PodcastIcon className="size-4 text-muted-foreground" />}
    >
      <SettingsRow
        id="podcast-narration-model"
        title={gt`Narrate with`}
        description={gt`Automatic uses Phonon for English narration and falls back to Kokoro. Cloud engines send the script to their providers.`}
        descriptionSize="compact"
        control={
          <div className="w-full @min-[32rem]/settings-row:w-60">
            <NarrationEngineSelect
              environmentId={environmentId}
              cloudOptions={cloudOptions}
              onChange={(choice) => {
                if (choice) void updateClientSettings(choice);
              }}
            />
          </div>
        }
      />
      {environmentId && onEngineAdded && (
        <SettingsRow
          id="podcast-cloud-key"
          title={gt`Cloud narration`}
          description={gt`Connect an OpenAI or xAI API key, or select a supported provider already connected in Cloud engines. Then choose it under Narrate with.`}
          control={
            <AddCloudEngine environmentId={environmentId} narration onSaved={onEngineAdded} />
          }
        />
      )}
    </SettingsSection>
  );
}

export function PodcastSpeechModelCatalog() {
  const gt = useGT();
  const models = useNarrationModels();
  const selectedBuild = useClientSettings((settings) => settings.podcastSpeechModel);
  if (!supportsPodcastModelManagement()) return null;
  return (
    <SettingsRow
      title={gt`Kokoro`}
      description={gt`Podcast narration`}
      control={
        <TranscriptionSelect
          label={gt`Kokoro build`}
          value={selectedBuild}
          options={models}
          onChange={(value) => {
            const build = models.find((model) => model.value === value);
            if (build) void updateClientSettings({ podcastSpeechModel: build.value });
          }}
        />
      }
    >
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        {models.map(({ value, label, description }) => (
          <div
            key={value}
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-card/50 px-3 py-2.5"
          >
            <div className="min-w-0">
              <p className="text-sm font-medium leading-5">{label}</p>
              <p className="text-xs text-muted-foreground tabular-nums">{description}</p>
            </div>
            <PodcastSpeechModelSetup model={value} label={label} />
          </div>
        ))}
      </div>
    </SettingsRow>
  );
}

export type NarrationPreference = Pick<
  ClientSettings,
  "podcastNarrationEngine" | "podcastSpeechModel" | "podcastCloudSelection"
>;

function podcastCloudOptions(choices: ReturnType<typeof useCloudRecordingChoices>["choices"]) {
  const cloudOptions: CloudOption[] = choices.flatMap((choice) => {
    if (choice.reconnect || !cloudChoiceSupportsNarration(choice)) return [];
    return [
      {
        value: "cloud:" + choice.id,
        label:
          {
            openai: "OpenAI Realtime",
            xai: "xAI Voice",
            openrouter: "OpenRouter (Voxtral Mini TTS)",
          }[choice.provider] +
          " · " +
          (choice.keyLabel ?? choice.origin),
        provider: choice.provider,
        id: choice.id,
      },
    ];
  });
  return cloudOptions;
}

function useNarrationModels() {
  const gt = useGT();
  const narrationModels = [
    {
      value: "q8",
      label: gt`Kokoro-82M (8-bit)`,
      description: gt`English podcast narration · about 96 MB`,
    },
    {
      value: "q4",
      label: gt`Kokoro-82M (4-bit)`,
      description: gt`English podcast narration · about 309 MB`,
    },
    {
      value: "fp32",
      label: gt`Kokoro-82M full precision`,
      description: gt`English podcast narration · about 329 MB`,
    },
  ] as const;
  return narrationModels;
}

export function EpisodeNarrationSelect({
  environmentId,
  choice,
  onChange,
  cloudChoices,
}: {
  environmentId: EnvironmentId;
  choice: Partial<NarrationPreference> | undefined;
  onChange: (choice: Partial<NarrationPreference> | undefined) => void;
  cloudChoices: readonly CloudDictationChoice[];
}) {
  return (
    <NarrationEngineSelect
      environmentId={environmentId}
      cloudOptions={podcastCloudOptions(cloudChoices)}
      episode={{ choice }}
      onChange={onChange}
    />
  );
}

function NarrationEngineSelect({
  environmentId,
  cloudOptions,
  episode,
  onChange,
}: {
  environmentId: EnvironmentId | undefined;
  cloudOptions: CloudOption[];
  episode?: {
    choice: Partial<NarrationPreference> | undefined;
  };
  onChange: (choice: Partial<NarrationPreference> | undefined) => void;
}) {
  const gt = useGT();
  const configuredEngine = useClientSettings((s) => s.podcastNarrationEngine);
  const configuredModel = useClientSettings((s) => s.podcastSpeechModel);
  const configuredCloud = useClientSettings((s) => s.podcastCloudSelection);
  const engine = episode?.choice?.podcastNarrationEngine ?? configuredEngine;
  const model = episode?.choice?.podcastSpeechModel ?? configuredModel;
  const cloud = episode?.choice?.podcastCloudSelection ?? configuredCloud;
  const providers = useEnvironmentProviders();
  const grokAvailable =
    environmentId !== undefined && podcastGrokInstance(providers.get(environmentId)) !== undefined;
  const selected =
    engine === "cloud"
      ? "cloud:" + (cloud?.environmentId === environmentId ? (cloud?.engineId ?? "") : "")
      : engine === "local" || (!engine && model === "fp32")
        ? "kokoro"
        : !engine
          ? "auto"
          : engine;
  const defaultName =
    selected === "auto"
      ? gt`Automatic`
      : selected === "phonon"
        ? gt`Phonon`
        : selected === "grok"
          ? gt`Grok sign-in`
          : selected === "off"
            ? gt`Off`
            : selected === "kokoro"
              ? gt`Kokoro`
              : selected === "chatgpt"
                ? gt`ChatGPT unavailable`
                : (cloudOptions.find((option) => option.value === selected)?.label ??
                  gt`Unavailable`);
  const value = episode && !episode.choice ? "default" : selected;
  const cloudUnavailable =
    selected.startsWith("cloud:") && !cloudOptions.some((option) => option.value === selected);
  return (
    <TranscriptionSelect
      label={gt`Narrate with`}
      value={value}
      width="fluid"
      options={[
        ...(episode
          ? [
              {
                value: "default",
                label: !episode.choice
                  ? gt`Default (${{ engine: defaultName }})`
                  : gt`Use settings default`,
              },
            ]
          : []),
        { value: "auto", label: gt`Automatic` },
        { value: "phonon", label: gt`Phonon` },
        { value: "kokoro", label: gt`Kokoro` },
        ...(grokAvailable || selected === "grok"
          ? [{ value: "grok", label: gt`Grok sign-in`, disabled: !grokAvailable }]
          : []),
        ...(value === "chatgpt" ? [{ value, label: defaultName, disabled: true }] : []),
        ...cloudOptions,
        ...(value.startsWith("cloud:") && cloudUnavailable
          ? [{ value, label: gt`Selected engine unavailable`, disabled: true }]
          : []),
        ...(!episode ? [{ value: "off", label: gt`Off` }] : []),
      ]}
      onChange={(value) => {
        if (value === "default") return onChange(undefined);
        if (value === "auto" || value === "phonon" || value === "grok" || value === "off")
          return onChange({ podcastNarrationEngine: value });
        if (value === "kokoro") return onChange({ podcastNarrationEngine: "local" });
        const cloud = cloudOptions.find((option) => option.value === value);
        if (cloud && environmentId)
          onChange({
            podcastNarrationEngine: "cloud",
            podcastCloudSelection: { environmentId, provider: cloud.provider, engineId: cloud.id },
          });
      }}
    />
  );
}
