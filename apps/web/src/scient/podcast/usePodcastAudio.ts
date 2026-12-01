import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent } from "react";
import { createStore, useStore } from "zustand";
import { refreshProjectFiles } from "~/components/files/projectFilesQueryState";
import { ensureClientSettingsHydrated, getClientSettings } from "~/hooks/useSettings";
import { randomUUID } from "~/lib/utils";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  downloadPodcastModel,
  readPodcastModelStatus,
  supportsPodcastModelManagement,
} from "./PodcastSpeechModelSetup";
import type { PodcastRequest, PodcastWorkerMessage } from "./podcastModels";
import type { PodcastVersion } from "./podcastVersions";

type RenderedAudio = Extract<PodcastWorkerMessage, { stage: "complete" }>;
type AudioState = {
  path?: string;
  stage: string;
  stopped: boolean;
  saving: boolean;
  checked: boolean;
  error: { message: string; invalidScript: boolean; rendered: boolean } | null;
};
const initial: AudioState = {
  stage: "",
  stopped: false,
  saving: false,
  checked: false,
  error: null,
};
const empty = createStore<AudioState>(() => initial);
function stopKey(key: string) {
  return "scient.podcast.stopped:" + key;
}
function wasStopped(key: string) {
  try {
    return localStorage.getItem(stopKey(key)) === "1";
  } catch {
    return false;
  }
}
function persistStopped(key: string | undefined, stopped: boolean) {
  if (!key) return;
  try {
    if (stopped) localStorage.setItem(stopKey(key), "1");
    else localStorage.removeItem(stopKey(key));
  } catch {
    /* The in-memory job still records the action. */
  }
}
function newJob(key: string) {
  return {
    store: createStore<AudioState>(() => ({ ...initial, stopped: wasStopped(key) })),
    views: 0,
    controller: undefined as AbortController | undefined,
    pending: null as RenderedAudio | null,
  };
}
const jobs = new Map<string, ReturnType<typeof newJob>>();
function getJob(key: string) {
  let job = jobs.get(key);
  if (!job) {
    job = newJob(key);
    jobs.set(key, job);
  }
  return job;
}

function releaseIfIdle(key: string, job: ReturnType<typeof newJob>) {
  if (!job.views && !job.controller && !job.pending && jobs.get(key) === job) jobs.delete(key);
}

function retainJob(key: string, job: ReturnType<typeof newJob>) {
  jobs.set(key, job);
  job.views++;
  return () => {
    job.views--;
    releaseIfIdle(key, job);
  };
}

export function usePodcastAudio(
  environmentId: EnvironmentId,
  cwd: string | undefined,
  version: PodcastVersion | undefined,
) {
  const gt = useGT();
  const listDirectory = useAtomCommand(projectEnvironment.listDirectory, { reportFailure: false });
  const writeTranscript = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const canSave = useAtomValue(projectEnvironment.savePodcast.permissionAtom(environmentId));
  const savePodcast = useAtomCommand(projectEnvironment.savePodcast, { reportFailure: false });
  const key = version && cwd ? JSON.stringify([environmentId, cwd, version.stem]) : undefined;
  const job = key ? getJob(key) : undefined;
  const state = useStore(job?.store ?? empty);
  const loadAudio = async (action: "lookup" | "generate") => {
    if (!version?.script || !cwd || !key) return;
    const job = getJob(key);
    if (job.controller) return;
    const { script: text, stem, settings: savedEpisode } = version;
    const controller = new AbortController();
    const { signal } = controller;
    job.controller = controller;
    const setStage = (stage: string) => job.store.setState({ stage });
    job.store.setState({ error: null });
    const output = "Podcasts/" + stem + ".mp3";
    if (action === "generate") setStage(gt("Checking for saved audio…"));
    const generate = async () => {
      signal.throwIfAborted();
      const existing = await listDirectory({
        environmentId,
        input: { cwd, relativeDirectory: "Podcasts", view: "ordinary" },
      });
      signal.throwIfAborted();
      const savedFiles =
        existing._tag === "Success"
          ? existing.value.entries
              .filter((entry) => entry.kind === "file")
              .map((entry) => entry.relativePath)
          : [];
      if (savedFiles.includes(output)) {
        const transcriptPath = "Podcasts/" + stem + ".md";
        if (!savedFiles.includes(transcriptPath)) {
          if (action === "lookup") return;
          job.store.setState({ stage: gt("Restoring transcript…"), saving: true });
          const restored = await writeTranscript({
            environmentId,
            input: {
              cwd,
              relativePath: transcriptPath,
              contents: text,
              createOnly: true,
              mutationId: randomUUID(),
            },
          });
          if (restored._tag !== "Success")
            throw new Error(gt("The MP3 is saved, but the transcript could not be restored."));
          refreshProjectFiles(environmentId, cwd);
        }
        job.pending = null;
        job.store.setState({ path: output });
        return;
      }
      if (action === "lookup") return;
      if (!job.pending) {
        await ensureClientSettingsHydrated();
        signal.throwIfAborted();
        const speech = getClientSettings().podcastSpeechModel;
        if (supportsPodcastModelManagement()) {
          setStage(gt("Checking the local speech model…"));
          const readiness = await readPodcastModelStatus(speech, signal);
          if (!readiness.ready) {
            setStage(gt("Downloading the local speech model…"));
            await downloadPodcastModel(speech, signal);
          }
        }
        signal.throwIfAborted();
        setStage(gt("Rendering audio…"));
        const worker = new Worker(new URL("./podcast.worker.ts", import.meta.url), {
          type: "module",
        });
        try {
          job.pending = await new Promise<RenderedAudio>((resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            worker.onerror = (event) =>
              reject(new Error(event.message || gt("The local podcast worker stopped.")));
            worker.onmessage = ({ data }: MessageEvent<PodcastWorkerMessage>) => {
              if (signal.aborted) return;
              if (data.stage === "complete") resolve(data);
              if (data.stage === "failed") {
                const failure = new Error(data.error);
                if (data.invalidScript) failure.name = "PodcastScriptError";
                reject(failure);
              }
              if (data.stage === "narrating") {
                setStage(
                  gt("Rendering audio {current} of {total}…", {
                    current: data.current,
                    total: data.total,
                  }),
                );
              }
            };
            const request: PodcastRequest = {
              speech,
              voice: savedEpisode.voice,
              ...(savedEpisode.secondVoice ? { secondVoice: savedEpisode.secondVoice } : {}),
              input: { script: text },
            };
            worker.postMessage(request, []);
          });
        } finally {
          worker.terminate();
        }
      }
      signal.throwIfAborted();
      const rendered = job.pending;
      job.store.setState({ stage: gt("Finishing save…"), saving: true });
      const result = await savePodcast({
        environmentId,
        input: { cwd, stem, audio: rendered.mp3, transcript: rendered.script },
      });
      if (result._tag !== "Success") {
        const cause = result._tag === "Failure" ? squashAtomCommandFailure(result) : undefined;
        const detail = cause instanceof Error ? cause.message : undefined;
        throw new Error(
          detail
            ? gt("Couldn’t save the podcast to the project. {detail}", { detail })
            : gt("Couldn’t save the podcast to the project."),
        );
      }
      job.pending = null;
      refreshProjectFiles(environmentId, cwd);
      job.store.setState({ path: result.value.audioPath });
    };
    try {
      if (navigator.locks)
        await navigator.locks.request("scient.podcast:" + key, { signal }, generate);
      else await generate();
    } catch (error) {
      if (!signal.aborted)
        job.store.setState({
          error: {
            message: error instanceof Error ? error.message : String(error),
            invalidScript: error instanceof Error && error.name === "PodcastScriptError",
            rendered: job.pending !== null,
          },
        });
    } finally {
      job.controller = undefined;
      job.store.setState({ stage: "", checked: true, saving: false });
      releaseIfIdle(key, job);
    }
  };

  const checkSavedAudio = useEffectEvent(() => {
    if (job && !job.store.getState().checked) void loadAudio("lookup");
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Retain the shared audio job while this view observes its version.
  useEffect(() => {
    if (!key || !job) return;
    const release = retainJob(key, job);
    if (version?.script) checkSavedAudio();
    return release;
  }, [key, job, version?.script]);
  return {
    ...state,
    canSave,
    pending: job?.pending,
    generate: () => {
      if (!canSave) return;
      persistStopped(key, false);
      job?.store.setState({ stopped: false });
      void loadAudio("generate");
    },
    stop: () => {
      if (!job?.controller || job.store.getState().saving) return;
      persistStopped(key, true);
      job.store.setState({ stopped: true });
      job.controller.abort();
    },
  };
}
