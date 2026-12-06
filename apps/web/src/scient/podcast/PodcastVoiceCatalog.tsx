import { useAtomValue } from "@effect/atom-react";
import type { PhononPodcastVoice } from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { useProjects } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";
import { narratePassage } from "./usePodcastAudio";
import { useEffect, useRef, useState } from "react";
import { useGT } from "gt-react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useClientSettings } from "~/hooks/useSettings";
import { PODCAST_VOICES, type PodcastRequest, type PodcastWorkerMessage } from "./podcastModels";
import { readPodcastModelStatus } from "./PodcastSpeechModelSetup";
import { PHONON_VOICES, usePhononVoices, usePodcastVoices } from "./usePodcastVoices";

const sample =
  "Welcome to this episode. Let's start with the question at the heart of the research.";

export function PodcastVoiceCatalog() {
  const gt = useGT();
  const selection = usePodcastVoices();
  const speech = useClientSettings((settings) => settings.podcastSpeechModel);
  return (
    <VoiceCatalog
      title={gt`Kokoro`}
      names={PODCAST_VOICES}
      selection={selection}
      synthesize={async (voice, signal) => {
        const status = await readPodcastModelStatus(speech, signal);
        if (!status.ready)
          throw new Error(gt`Download the selected Kokoro build to preview voices.`);
        signal.throwIfAborted();
        const worker = new Worker(new URL("./podcast.worker.ts", import.meta.url), {
          type: "module",
        });
        return new Promise<Blob>((resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          worker.onerror = () => reject(new Error(gt`Could not preview this voice.`));
          worker.onmessage = ({ data }: MessageEvent<PodcastWorkerMessage>) => {
            if (data.stage === "complete") resolve(new Blob([data.mp3], { type: "audio/mpeg" }));
            if (data.stage === "failed") reject(new Error(data.error));
          };
          worker.postMessage(
            {
              voice,
              speech,
              language: "en",
              input: { script: sample },
            } satisfies PodcastRequest,
            [],
          );
        }).finally(() => worker.terminate());
      }}
    />
  );
}

export function PhononVoiceCatalog() {
  const gt = useGT();
  const selection = usePhononVoices();
  const environmentId = useAtomValue(localEnvironmentIdAtom);
  const project = useProjects().find((item) => item.environmentId === environmentId);
  const providers = useEnvironmentProviders();
  const instance =
    environmentId &&
    providers
      .get(environmentId)
      ?.find((provider) => provider.driver === "scient" && provider.enabled && provider.installed);
  const narrate = useAtomCommand(narratePassage, { reportFailure: false });
  return (
    <VoiceCatalog<PhononPodcastVoice>
      title={gt`Phonon`}
      names={PHONON_VOICES}
      selection={selection}
      synthesize={async (voice, signal) => {
        if (!environmentId || !project || !instance)
          throw new Error(gt`Preview requires a local project and an installed Scient Agent.`);
        const result = await narrate(
          {
            environmentId,
            input: {
              projectId: project.id,
              engineId: instance.instanceId,
              provider: "phonon",
              phononVoice: voice,
              speaker: "first",
              language: "en",
              text: sample,
            },
          },
          { signal },
        );
        if (result._tag !== "Success") throw squashAtomCommandFailure(result);
        return new Blob([Uint8Array.from(result.value.audio)], { type: "audio/wav" });
      }}
    />
  );
}

function VoiceCatalog<T extends string>({
  title,
  names,
  selection: [voices, setVoices],
  synthesize,
}: {
  title: string;
  names: Record<T, string>;
  selection: readonly [readonly T[], (update: (current: readonly T[]) => readonly T[]) => void];
  synthesize: (voice: T, signal: AbortSignal) => Promise<Blob>;
}) {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const [preview, setPreview] = useState<{ voice: T; url?: string; error?: string }>();
  const running = useRef<AbortController | null>(null);
  const previewUrl = useRef<string | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release the active synthesis and its object URL on unmount.
  useEffect(
    () => () => {
      running.current?.abort();
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    },
    [],
  );

  async function previewVoice(voice: T) {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = undefined;
    setPreview({ voice });
    try {
      const audio = await synthesize(voice, controller.signal);
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(audio);
      previewUrl.current = url;
      setPreview({ voice, url });
    } catch (error) {
      if (!controller.signal.aborted)
        setPreview({
          voice,
          error: error instanceof Error ? error.message : gt`Could not preview this voice.`,
        });
    }
  }

  const query = search.trim().toLowerCase();
  const visible = (Object.keys(names) as T[]).filter((voice) =>
    names[voice].toLowerCase().includes(query),
  );
  return (
    <details className="mt-3 border-t pt-3">
      <summary className="cursor-pointer text-sm font-medium">{gt`${{ engine: title }} voices`}</summary>
      <p className="my-2 text-xs text-muted-foreground">
        {gt`Add voices to the podcast picker or remove ones you don’t use. Keep at least two for two-host episodes.`}
      </p>
      <Input
        aria-label={gt`Search voices`}
        placeholder={gt`Search voices`}
        value={search}
        onChange={(event) => setSearch(event.currentTarget.value)}
      />
      <ul className="mt-2 max-h-72 overflow-y-auto">
        {visible.map((voice) => {
          const name = names[voice];
          const enabled = voices.includes(voice);
          return (
            <li key={voice} className="grid gap-2 border-b py-2 last:border-b-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 text-sm">{name}</span>
                <Button size="xs" variant="ghost" onClick={() => void previewVoice(voice)}>
                  {gt`Preview`}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={enabled && voices.length <= 2}
                  aria-label={enabled ? gt`Remove ${{ name }}` : gt`Add ${{ name }}`}
                  onClick={() =>
                    setVoices((current) =>
                      current.includes(voice)
                        ? current.length > 2
                          ? current.filter((id) => id !== voice)
                          : current
                        : [...current, voice],
                    )
                  }
                >
                  {enabled ? gt`Remove` : gt`Add`}
                </Button>
              </div>
              {preview?.voice === voice &&
                (preview.url ? (
                  <audio controls autoPlay src={preview.url} className="h-9 w-full" />
                ) : (
                  <p role="status" className="text-xs text-muted-foreground">
                    {preview.error ?? gt`Preparing preview…`}
                  </p>
                ))}
            </li>
          );
        })}
      </ul>
      {!visible.length && (
        <p className="mt-2 text-sm text-muted-foreground">{gt`No matching voices`}</p>
      )}
    </details>
  );
}
