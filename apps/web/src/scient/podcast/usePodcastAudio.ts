import type { NarrationPreference } from "../voice/PodcastNarrationSettings";
import { parsePodcastDialogue } from "@t3tools/shared/podcastDialogue";
import {
  forgetPodcastRender,
  hasPendingPodcastResult,
  reportPodcastRender,
  usePodcastActivity,
} from "./podcastActivity";
import { useAtomValue } from "@effect/atom-react";
import {
  MAX_PODCAST_TRANSCRIPT_CHARACTERS,
  type EnvironmentId,
  type MessageId,
  WS_METHODS,
  type ProjectId,
  type PodcastJobState,
  type ProjectPodcastJobInput,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { connectionAtomRuntime } from "../../connection/runtime";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { useEffect, useEffectEvent } from "react";
import { createStore, useStore } from "zustand";
import { refreshProjectFiles } from "~/components/files/projectFilesQueryState";
import { useClientSettings, useClientSettingsHydrationStatus } from "~/hooks/useSettings";
import { languageLabel } from "~/lib/languageLabel";
import { randomUUID } from "~/lib/utils";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  downloadPodcastModel,
  readPodcastModelStatus,
  supportsPodcastModelManagement,
} from "./PodcastSpeechModelSetup";
import type { PodcastRequest, PodcastWorkerMessage, PodcastWorkerRequest } from "./podcastModels";
import { audioStem, type EpisodeSettings, type PodcastVersion } from "./podcastVersions";
import { writingPassages } from "./writingPassages";
import { formatPodcastDocument } from "./podcastDocument";
import { useCloudRecordingChoices } from "../voice/cloudDictation";
import {
  podcastCloudProviderNames,
  podcastGrokInstance,
  podcastNarratorIssue,
  resolvePodcastNarrator,
} from "./podcastNarrator";

import { useEnvironmentProviders } from "~/state/environments";

export const narratePassage = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "voice:narrate",
  tag: WS_METHODS.voiceNarrate,
  concurrency: { mode: "parallel" },
});
type RenderedAudio = Extract<PodcastWorkerMessage, { stage: "complete" }>;
type AudioState = {
  path?: string | undefined;
  missingTranscript: boolean;
  stage: string;
  progress?: { completed: number; total?: number } | undefined;
  stopped: boolean;
  saving: boolean;
  checked: boolean;
  server?: PodcastJobState | undefined;
  error: { message: string; lookup: boolean; invalidScript: boolean; rendered: boolean } | null;
};
const initial: AudioState = {
  stage: "",
  stopped: false,
  saving: false,
  checked: false,
  missingTranscript: false,
  error: null,
};
const empty = createStore<AudioState>(() => initial);
const activeServerJob = (state: PodcastJobState | undefined) =>
  state?.phase === "queued" || state?.phase === "narrating" || state?.phase === "saving";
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
    pendingTranscript: undefined as string | undefined,
    lookup: undefined as Promise<void> | undefined,
  };
}
// A renderer hot update must keep the store and controller owned by an in-flight render.
const jobs: Map<string, ReturnType<typeof newJob>> = import.meta.hot?.data.podcastJobs ?? new Map();
if (import.meta.hot) import.meta.hot.data.podcastJobs = jobs;
function getJob(key: string) {
  let job = jobs.get(key);
  if (!job) {
    job = newJob(key);
    jobs.set(key, job);
  }
  return job;
}

function releaseIfIdle(ref: ScopedThreadRef | null, key: string, job: ReturnType<typeof newJob>) {
  if (
    !job.views &&
    !job.controller &&
    !job.pending &&
    !(job.store.getState().error && (ref === null || hasPendingPodcastResult(ref, key))) &&
    jobs.get(key) === job
  )
    jobs.delete(key);
}

function retainJob(ref: ScopedThreadRef | null, key: string, job: ReturnType<typeof newJob>) {
  jobs.set(key, job);
  job.views++;
  return () => {
    job.views--;
    releaseIfIdle(ref, key, job);
  };
}

const loadNarration = () => import("./renderNarration");

async function followWritingPassages(
  ref: ScopedThreadRef,
  messageId: MessageId,
  signal: AbortSignal,
  read: (draft: { script: string; final: boolean }) => Promise<void>,
) {
  for await (const draft of writingPassages(ref, messageId, signal)) await read(draft);
}

export function usePodcastAudio(
  owner: ScopedThreadRef | EnvironmentId,
  cwd: string | undefined,
  version: PodcastVersion | undefined,
  projectId: ProjectId | undefined,
  reportThreadActivity = true,
  narration?: Partial<NarrationPreference>,
  draftLanguage?: PodcastVersion["settings"]["language"],
  documentOptions?: {
    savedTranscript?: string;
    browseNarrators?: boolean;
  },
) {
  const threadRef = typeof owner === "string" ? null : owner;
  const environmentId = typeof owner === "string" ? owner : owner.environmentId;
  const providers = useEnvironmentProviders().get(environmentId);
  const canNarrate = useAtomValue(narratePassage.permissionAtom(environmentId));
  const phononInstance =
    projectId && canNarrate
      ? providers?.find((p) => {
          const version = p.installedVersion === undefined ? p.version : p.installedVersion;
          return (
            p.enabled &&
            p.installed &&
            p.driver === "scient" &&
            version &&
            compareSemverVersions(version, "0.2.0") >= 0
          );
        })?.instanceId
      : undefined;
  const hydration = useClientSettingsHydrationStatus();
  const preference = useClientSettings((s): NarrationPreference => ({
    podcastSpeechModel: s.podcastSpeechModel,
    ...(s.podcastNarrationEngine ? { podcastNarrationEngine: s.podcastNarrationEngine } : {}),
    ...(s.podcastCloudSelection ? { podcastCloudSelection: s.podcastCloudSelection } : {}),
    ...narration,
  }));
  const grokInstance = projectId && canNarrate ? podcastGrokInstance(providers) : undefined;
  const narrator = resolvePodcastNarrator(preference, environmentId, phononInstance, grokInstance);
  const cloudChoices = useCloudRecordingChoices(
    narrator.kind === "cloud" || documentOptions?.browseNarrators ? environmentId : null,
  );
  const narrate = useAtomCommand(narratePassage, { reportFailure: false });
  const gt = useGT();
  const issueForLanguage = (language: PodcastVersion["settings"]["language"]) => {
    if (hydration !== "ready")
      return hydration === "failed" ? "settings-failed" : "checking-settings";
    return podcastNarratorIssue(narrator, language, cloudChoices, {
      hasProject: Boolean(projectId),
      canNarrateRemotely: canNarrate,
    });
  };
  const narratorName =
    narrator.kind === "cloud"
      ? podcastCloudProviderNames[narrator.provider]
      : narrator.kind === "phonon" || narrator.kind === "phonon-unavailable"
        ? "Phonon"
        : narrator.kind === "grok" || narrator.kind === "grok-unavailable"
          ? "Grok"
          : "Kokoro";
  const issueMessage = (
    issue: ReturnType<typeof issueForLanguage>,
    language: PodcastVersion["settings"]["language"],
  ) => {
    switch (issue) {
      case "checking-settings":
        return gt`Loading narration settings…`;
      case "settings-failed":
        return gt`Couldn’t load narration settings.`;
      case "off":
        return gt`Narration is off. Choose a narrator to generate audio.`;
      case "chatgpt-unsupported":
        return gt`ChatGPT sign-in supports dictation. Choose a local narrator or an API key for podcasts.`;
      case "phonon-unavailable":
        return gt`Phonon requires Scient Agent 0.2.0 or later enabled on this device and permission to use it.`;
      case "grok-unavailable":
        return gt`Grok narration requires Scient Agent 0.2.0 or later, signed in to Grok on this device.`;
      case "cloud-unselected":
        return gt`Choose a cloud narrator connected to this environment.`;
      case "language":
        return gt`${{ narrator: narratorName }} can’t narrate in ${{ language: languageLabel(language, navigator.language) }}. Choose another narrator or language.`;
      case "project":
        return gt`Select a project to use cloud narration.`;
      case "permission":
        return gt`You don’t have permission to use cloud narration in this environment.`;
      case "checking-key":
        return gt`Checking the ${{ provider: narratorName }} API key…`;
      case "key-check-failed":
        return gt`Couldn’t check the ${{ provider: narratorName }} API key.`;
      case "key-disconnected":
        return gt`The ${{ provider: narratorName }} API key is disconnected. Reconnect it or choose another narrator.`;
      case "cloud-unsupported":
        return gt`This cloud engine only supports transcription. Choose another narrator.`;
      case null:
        return null;
    }
  };
  const language = draftLanguage ?? version?.settings.language ?? "en";
  const narratorIssue = issueForLanguage(language);
  const unavailable = issueMessage(narratorIssue, language);
  const listDirectory = useAtomCommand(projectEnvironment.listDirectory, { reportFailure: false });
  const writeTranscript = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const canSave = useAtomValue(projectEnvironment.savePodcast.permissionAtom(environmentId));
  const savePodcast = useAtomCommand(projectEnvironment.savePodcast, { reportFailure: false });
  const podcastJob = useAtomCommand(projectEnvironment.podcastJob, { reportFailure: false });
  const readTranscript = useAtomCommand(projectEnvironment.readFileOrdered, {
    reportFailure: false,
  });
  const key = version && cwd ? JSON.stringify([environmentId, cwd, version.stem]) : undefined;
  const job = key ? getJob(key) : undefined;
  const state = useStore(job?.store ?? empty);
  const renderStatus = usePodcastActivity(threadRef).renders.find(
    (item) => item.key === key,
  )?.status;
  const backgroundRender = renderStatus === "rendering" && !state.path && !state.error;
  const applyServerState = (job: ReturnType<typeof newJob>, server: PodcastJobState) => {
    const working = activeServerJob(server);
    const path = server.phase === "ready" ? server.audioPath : undefined;
    if (path && path !== job.store.getState().path && cwd) refreshProjectFiles(environmentId, cwd);
    job.store.setState({
      server,
      path,
      checked: true,
      missingTranscript: false,
      stopped: server.phase === "stopped",
      saving: server.phase === "saving",
      stage:
        server.phase === "queued"
          ? gt`Waiting for the project narrator…`
          : server.phase === "saving"
            ? gt`Finishing save…`
            : working
              ? gt`Generating podcast audio…`
              : "",
      progress:
        working && server.phase !== "saving"
          ? { completed: server.completed, total: server.total }
          : undefined,
      error:
        (server.phase === "failed" || server.phase === "interrupted") && server.message
          ? {
              message: server.message,
              lookup: false,
              rendered: Boolean(server.audioStaged),
              invalidScript: Boolean(server.invalidScript),
            }
          : null,
    });
  };
  const serverTarget =
    projectId && cwd && version?.scriptVersionId
      ? { projectId, cwd, stem: version.stem, versionId: version.scriptVersionId }
      : undefined;
  const loadAudio = async (
    action: "lookup" | "generate" | "restore",
    writing?: {
      ref: ScopedThreadRef;
      messageId: MessageId;
      stem: string;
      number: number;
      settings: EpisodeSettings;
    },
    savedVersion = version,
    continuation?: { remainder?: Promise<string>; signal: AbortSignal },
  ) => {
    const episode = writing ?? savedVersion;
    if (!episode || !cwd || (action !== "lookup" && !writing && !savedVersion?.script)) return;
    const ref = writing?.ref ?? threadRef;
    const key = JSON.stringify([environmentId, cwd, episode.stem]);
    const lookup = jobs.get(key)?.lookup;
    // A fast writer can finish before startTurn returns and trigger the panel’s file lookup.
    // The render checks the project again and reports its own lookup failures.
    if (action === "generate" && lookup) await lookup.catch(() => undefined);
    const job = getJob(key);
    if (job.controller || (job.pending && action !== "generate")) return;
    const { stem, settings: savedEpisode } = episode;
    const target =
      !writing && projectId && savedVersion?.scriptVersionId
        ? { projectId, cwd, stem, versionId: savedVersion.scriptVersionId }
        : undefined;
    const transcriptContents = (script: string) => {
      if (documentOptions?.savedTranscript !== undefined) return documentOptions.savedTranscript;
      if (!documentOptions || !savedVersion) return script;
      const document = formatPodcastDocument({ ...savedVersion, script });
      if (document.length > MAX_PODCAST_TRANSCRIPT_CHARACTERS)
        throw new Error(gt`The script and its settings exceed the podcast file limit.`);
      return document;
    };
    let text = writing ? "" : (savedVersion?.script ?? "");
    let remainingScript = continuation?.remainder;
    const controller = new AbortController();
    const { signal } = controller;
    const cancelNarration = () => {
      if (!job.store.getState().saving) controller.abort(continuation?.signal.reason);
    };
    if (continuation?.signal.aborted) cancelNarration();
    else continuation?.signal.addEventListener("abort", cancelNarration, { once: true });
    job.controller = controller;
    const setStage = (stage: string) => job.store.setState({ stage, progress: undefined });
    const reportProgress = (completed: number, total?: number) =>
      job.store.setState({
        stage:
          total !== undefined || completed > 0
            ? gt`Generating podcast audio…`
            : gt`Preparing podcast audio…`,
        progress: { completed, ...(total !== undefined ? { total } : {}) },
      });
    job.store.setState({ error: null });
    const output = "Podcasts/" + stem + ".mp3";
    if (writing)
      reportPodcastRender(writing.ref, { key, stem, number: episode.number, status: "rendering" });
    if (action === "generate" && !job.pending) setStage(gt`Checking for saved audio…`);
    let checkingFiles = !job.pending;
    let remoteHandled = false;
    const submitRemote = async (input: Extract<ProjectPodcastJobInput, { transcript: string }>) => {
      signal.throwIfAborted();
      // Once sent, a Stop waits for admission to acknowledge the request, then cancels the server job.
      const result = await podcastJob({ environmentId, input });
      if (result._tag !== "Success") throw squashAtomCommandFailure(result);
      if (!result.value) throw new Error(gt`The project did not start the narration job.`);
      let server = result.value;
      if (signal.aborted && activeServerJob(server)) {
        const { projectId, cwd, stem, versionId } = input;
        const cancelled = await podcastJob({
          environmentId,
          input: { action: "cancel", projectId, cwd, stem, ...(versionId ? { versionId } : {}) },
        });
        if (cancelled._tag === "Success" && cancelled.value) server = cancelled.value;
      }
      remoteHandled = true;
      applyServerState(job, server);
      refreshProjectFiles(environmentId, cwd);
    };
    const checkSavedFiles = async () => {
      signal.throwIfAborted();
      if (target) {
        const status = await podcastJob(
          { environmentId, input: { ...target, action: "status" } },
          { signal },
        );
        if (status._tag !== "Success") throw squashAtomCommandFailure(status);
        if (status.value) {
          checkingFiles = false;
          applyServerState(job, status.value);
          remoteHandled =
            action !== "generate" ||
            status.value.phase === "ready" ||
            activeServerJob(status.value);
          return remoteHandled;
        }
      }
      const existing = await listDirectory(
        {
          environmentId,
          input: { cwd, relativeDirectory: "Podcasts", view: "ordinary" },
        },
        { signal },
      );
      signal.throwIfAborted();
      if (existing._tag !== "Success") {
        const root = await listDirectory(
          {
            environmentId,
            input: { cwd, relativeDirectory: "", view: "ordinary" },
          },
          { signal },
        );
        signal.throwIfAborted();
        if (
          root._tag !== "Success" ||
          !root.value.complete ||
          root.value.entries.some((entry) => entry.relativePath === "Podcasts")
        ) {
          throw new Error(gt`Couldn’t check the project for saved audio.`);
        }
      } else if (!existing.value.complete) {
        throw new Error(gt`Couldn’t check all files in the Podcasts folder.`);
      }
      checkingFiles = false;
      const savedFiles =
        existing._tag === "Success"
          ? existing.value.entries
              .filter((entry) => entry.kind === "file")
              .map((entry) => entry.relativePath)
          : [];
      if (savedFiles.includes(output)) {
        const transcriptPath = "Podcasts/" + stem + ".md";
        const missingTranscript = !savedFiles.includes(transcriptPath);
        job.store.setState({ path: output, missingTranscript });
        if (missingTranscript && action === "restore") {
          job.store.setState({ stage: gt`Restoring transcript…`, saving: true });
          const restored = await writeTranscript({
            environmentId,
            input: {
              cwd,
              relativePath: transcriptPath,
              contents: transcriptContents(text),
              createOnly: true,
              mutationId: randomUUID(),
            },
          });
          if (restored._tag !== "Success")
            throw new Error(gt`The MP3 is saved, but the transcript could not be restored.`);
          job.store.setState({ missingTranscript: false });
          refreshProjectFiles(environmentId, cwd);
        }
        return true;
      }
      job.store.setState({ path: undefined, missingTranscript: false });
      return false;
    };
    const generate = async () => {
      if (!job.pending && (await checkSavedFiles())) return;
      if (action !== "generate") return;
      if (!job.pending) {
        signal.throwIfAborted();
        if (target && job.store.getState().server?.audioStaged) {
          return submitRemote({
            ...target,
            action: "retry-save",
            transcript: transcriptContents(text),
          });
        }
        const language = savedEpisode.language;
        const issue = issueMessage(issueForLanguage(language), language);
        if (issue) throw new Error(issue);
        const localModel =
          narrator.kind === "kokoro"
            ? narrator.model
            : narrator.kind === "phonon"
              ? narrator.fallback
              : undefined;
        const engine =
          narrator.kind === "phonon" || narrator.kind === "grok"
            ? { provider: narrator.kind, engineId: narrator.engineId }
            : narrator.kind === "cloud"
              ? narrator
              : undefined;
        if (target && remainingScript) {
          const remainder = await remainingScript;
          if (savedEpisode.secondVoice) {
            parsePodcastDialogue(text, false);
            parsePodcastDialogue(remainder, false);
          }
          text += "\n\n" + remainder;
          remainingScript = undefined;
        }
        if (target && engine) {
          return submitRemote({
            ...target,
            action: "start",
            transcript: transcriptContents(text),
            narrator: {
              provider: engine.provider,
              engineId: engine.engineId,
              language,
              dual: Boolean(savedEpisode.secondVoice),
              ...(savedEpisode.reverseVoices ? { reverseVoices: true } : {}),
              ...(savedEpisode.phononVoice ? { phononVoice: savedEpisode.phononVoice } : {}),
              ...(savedEpisode.secondPhononVoice
                ? { secondPhononVoice: savedEpisode.secondPhononVoice }
                : {}),
            },
          });
        }
        if (target && !engine && !job.pending) {
          signal.throwIfAborted();
          const relativePath = "Podcasts/" + stem + ".md";
          const contents = transcriptContents(text);
          const current = await readTranscript(
            {
              environmentId,
              input: { cwd, relativePath, allowMissing: true },
            },
            { signal },
          );
          if (current._tag !== "Success") throw squashAtomCommandFailure(current);
          if (current.value.exists === false) {
            const saved = await writeTranscript(
              {
                environmentId,
                input: { cwd, relativePath, contents, createOnly: true, mutationId: randomUUID() },
              },
              { signal },
            );
            if (saved._tag !== "Success") throw squashAtomCommandFailure(saved);
            refreshProjectFiles(environmentId, cwd);
          } else if (current.value.truncated || current.value.contents !== contents) {
            throw new Error(gt`A different script already exists at this episode’s path.`);
          }
        }
        if (engine) {
          const { createNarrationTrack, renderNarration } = await loadNarration();
          let phononFailed = false;
          const synthesize = async (passage: string, speaker: "first" | "second") => {
            if (!projectId) throw new Error(gt`Select a narration engine for this environment.`);
            const voice =
              engine.provider === "phonon"
                ? speaker === "first"
                  ? savedEpisode.phononVoice
                  : savedEpisode.secondPhononVoice
                : undefined;
            const result = await narrate(
              {
                environmentId,
                input: {
                  projectId,
                  engineId: engine.engineId,
                  provider: engine.provider,
                  language,
                  text: passage,
                  ...(voice ? { phononVoice: voice } : {}),
                  speaker: savedEpisode.reverseVoices
                    ? speaker === "first"
                      ? "second"
                      : "first"
                    : speaker,
                },
              },
              { signal },
            );
            if (result._tag !== "Success") {
              phononFailed = engine.provider === "phonon";
              throw squashAtomCommandFailure(result);
            }
            return Uint8Array.from(result.value.audio).buffer;
          };
          const dual = Boolean(savedEpisode.secondVoice);
          if (writing) {
            if (engine.provider !== "phonon")
              throw new Error(gt`Select Phonon to narrate while writing.`);
            const track = await createNarrationTrack();
            reportProgress(0);
            await followWritingPassages(writing.ref, writing.messageId, signal, async (draft) => {
              if (draft.final) text = draft.script;
              if (phononFailed) return;
              try {
                await track.update(
                  draft.script,
                  dual,
                  draft.final,
                  signal,
                  draft.final ? reportProgress : (completed) => reportProgress(completed),
                  synthesize,
                );
              } catch (error) {
                signal.throwIfAborted();
                if (!localModel || !phononFailed) throw error;
                setStage(gt`Waiting for the script to finish before using Kokoro…`);
              }
            });
            if (!phononFailed) job.pending = await track.finish(text);
          } else {
            try {
              job.pending = await renderNarration(
                text,
                dual,
                signal,
                reportProgress,
                synthesize,
                remainingScript && {
                  remainder: remainingScript,
                  onOpeningProgress: (current) => reportProgress(current),
                },
              );
            } catch (error) {
              signal.throwIfAborted();
              if (!localModel || !phononFailed) throw error;
            }
          }
        } else if (writing) {
          throw new Error(gt`Phonon is unavailable. Review the finished script to generate audio.`);
        }
        if (!job.pending) {
          const speech = localModel;
          if (!speech) throw new Error(gt`No local fallback narrator is selected.`);
          if (supportsPodcastModelManagement()) {
            setStage(gt`Checking Kokoro…`);
            const readiness = await readPodcastModelStatus(speech, signal);
            if (!readiness.ready) {
              setStage(gt`Downloading Kokoro…`);
              await downloadPodcastModel(speech, signal);
            }
          }
          signal.throwIfAborted();
          reportProgress(0);
          const worker = new Worker(new URL("./podcast.worker.ts", import.meta.url), {
            type: "module",
          });
          job.pending = await new Promise<RenderedAudio>((resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            worker.onerror = (event) =>
              reject(new Error(event.message || gt`The local podcast worker stopped.`));
            worker.onmessage = ({ data }: MessageEvent<PodcastWorkerMessage>) => {
              if (signal.aborted) return;
              if (data.stage === "complete") resolve(data);
              if (data.stage === "failed") {
                const failure = new Error(data.error);
                if (data.invalidScript) failure.name = "PodcastScriptError";
                reject(failure);
              }
              if (data.stage === "narrating") {
                reportProgress(data.current, data.total);
              }
            };
            const request: PodcastRequest = {
              speech,
              language,
              voice: savedEpisode.voice,
              ...(savedEpisode.secondVoice ? { secondVoice: savedEpisode.secondVoice } : {}),
              input: { script: text, ...(remainingScript ? { continued: true } : {}) },
            };
            worker.postMessage(request, []);
            if (remainingScript) {
              void remainingScript.then((append) => {
                if (!signal.aborted)
                  worker.postMessage({ append } satisfies PodcastWorkerRequest, []);
              }, reject);
            }
          }).finally(() => worker.terminate());
        }
      }
      signal.throwIfAborted();
      const rendered = job.pending;
      const transcript = job.pendingTranscript ?? transcriptContents(rendered.script);
      job.pendingTranscript = transcript;
      job.store.setState({ stage: gt`Finishing save…`, progress: undefined, saving: true });
      const result = await savePodcast({
        environmentId,
        input: { cwd, stem, audio: rendered.mp3, transcript },
      });
      if (result._tag !== "Success") {
        const cause = result._tag === "Failure" ? squashAtomCommandFailure(result) : undefined;
        if (
          cause &&
          typeof cause === "object" &&
          "failure" in cause &&
          cause.failure === "path_exists"
        ) {
          const path =
            "relativePath" in cause && typeof cause.relativePath === "string"
              ? cause.relativePath
              : output;
          throw new Error(
            gt`${{ path }} already exists with different contents. Move it aside in Files, then retry saving.`,
          );
        }
        const detail = cause instanceof Error ? cause.message : undefined;
        throw new Error(
          detail
            ? gt`Couldn’t save the podcast to the project. ${{ detail }}`
            : gt`Couldn’t save the podcast to the project.`,
        );
      }
      job.pending = null;
      job.pendingTranscript = undefined;
      refreshProjectFiles(environmentId, cwd);
      job.store.setState({ path: result.value.audioPath, missingTranscript: false });
    };
    const renderOrLookUp = async () => {
      const operation = navigator.locks
        ? navigator.locks.request("scient.podcast:" + key, { signal }, generate)
        : generate();
      if (action === "lookup") job.lookup = operation;
      await operation;
    };
    await renderOrLookUp()
      .catch((error: unknown) => {
        if (!signal.aborted)
          job.store.setState({
            error: {
              message: error instanceof Error ? error.message : String(error),
              lookup: checkingFiles,
              invalidScript: error instanceof Error && error.name === "PodcastScriptError",
              rendered: job.pending !== null,
            },
          });
      })
      .finally(() => {
        if (signal.aborted && action === "generate" && job.pendingTranscript === undefined)
          job.pending = null;
        continuation?.signal.removeEventListener("abort", cancelNarration);
        if (action === "lookup") job.lookup = undefined;
        job.controller = undefined;
        if (!remoteHandled)
          job.store.setState({ stage: "", progress: undefined, checked: true, saving: false });
        if (action === "generate" && reportThreadActivity && ref) {
          if (signal.aborted) forgetPodcastRender(ref, stem);
          else
            reportPodcastRender(ref, {
              key,
              stem,
              number: episode.number,
              status: job.store.getState().path ? "ready" : "failed",
            });
        }
        releaseIfIdle(ref, key, job);
      });
  };

  const checkSavedAudio = useEffectEvent((renderFinished: boolean) => {
    if (!job) return;
    const saved = job.store.getState();
    if (!saved.checked || (renderFinished && !saved.path)) void loadAudio("lookup");
  });
  const checkServerJob = useEffectEvent(async (signal: AbortSignal) => {
    if (!job || !serverTarget || job.controller || job.store.getState().path) return;
    const result = await podcastJob(
      {
        environmentId,
        input: { ...serverTarget, action: "status" },
      },
      { signal },
    );
    if (!signal.aborted && !job.controller && result._tag === "Success" && result.value)
      applyServerState(job, result.value);
  });
  const watchesServer = serverTarget !== undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observe project jobs owned by another window or restored after restart.
  useEffect(() => {
    if (!key || !watchesServer) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const next = () =>
      checkServerJob(controller.signal).finally(() => {
        if (!controller.signal.aborted) timer = setTimeout(() => void next(), 2000);
      });
    timer = setTimeout(() => void next(), 2000);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, watchesServer]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Retain the shared audio job while this view observes its version.
  useEffect(() => {
    if (!key || !job) return;
    return retainJob(threadRef, key, job);
  }, [key, job, threadRef]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Discover saved audio when the script appears or a background render finishes.
  useEffect(() => {
    if (key) checkSavedAudio(renderStatus === "ready");
  }, [key, renderStatus]);
  return {
    ...state,
    stage: state.stage || (backgroundRender ? gt`Rendering audio for this version…` : ""),
    canStop: Boolean(
      state.stage && (job?.controller || activeServerJob(state.server)) && !state.saving,
    ),
    canSave,
    usesPhonon: narrator.kind === "phonon",
    narrator,
    narratorIssue,
    cloudChoices,
    unavailable,
    canGenerate: canSave && (!unavailable || Boolean(job?.pending || state.server?.audioStaged)),
    pending: job?.pending,
    narrateWhileWriting: (
      ref: ScopedThreadRef,
      messageId: MessageId,
      revision: boolean,
      number: number,
      settings: EpisodeSettings,
    ) => {
      if (!canSave || narrator.kind !== "phonon" || issueForLanguage(settings.language)) return;
      void loadAudio("generate", {
        ref,
        messageId,
        stem: audioStem(revision ? messageId : ref.threadId),
        number,
        settings,
      });
    },
    renderScript: (
      episode: PodcastVersion,
      continuation?: { remainder?: Promise<string>; signal: AbortSignal },
    ) => loadAudio("generate", undefined, episode, continuation),
    retryLookup: () => void loadAudio("lookup"),
    restore: () => {
      if (canSave) void loadAudio("restore");
    },
    generate: () => {
      if (
        !canSave ||
        !version ||
        !key ||
        !job ||
        version.oversized ||
        (unavailable && !job.pending && !job.store.getState().server?.audioStaged)
      )
        return;
      if (reportThreadActivity && threadRef) {
        reportPodcastRender(threadRef, {
          key,
          number: version.number,
          stem: version.stem,
          status: "rendering",
        });
      }
      persistStopped(key, false);
      job?.store.setState({ stopped: false });
      void loadAudio("generate");
    },
    stop: () => {
      if (job && serverTarget && activeServerJob(job.store.getState().server)) {
        if (job.store.getState().saving) return;
        void podcastJob({ environmentId, input: { ...serverTarget, action: "cancel" } }).then(
          (result) => {
            if (result._tag === "Success" && result.value) applyServerState(job, result.value);
          },
        );
        return;
      }
      if (!job?.controller || job.store.getState().saving) return;
      persistStopped(key, true);
      job.store.setState({ stopped: true });
      job.controller.abort();
    },
  };
}
