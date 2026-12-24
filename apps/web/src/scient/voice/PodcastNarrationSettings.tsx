import type { ClientSettings } from "@t3tools/contracts/settings";
import {
  DesktopPodcastNarrator,
  DESKTOP_PODCAST_NARRATOR_NAMES,
  type CloudDictationChoice,
  type PodcastLanguage,
} from "@t3tools/contracts/scient/chatGptDictation";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AddCloudEngine, useCloudRecordingChoices } from "./cloudDictation";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { DownloadIcon, PodcastIcon, StarIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import {
  CompactSpeechModelCard,
  MoreSpeechModels,
} from "~/components/settings/CompactSpeechModelCard";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { PopoverClose, PopoverDescription } from "~/components/ui/popover";
import {
  DesktopPodcastVoiceCatalog,
  PhononVoiceCatalog,
  PodcastVoiceCatalog,
} from "../podcast/PodcastVoiceCatalog";
import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import {
  getClientSettings,
  updateClientSettings,
  useClientSettings,
} from "../../hooks/useSettings";
import { TranscriptionSelect } from "./TranscriptionSelect";
import { useVoiceLanguageLabels } from "./useVoiceLanguageLabels";
import { Switch } from "~/components/ui/switch";
import { usePhononProvider } from "../podcast/usePodcastVoices";
import {
  usePodcastModelSetup,
  supportsPodcastModelManagement,
  useInstalledPodcastModels,
  useInstalledPhononVoices,
  useInstalledDesktopNarrators,
} from "../podcast/PodcastSpeechModelSetup";
import { useEnvironmentProviders } from "~/state/environments";
import {
  automaticHebrewNarrator,
  cloudChoiceSupportsNarration,
  podcastGrokInstance,
  podcastNarrationEngineForPlatform,
} from "../podcast/podcastNarrator";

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
        description={
          supportsPodcastModelManagement()
            ? gt`Automatic uses ${{ narrator: DESKTOP_PODCAST_NARRATOR_NAMES[automaticHebrewNarrator] }} for Hebrew and Phonon for English, with Kokoro as the English fallback. Cloud engines send the script to their providers.`
            : undefined
        }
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

export function PodcastSpeechModelCatalog({
  environmentId,
}: {
  environmentId: EnvironmentId | undefined;
}) {
  const gt = useGT();
  const models = useNarrationModels();
  const [recommendedKokoro, ...otherKokoro] = models;
  const [chatterbox, supertonic, ...otherDesktop] = useDesktopModels();
  const local = supportsPodcastModelManagement();
  const [voiceModel, setVoiceModel] = useState<
    "phonon" | ClientSettings["podcastSpeechModel"] | DesktopPodcastNarrator
  >();
  const desktopVoiceModel = DesktopPodcastNarrator.literals.find((model) => model === voiceModel);
  const voiceModelName =
    voiceModel === "phonon"
      ? gt`Phonon 31M`
      : desktopVoiceModel
        ? DESKTOP_PODCAST_NARRATOR_NAMES[desktopVoiceModel]
        : models.find((model) => model.value === voiceModel)?.label;
  return (
    <SettingsRow
      id="podcast-narration-models"
      title={gt`Narration models on this computer`}
      description={gt`Installed models appear under Narrate with. Open a model to manage its voices.`}
    >
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <PhononModelCard environmentId={environmentId} onVoices={() => setVoiceModel("phonon")} />
        {local && recommendedKokoro && (
          <DownloadableModelCard
            model={recommendedKokoro}
            preference={{
              podcastNarrationEngine: "local",
              podcastSpeechModel: recommendedKokoro.value,
            }}
            onVoices={() => setVoiceModel(recommendedKokoro.value)}
            badge={gt`Lightweight fallback`}
          />
        )}
        {local &&
          [chatterbox, supertonic].map((model) => (
            <DownloadableModelCard
              key={model.value}
              model={model}
              preference={{ podcastNarrationEngine: model.value }}
              onVoices={() => setVoiceModel(model.value)}
              badge={
                model.value === automaticHebrewNarrator ? gt`Default for Hebrew` : gt`31 languages`
              }
            />
          ))}
      </div>
      {local && (
        <MoreSpeechModels
          label={gt`More narration models`}
          renderModels={() => (
            <>
              {otherKokoro.map((model) => (
                <DownloadableModelCard
                  key={model.value}
                  model={model}
                  preference={{
                    podcastNarrationEngine: "local",
                    podcastSpeechModel: model.value,
                  }}
                  onVoices={() => setVoiceModel(model.value)}
                />
              ))}
              {otherDesktop.map((model) => (
                <DownloadableModelCard
                  key={model.value}
                  model={model}
                  preference={{ podcastNarrationEngine: model.value }}
                  onVoices={() => setVoiceModel(model.value)}
                />
              ))}
            </>
          )}
        />
      )}
      {voiceModel && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setVoiceModel(undefined);
          }}
        >
          <DialogPopup size="wide" layer="above-popovers">
            <DialogHeader>
              <DialogTitle>{gt`Voices for ${{ model: voiceModelName ?? voiceModel }}`}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              {voiceModel === "phonon" ? (
                <PhononVoiceCatalog environmentId={environmentId} />
              ) : desktopVoiceModel ? (
                <DesktopPodcastVoiceCatalog model={desktopVoiceModel} />
              ) : (
                <PodcastVoiceCatalog />
              )}
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      )}
    </SettingsRow>
  );
}

function ModelVoicesAction({ onClick }: { onClick: () => void }) {
  const gt = useGT();
  return (
    <PopoverClose render={<Button size="xs" variant="outline" onClick={onClick} />}>
      {gt`Manage voices`}
    </PopoverClose>
  );
}

function ModelDownloadAction({
  name,
  busy,
  onClick,
}: {
  name: string;
  busy: boolean;
  onClick: () => void;
}) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Download ${{ name }}`}
          disabled={busy}
          onClick={onClick}
        />
      }
      label={gt`Download`}
    >
      <DownloadIcon />
    </SharedTooltipTrigger>
  );
}

function PhononModelCard({
  environmentId,
  onVoices,
}: {
  environmentId: EnvironmentId | undefined;
  onVoices: () => void;
}) {
  const gt = useGT();
  const { recommendationFor } = useVoiceLanguageLabels();
  const name = gt`Phonon 31M`;
  const agent = usePhononProvider(environmentId);
  const setup = usePodcastModelSetup("phonon", async () => {
    if (!agent && getClientSettings().podcastNarrationEngine === "phonon")
      await updateClientSettings({ podcastNarrationEngine: "auto" });
  });
  const installed = Boolean(agent || setup.status?.ready);
  const enabled = useClientSettings((settings) => settings.podcastPhononEnabled !== false);
  const downloading = setup.downloading || setup.status?.downloading;

  const setEnabled = (enabled: boolean) => {
    const { podcastNarrationEngine } = getClientSettings();
    return updateClientSettings({
      podcastPhononEnabled: enabled,
      ...(!enabled && podcastNarrationEngine === "phonon"
        ? { podcastNarrationEngine: "auto" }
        : {}),
    });
  };
  return (
    <CompactSpeechModelCard
      name={name}
      summary={
        <>
          <span className="text-xs text-muted-foreground tabular-nums">{gt`About 65 MB`}</span>
          <Badge variant="info" size="sm">
            <StarIcon />
            {recommendationFor("en")}
          </Badge>
        </>
      }
      action={
        installed ? (
          <Badge size="sm" variant={enabled ? "success" : "outline"}>
            {enabled ? gt`Available` : gt`Off`}
          </Badge>
        ) : supportsPodcastModelManagement() ? (
          <ModelDownloadAction
            name={name}
            busy={Boolean(downloading || setup.removing || (!setup.status && !setup.error))}
            onClick={() => void setup.download()}
          />
        ) : null
      }
      progress={
        downloading || setup.removing ? (
          <p role="status" className="mt-2 text-xs text-muted-foreground">
            {setup.removing
              ? gt`Removing download…`
              : setup.status
                ? gt`Downloading · ${{ installed: setup.status.installed }} of ${{ total: setup.status.total }} files`
                : gt`Downloading…`}
          </p>
        ) : setup.error ? (
          <p role="alert" className="mt-2 text-xs text-destructive">
            {setup.error}
          </p>
        ) : null
      }
    >
      <PopoverDescription size="compact">
        {gt`Automatic prefers Phonon for English. The voice catalogue has 37 voices, including character voices. Additional voices download on demand.`}
      </PopoverDescription>
      <div className="flex flex-wrap items-center gap-2 border-t pt-2">
        <ModelVoicesAction onClick={onVoices} />
        {setup.status?.ready && (
          <Button
            size="xs"
            variant="ghost-destructive"
            disabled={Boolean(downloading || setup.removing)}
            onClick={() => void setup.remove()}
          >
            <Trash2Icon />
            {gt`Remove local download`}
          </Button>
        )}

        {installed ? (
          <label className="flex items-center gap-2 text-xs">
            {gt`Use for podcasts`}
            <Switch checked={enabled} onCheckedChange={(checked) => void setEnabled(checked)} />
          </label>
        ) : !supportsPodcastModelManagement() ? (
          <Link className="text-xs underline" to="/settings/providers">
            {gt`Manage Scient Agent`}
          </Link>
        ) : null}
      </div>
    </CompactSpeechModelCard>
  );
}

function DownloadableModelCard({
  model,
  preference,
  onVoices,
  badge,
}: {
  model:
    | ReturnType<typeof useNarrationModels>[number]
    | ReturnType<typeof useDesktopModels>[number];
  preference: Partial<NarrationPreference>;
  onVoices?: () => void;
  badge?: string;
}) {
  const gt = useGT();
  const isActive = (settings: ClientSettings) =>
    preference.podcastNarrationEngine === "local"
      ? settings.podcastSpeechModel === model.value &&
        podcastNarrationEngineForPlatform(
          settings.podcastNarrationEngine,
          settings.podcastSpeechModel,
          true,
        ) === "local"
      : settings.podcastNarrationEngine === model.value;
  const active = useClientSettings(isActive);
  const setup = usePodcastModelSetup(model.value, async () => {
    if (isActive(getClientSettings()))
      await updateClientSettings({ podcastNarrationEngine: "auto" });
  });
  const downloading = setup.downloading || setup.status?.downloading;
  const progressText =
    setup.status?.runtimeReady === false
      ? gt`Installing local runtime…`
      : setup.status?.totalBytes
        ? gt`Downloading · ${{ downloaded: Math.round((setup.status.downloadedBytes ?? 0) / 1_000_000) }} of ${{ total: Math.round(setup.status.totalBytes / 1_000_000) }} MB`
        : setup.status
          ? gt`Downloading · ${{ installed: setup.status.installed }} of ${{ total: setup.status.total }} files`
          : gt`Downloading…`;
  return (
    <CompactSpeechModelCard
      name={model.label}
      summary={
        <>
          <span className="text-xs text-muted-foreground tabular-nums">{model.size}</span>
          {badge && (
            <Badge variant="info" size="sm">
              <StarIcon />
              {badge}
            </Badge>
          )}
        </>
      }
      action={
        setup.status?.ready ? (
          active ? (
            <Badge size="sm" variant="success">
              {gt`In use`}
            </Badge>
          ) : (
            <Button
              size="xs"
              variant="ghost"
              aria-label={gt`Use ${{ model: model.label }} for narration`}
              onClick={() => void updateClientSettings(preference)}
            >
              {gt`Use`}
            </Button>
          )
        ) : setup.status?.unsupported ? (
          <Badge size="sm" variant="secondary">{gt`Unavailable`}</Badge>
        ) : (
          <ModelDownloadAction
            name={model.label}
            busy={Boolean(downloading || setup.removing || (!setup.status && !setup.error))}
            onClick={() => void setup.download()}
          />
        )
      }
      progress={
        downloading ? (
          <p role="status" className="mt-2 text-xs text-muted-foreground">
            {progressText}
          </p>
        ) : setup.error ? (
          <p role="alert" className="mt-2 text-xs text-destructive">
            {setup.error}
          </p>
        ) : null
      }
    >
      <PopoverDescription size="compact">{model.description}</PopoverDescription>
      {model.value === "pocket" && (
        <a
          className="text-xs text-muted-foreground underline underline-offset-2"
          href="https://huggingface.co/thewh1teagle/pocket-tts-onnx"
          target="_blank"
          rel="noreferrer"
        >
          {gt`Model and Hebrew adapter credits`}
        </a>
      )}
      {(onVoices || setup.status?.ready) && (
        <div className="flex flex-wrap items-center gap-2 border-t pt-2">
          {onVoices && <ModelVoicesAction onClick={onVoices} />}
          {setup.status?.ready && (
            <Button
              size="xs"
              variant="ghost-destructive"
              disabled={setup.removing}
              onClick={() => void setup.remove()}
            >
              <Trash2Icon />
              {gt`Remove download`}
            </Button>
          )}
        </div>
      )}
    </CompactSpeechModelCard>
  );
}

export type NarrationPreference = Partial<
  Pick<ClientSettings, "podcastNarrationEngine" | "podcastSpeechModel" | "podcastCloudSelection">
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
      size: gt`About 96 MB`,
      description: gt`The smallest Kokoro download for English narration.`,
    },
    {
      value: "q4",
      label: gt`Kokoro-82M (4-bit)`,
      size: gt`About 309 MB`,
      description: gt`A 4-bit Kokoro build for English narration.`,
    },
    {
      value: "fp32",
      label: gt`Kokoro-82M full precision`,
      size: gt`About 329 MB`,
      description: gt`Full-precision Kokoro for English narration.`,
    },
  ] as const;
  return narrationModels;
}

function useDesktopModels() {
  const gt = useGT();
  return [
    {
      value: "chatterbox",
      label: DESKTOP_PODCAST_NARRATOR_NAMES.chatterbox,
      size: gt`About 3.5 GB plus runtime`,
      description: gt`Local multilingual narration including Hebrew, with two preset voices. This model can be slow on a CPU. Requires Python 3.11 or 3.12.`,
    },
    {
      value: "supertonic",
      label: DESKTOP_PODCAST_NARRATOR_NAMES.supertonic,
      size: gt`About 400 MB plus runtime`,
      description: gt`Local multilingual narration with ten voices. Supports French, German, Italian, Spanish and Portuguese. Requires Python 3.11 or 3.12.`,
    },
    {
      value: "pocket",
      label: DESKTOP_PODCAST_NARRATOR_NAMES.pocket,
      size: gt`About 199 MB`,
      description: gt`Local narration with two Hebrew voices and three English voices. Uses the Hebrew adapter for Kyutai Pocket TTS.`,
    },
    {
      value: "kitten",
      label: DESKTOP_PODCAST_NARRATOR_NAMES.kitten,
      size: gt`About 28 MB plus runtime`,
      description: gt`Lightweight local English narration with eight voices. Requires Python 3.11 or 3.12.`,
    },
  ] as const;
}

export function EpisodeNarrationSelect({
  environmentId,
  language = "en",
  choice,
  onChange,
  cloudChoices,
}: {
  environmentId: EnvironmentId;
  language?: PodcastLanguage;
  choice: Partial<NarrationPreference> | undefined;
  onChange: (choice: Partial<NarrationPreference> | undefined) => void;
  cloudChoices: readonly CloudDictationChoice[];
}) {
  const gt = useGT();
  return (
    <div className="grid gap-1">
      <NarrationEngineSelect
        environmentId={environmentId}
        cloudOptions={podcastCloudOptions(cloudChoices)}
        episode={{ choice, language }}
        onChange={onChange}
      />
      <Link
        className="justify-self-start text-xs text-muted-foreground underline"
        to="/settings/transcription"
        hash="podcast-narration-models"
      >
        {gt`Manage narration models and voices`}
      </Link>
    </div>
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
    language: PodcastLanguage;
  };
  onChange: (choice: Partial<NarrationPreference> | undefined) => void;
}) {
  const gt = useGT();
  const phonon = usePhononProvider(environmentId);
  const providers = useEnvironmentProviders();
  const grokAvailable = environmentId && podcastGrokInstance(providers.get(environmentId));
  const phononDownloads = useInstalledPhononVoices();
  const phononEnabled = useClientSettings((s) => s.podcastPhononEnabled !== false);
  const installed = useInstalledPodcastModels();
  const models = useNarrationModels();
  const installedDesktop = useInstalledDesktopNarrators();
  const local = supportsPodcastModelManagement();
  const configuredEngine = useClientSettings((s) => s.podcastNarrationEngine);
  const configuredModel = useClientSettings((s) => s.podcastSpeechModel);
  const configuredCloud = useClientSettings((s) => s.podcastCloudSelection);
  const model = episode?.choice?.podcastSpeechModel ?? configuredModel;
  const engine = podcastNarrationEngineForPlatform(
    episode?.choice?.podcastNarrationEngine ?? configuredEngine,
    model,
    local,
  );
  const cloud = episode?.choice?.podcastCloudSelection ?? configuredCloud;
  const selected =
    engine === "cloud"
      ? "cloud:" + (cloud?.environmentId === environmentId ? (cloud?.engineId ?? "") : "")
      : engine === "local"
        ? "kokoro:" + model
        : !engine
          ? "auto"
          : engine;
  const selectedDesktop = DesktopPodcastNarrator.literals.find((entry) => entry === selected);
  const automaticName =
    episode?.language === "he" && local
      ? DESKTOP_PODCAST_NARRATOR_NAMES[automaticHebrewNarrator]
      : undefined;
  const defaultName = selectedDesktop
    ? DESKTOP_PODCAST_NARRATOR_NAMES[selectedDesktop]
    : selected === "auto"
      ? (automaticName ?? gt`Automatic`)
      : selected === "grok"
        ? gt`Grok sign-in`
        : selected === "phonon"
          ? gt`Phonon 31M`
          : selected === "off"
            ? gt`Off`
            : selected.startsWith("kokoro:")
              ? (models.find((entry) => entry.value === model)?.label ?? gt`Kokoro`)
              : selected === "chatgpt"
                ? gt`ChatGPT unavailable`
                : (cloudOptions.find((option) => option.value === selected)?.label ??
                  gt`Unavailable`);
  const value = episode && !episode.choice ? "default" : selected;
  const kokoroModels = local ? models.filter((entry) => installed.includes(entry.value)) : [];
  const desktopModels = local ? installedDesktop : [];
  const options: { value: string; label: string; disabled?: boolean }[] = [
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
    ...(episode && !episode.choice && selected === "auto"
      ? []
      : [
          {
            value: "auto",
            label: automaticName ? gt`Automatic (${{ engine: automaticName }})` : gt`Automatic`,
          },
        ]),
    ...((phonon || phononDownloads.length > 0) && phononEnabled
      ? [{ value: "phonon", label: gt`Phonon 31M` }]
      : []),
    ...kokoroModels.map((entry) => ({
      value: "kokoro:" + entry.value,
      label: entry.label,
    })),
    ...desktopModels.map((value) => ({ value, label: DESKTOP_PODCAST_NARRATOR_NAMES[value] })),
    ...(grokAvailable || selected === "grok"
      ? [{ value: "grok", label: gt`Grok sign-in`, disabled: !grokAvailable }]
      : []),
    ...cloudOptions,
    ...(!episode ? [{ value: "off", label: gt`Off` }] : []),
  ];
  if (!options.some((option) => option.value === value)) {
    options.push({
      value,
      label: value === "chatgpt" ? defaultName : gt`${{ engine: defaultName }} (unavailable)`,
      disabled: true,
    });
  }
  return (
    <TranscriptionSelect
      label={gt`Narrate with`}
      value={value}
      width="fluid"
      options={options}
      onChange={(value) => {
        if (value === "default") return onChange(undefined);
        if (value === "auto" || value === "phonon" || value === "grok" || value === "off")
          return onChange({ podcastNarrationEngine: value });
        const desktop = desktopModels.find((entry) => entry === value);
        if (desktop) return onChange({ podcastNarrationEngine: desktop });
        const build = kokoroModels.find((entry) => "kokoro:" + entry.value === value);
        if (build)
          return onChange({
            podcastNarrationEngine: "local",
            podcastSpeechModel: build.value,
          });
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
