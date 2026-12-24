import type {
  DesktopPodcastNarrator,
  PodcastLanguage,
} from "@t3tools/contracts/scient/chatGptDictation";
import type { EpisodeSettings } from "@t3tools/shared/podcastDocument";
import type { PodcastNarrator } from "./podcastNarrator";
import type { PodcastRequest, PodcastWorkerMessage } from "./podcastModels";
import { choosePodcastVoices, desktopPodcastVoiceOptions } from "./usePodcastVoices";

export type LocalPodcastNarrator = Extract<
  PodcastNarrator,
  { kind: "desktop" | "kokoro" | "local-phonon" }
>;

export function openLocalPodcastVoice(model: DesktopPodcastNarrator, signal: AbortSignal) {
  return model === "pocket"
    ? import("./pocketPodcastNarrator").then(({ openPocketPodcastNarrator }) =>
        openPocketPodcastNarrator(signal),
      )
    : import("./desktopPodcastNarrator").then(({ openDesktopPodcastNarrator }) =>
        openDesktopPodcastNarrator(model, signal),
      );
}

type PreparedVoice = Awaited<ReturnType<typeof openLocalPodcastVoice>>;
export type PodcastOpening = {
  remainder: Promise<string>;
  prepared?: Promise<PreparedVoice | null> | undefined;
  onPreview: (audio: ArrayBuffer) => void;
};

export async function renderLocalPodcast(
  narrator: LocalPodcastNarrator,
  script: string,
  settings: EpisodeSettings,
  signal: AbortSignal,
  progress: (completed: number, total?: number) => void,
  opening?: PodcastOpening,
) {
  const language: PodcastLanguage = settings.language;
  const dual = settings.hosts === 2;
  if (narrator.kind === "kokoro") {
    const voice = settings.voice ?? "af_heart";
    const secondVoice = dual
      ? (settings.secondVoice ?? (voice === "am_adam" ? "af_heart" : "am_adam"))
      : undefined;
    const { default: KokoroWorker } = await import("./podcast.worker?worker");
    signal.throwIfAborted();
    const worker = new KokoroWorker();
    let abort: () => void = () => {};
    const rendered = await new Promise<Extract<PodcastWorkerMessage, { stage: "complete" }>>(
      (resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        worker.onerror = (error) => reject(new Error(error.message));
        worker.onmessage = ({ data }: MessageEvent<PodcastWorkerMessage>) => {
          if (data.stage === "failed") reject(new Error(data.error));
          if (data.stage === "complete") resolve(data);
          if (data.stage === "narrating") progress(data.current, data.total);
        };
        const request: PodcastRequest = {
          speech: narrator.model,
          language,
          voice,
          ...(secondVoice ? { secondVoice } : {}),
          input: { script },
        };
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated worker messages have no window target origin.
        worker.postMessage(request);
      },
    ).finally(() => {
      signal.removeEventListener("abort", abort);
      worker.terminate();
    });
    return {
      ...rendered,
      engineId: narrator.model,
      voices: secondVoice ? [voice, secondVoice] : [voice],
    };
  }
  const { renderNarration } = await import("./renderNarration");
  if (narrator.kind === "local-phonon") {
    const first = settings.phononVoice ?? "maeve";
    const second = settings.secondPhononVoice ?? "trevor";
    const voices = dual ? [first, second] : [first];
    const { openPhononCatalogue } = await import("./localPhonon");
    const renderer = await openPhononCatalogue(voices, signal);
    try {
      const rendered = await renderNarration(script, dual, signal, progress, (text, speaker) =>
        renderer
          .synthWav(text, { voice: speaker === "first" ? first : second, signal })
          .then((wav) => wav.arrayBuffer()),
      );
      return { ...rendered, engineId: "phonon", voices };
    } finally {
      renderer.dispose();
    }
  }
  const model = narrator.model;
  const selected = settings.desktopVoices?.model === model ? settings.desktopVoices : undefined;
  const { firstVoice: first, secondVoice: second } = choosePodcastVoices(
    desktopPodcastVoiceOptions(model, language),
    selected?.first,
    selected?.second,
  );
  if (!first || (dual && !second)) {
    void opening?.prepared?.then((voice) => voice?.dispose());
    throw new Error(
      dual
        ? "Two speakers need two enabled voices for this language."
        : "Choose a voice that supports the episode language.",
    );
  }
  const renderer = (await opening?.prepared) ?? (await openLocalPodcastVoice(model, signal));
  let keepWarm = false;
  try {
    const rendered = await renderNarration(
      script,
      dual,
      signal,
      progress,
      (text, speaker) => {
        const voice = speaker === "second" && second ? second : first;
        return renderer.synthesize(text, language, voice, signal);
      },
      opening && {
        remainder: opening.remainder,
        onOpeningProgress: progress,
        onPreview: opening.onPreview,
      },
      model === "chatterbox" && language === "he" ? 172 : undefined,
    );
    keepWarm = model === "chatterbox" && !signal.aborted;
    return { ...rendered, engineId: model, voices: dual && second ? [first, second] : [first] };
  } finally {
    renderer.dispose(keepWarm);
  }
}
