import { PHONON_VOICE_CATALOGUE } from "@t3tools/contracts/scient/phononVoiceCatalogue";
import type {
  DesktopPodcastNarrator,
  PhononPodcastVoice,
} from "@t3tools/contracts/scient/chatGptDictation";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DESKTOP_PODCAST_VOICES, pocketVoiceLanguage } from "@t3tools/shared/desktopPodcastVoices";
import { useEffect, useRef, useState } from "react";
import { useGT } from "gt-react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { PODCAST_VOICES } from "./podcastModels";
import { downloadPhononVoice, supportsPodcastModelManagement } from "./PodcastSpeechModelSetup";
import {
  PHONON_VOICES,
  useDesktopPodcastVoices,
  usePhononCatalogue,
  usePhononVoices,
  usePodcastVoiceDescriptions,
  usePodcastVoices,
  type PodcastVoiceEngine,
} from "./usePodcastVoices";

export function PodcastVoiceCatalog() {
  const selection = usePodcastVoices();
  return (
    <VoiceCatalog
      names={PODCAST_VOICES}
      engine="kokoro"
      selection={selection}
      previewUrl={(voice) => `/narration-previews/kokoro/${voice}.ogg`}
    />
  );
}

export function DesktopPodcastVoiceCatalog({ model }: { model: DesktopPodcastNarrator }) {
  const gt = useGT();
  const selection = useDesktopPodcastVoices(model);
  const [voices] = selection;
  const names =
    model === "chatterbox"
      ? { first: gt`Voice A`, second: gt`Voice B` }
      : DESKTOP_PODCAST_VOICES[model];
  return (
    <VoiceCatalog<string>
      names={names}
      engine={model}
      selection={selection}
      note={
        model === "pocket"
          ? gt`Add voices to the podcast picker. Keep at least one voice per language.`
          : gt`Add voices to the podcast picker. Two-speaker episodes require two enabled voices.`
      }
      {...(model === "pocket"
        ? {
            meta: (voice: string) =>
              pocketVoiceLanguage(voice) === "he" ? gt`Hebrew` : gt`English`,
          }
        : {})}
      canRemove={(voice) =>
        voices.some(
          (other) =>
            other !== voice &&
            (model !== "pocket" || pocketVoiceLanguage(voice) === pocketVoiceLanguage(other)),
        )
      }
      previewUrl={(voice) => `/narration-previews/${model}/${voice}.ogg`}
    />
  );
}

export function PhononVoiceCatalog({
  environmentId,
}: {
  environmentId: EnvironmentId | undefined;
}) {
  const gt = useGT();
  const usableVoices = usePhononCatalogue(environmentId);
  const selection = usePhononVoices(usableVoices);
  const local = supportsPodcastModelManagement();
  return (
    <VoiceCatalog<PhononPodcastVoice>
      names={PHONON_VOICES}
      availableVoices={local ? PHONON_VOICE_CATALOGUE.map(([id]) => id) : usableVoices}
      engine="phonon"
      selection={selection}
      note={
        local
          ? gt`Preview any voice. The first voice download also installs the shared Phonon model (about 65 MB).`
          : undefined
      }
      meta={(voice) => {
        const locale = PHONON_VOICE_CATALOGUE.find(([id]) => id === voice)?.[3];
        return locale === "character"
          ? gt`Character voice`
          : locale === "en-US"
            ? gt`English (US)`
            : gt`English (UK)`;
      }}
      requiresDownload={(voice) => local && !usableVoices.includes(voice)}
      download={downloadPhononVoice}
      previewUrl={(voice) => `/phonon-previews/${voice}.ogg`}
    />
  );
}

function VoiceCatalog<T extends string>({
  names,
  note,
  meta,
  requiresDownload,
  download,
  engine,
  availableVoices,
  selection: [voices, setVoices],
  canRemove,
  previewUrl,
}: {
  note?: string | undefined;
  meta?: (voice: T) => string;
  requiresDownload?: (voice: T) => boolean;
  download?: (voice: T, signal: AbortSignal) => Promise<void>;
  names: Record<T, string>;
  engine: PodcastVoiceEngine;
  availableVoices?: readonly T[];
  selection: readonly [readonly T[], (update: (current: readonly T[]) => readonly T[]) => void];
  canRemove?: (voice: T) => boolean;
  previewUrl: (voice: T) => string;
}) {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const [descriptions, setDescription] = usePodcastVoiceDescriptions(engine);
  const [preview, setPreview] = useState<
    { voice: T; status: "loading" | "playing" } | { voice: T; status: "error"; error: string }
  >();
  const stopPlayback = useRef<(() => void) | null>(null);
  const installer = useRef<AbortController | null>(null);
  const [installation, setInstallation] = useState<{ voice: T; error?: string }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release playback and any pending downloads when the catalogue closes.
  useEffect(
    () => () => {
      stopPlayback.current?.();
      installer.current?.abort();
    },
    [],
  );

  function stopPreview() {
    stopPlayback.current?.();
    stopPlayback.current = null;
    setPreview(undefined);
  }

  async function previewVoice(voice: T) {
    stopPreview();
    const controller = new AbortController();
    const audio = new Audio();
    const fail = (error: unknown) => {
      if (controller.signal.aborted) return;
      stopPreview();
      setPreview({
        voice,
        status: "error",
        error: error instanceof Error ? error.message : gt`Could not preview this voice.`,
      });
    };
    stopPlayback.current = () => {
      controller.abort();
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    };
    audio.onended = () => {
      if (!controller.signal.aborted) stopPreview();
    };
    audio.onerror = () => fail(new Error(gt`Could not play this voice preview. Try again.`));
    setPreview({ voice, status: "loading" });
    try {
      audio.src = previewUrl(voice);
      await audio.play();
      if (!controller.signal.aborted) setPreview({ voice, status: "playing" });
    } catch (error) {
      fail(error);
    }
  }

  async function downloadVoice(voice: T) {
    if (!download || installer.current) return;
    const controller = new AbortController();
    installer.current = controller;
    setInstallation({ voice });
    try {
      await download(voice, AbortSignal.any([controller.signal, AbortSignal.timeout(300_000)]));
      if (!controller.signal.aborted) {
        setVoices((current) => [...new Set([...current, ...voices, voice])]);
        setInstallation(undefined);
      }
    } catch (cause) {
      if (!controller.signal.aborted)
        setInstallation({
          voice,
          error: cause instanceof Error ? cause.message : gt`Could not download this voice.`,
        });
    }
    installer.current = null;
  }

  const query = search.trim().toLowerCase();
  const visible = (availableVoices ?? (Object.keys(names) as T[])).filter((voice) =>
    [names[voice], descriptions[voice], meta?.(voice)].some((value) =>
      value?.toLowerCase().includes(query),
    ),
  );
  return (
    <div className="grid gap-2">
      <p className="text-xs text-muted-foreground">
        {note ?? gt`Add voices to the podcast picker. Keep at least two for two-speaker episodes.`}
      </p>
      <Input
        aria-label={gt`Search voices`}
        placeholder={gt`Search voices`}
        value={search}
        onChange={(event) => {
          stopPreview();
          setSearch(event.currentTarget.value);
        }}
      />
      <ul className="mt-2 max-h-72 overflow-y-auto">
        {visible.map((voice) => {
          const name = names[voice];
          const enabled = voices.includes(voice);
          const needsDownload = Boolean(requiresDownload?.(voice));
          const downloading = installation?.voice === voice && !installation.error;
          const description = descriptions[voice] ?? "";
          const activePreview =
            preview?.voice === voice && preview.status !== "error" ? preview : undefined;
          return (
            <li key={voice} className="grid gap-2 border-b py-2 last:border-b-0">
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1 text-sm">
                  <p>{name}</p>
                  <div className="flex min-w-0 items-baseline gap-2">
                    {meta && (
                      <span className="shrink-0 text-xs text-muted-foreground">{meta(voice)}</span>
                    )}
                    <input
                      key={description}
                      className="min-w-0 flex-1 truncate rounded-sm bg-transparent px-1 text-xs text-muted-foreground outline-none placeholder:text-muted-foreground/70 hover:bg-muted/50 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                      aria-label={gt`Description for ${{ name }}`}
                      placeholder={gt`Add description`}
                      maxLength={160}
                      defaultValue={description}
                      onBlur={(event) => {
                        const value = event.currentTarget.value.trim();
                        if (value !== description) setDescription(voice, value);
                        else event.currentTarget.value = description;
                      }}
                      onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing) return;
                        if (event.key !== "Enter" && event.key !== "Escape") return;
                        event.preventDefault();
                        event.stopPropagation();
                        if (event.key === "Escape") event.currentTarget.value = description;
                        event.currentTarget.blur();
                      }}
                    />
                  </div>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  aria-label={
                    activePreview ? gt`Stop preview of ${{ name }}` : gt`Preview ${{ name }}`
                  }
                  onClick={() => (activePreview ? stopPreview() : void previewVoice(voice))}
                >
                  {activePreview ? gt`Stop` : gt`Preview`}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={
                    needsDownload
                      ? Boolean(installation && !installation.error)
                      : enabled && !(canRemove?.(voice) ?? voices.length > 2)
                  }
                  aria-label={
                    needsDownload
                      ? gt`Download ${{ name }}`
                      : enabled
                        ? gt`Remove ${{ name }}`
                        : gt`Add ${{ name }}`
                  }
                  onClick={() => {
                    if (needsDownload) {
                      void downloadVoice(voice);
                      return;
                    }
                    setVoices((current) => {
                      const saved = [...new Set([...current, ...voices])];
                      return enabled ? saved.filter((id) => id !== voice) : [...saved, voice];
                    });
                  }}
                >
                  {needsDownload
                    ? downloading
                      ? gt`Downloading…`
                      : gt`Download and add`
                    : enabled
                      ? gt`Remove`
                      : gt`Add`}
                </Button>
              </div>
              {installation?.voice === voice && installation.error && (
                <p role="alert" className="text-xs text-destructive">
                  {installation.error}
                </p>
              )}
              {activePreview?.status === "loading" && (
                <span role="status" className="sr-only">
                  {gt`Preparing preview…`}
                </span>
              )}
              {preview?.voice === voice && preview.status === "error" && (
                <p role="alert" className="text-xs text-destructive">
                  {preview.error}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {!visible.length && (
        <p className="mt-2 text-sm text-muted-foreground">{gt`No matching voices`}</p>
      )}
    </div>
  );
}
