import { randomUUID } from "~/lib/utils";
import { PODCAST_UPLOAD_CHUNK_BYTES, MAX_PODCAST_AUDIO_BYTES } from "@t3tools/contracts/project";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  PodcastJobEvent,
  PodcastJobState,
  ProjectPodcastJobInput,
} from "@t3tools/contracts/project";
import { pairPodcastFiles } from "@t3tools/shared/podcastFiles";
import { createStore, type StoreApi } from "zustand";

/** The project's job RPCs, bound to its environment and main workspace. */
export type PodcastJobClient = {
  /** Resolves to the job's state, or null when the episode has no job; rejects with a message. */
  readonly job: (
    input: ProjectPodcastJobInput,
    signal?: AbortSignal,
  ) => Promise<PodcastJobState | null>;
  /** File names in the Podcasts folder, none when it does not exist; rejects with a message. */
  readonly listPodcasts: (signal: AbortSignal) => Promise<readonly string[]>;
  /** Reloads the project's file views. */
  readonly refresh: () => void;
};

type DesktopPublication = Extract<ProjectPodcastJobInput, { action: "publish-local" }>;

// Editing a Markdown file in place can preserve both its stem and version ID.
export function pendingPodcastAudio(state: EpisodeState, transcript: string) {
  return state.pendingAudio?.transcript === transcript ? state.pendingAudio : undefined;
}

export type EpisodeState = {
  pendingAudio?: DesktopPublication | undefined;
  /** A status lookup or request has settled. */
  checked: boolean;
  /** The saved MP3, relative to the project's main workspace. */
  path: string | undefined;
  server: PodcastJobState | undefined;
  requesting: "start" | "cancel" | undefined;
  lookupError: string | undefined;
  requestError: string | undefined;
  local:
    | {
        controller: AbortController;
        progress?: { completed: number; total: number };
        previewUrl?: string;
      }
    | undefined;
};
type Target = { projectId: ProjectId; stem: string; versionId?: string };
type Episode = {
  store: StoreApi<EpisodeState>;
  project: string;
  target: Target;
  views: number;
  lookup: AbortController | undefined;
  /** Job events received; a reply sent before a newer event carries an older state. */
  events: number;
  /** The project's events resumed while a request was pending; check the job once it settles. */
  reconcile: boolean;
};

const initial: EpisodeState = {
  checked: false,
  path: undefined,
  server: undefined,
  requesting: undefined,
  lookupError: undefined,
  requestError: undefined,
  local: undefined,
};
export const emptyEpisode = createStore<EpisodeState>(() => initial);
const episodes = new Map<string, Episode>();
const movingEpisodes = new Set<string>();

export const isActivePodcastJob = (state: PodcastJobState | undefined) =>
  state?.phase === "queued" || state?.phase === "narrating" || state?.phase === "saving";
const projectKey = (environmentId: EnvironmentId, projectId: ProjectId) =>
  JSON.stringify([environmentId, projectId]);
const podcastEpisodeKey = (environmentId: EnvironmentId, target: Target) =>
  JSON.stringify([environmentId, target.projectId, target.stem, target.versionId ?? null]);
const episodeFileKey = (environmentId: EnvironmentId, projectId: ProjectId, stem: string) =>
  JSON.stringify([environmentId, projectId, stem.toLowerCase()]);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const isPodcastFileMovePending = (
  environmentId: EnvironmentId,
  projectId: ProjectId,
  stem: string,
) => movingEpisodes.has(episodeFileKey(environmentId, projectId, stem));

/** Covers desktop rendering and jobs whose request has not reached the server yet. */
export function beginPodcastFileMove(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  stems: readonly string[],
) {
  const keys = new Set(stems.map((stem) => episodeFileKey(environmentId, projectId, stem)));
  if ([...keys].some((key) => movingEpisodes.has(key))) return undefined;
  const project = projectKey(environmentId, projectId);
  for (const episode of episodes.values()) {
    if (
      episode.project === project &&
      keys.has(episodeFileKey(environmentId, projectId, episode.target.stem))
    ) {
      const state = episode.store.getState();
      if (state.local || state.requesting) return undefined;
    }
  }
  for (const key of keys) movingEpisodes.add(key);
  return () => {
    for (const key of keys) movingEpisodes.delete(key);
  };
}

export function podcastEpisode(environmentId: EnvironmentId, target: Target) {
  const key = podcastEpisodeKey(environmentId, target);
  let episode = episodes.get(key);
  if (!episode) {
    episode = {
      store: createStore<EpisodeState>(() => initial),
      project: projectKey(environmentId, target.projectId),
      target,
      views: 0,
      lookup: undefined,
      events: 0,
      reconcile: false,
    };
    episodes.set(key, episode);
  }
  return { key, episode };
}

// Keep the latest failed render across navigation, without accumulating abandoned MP3s.
let lastFailedKey: string | undefined;
function release(key: string, episode: Episode) {
  if (!episode.views && !episode.store.getState().requesting && episodes.get(key) === episode) {
    episode.lookup?.abort();
    episode.lookup = undefined;
    if (episode.store.getState().pendingAudio) {
      if (lastFailedKey && lastFailedKey !== key) {
        const previous = episodes.get(lastFailedKey);
        if (previous && !previous.views && !previous.store.getState().requesting)
          episodes.delete(lastFailedKey);
      }
      lastFailedKey = key;
      return;
    }
    if (lastFailedKey === key) lastFailedKey = undefined;
    episodes.delete(key);
  }
}

/** Keeps the episode's state while a view shows it. */
export function retainPodcastEpisode(key: string, episode: Episode) {
  // A view can mount after another view's release dropped the entry it rendered with.
  if (!episodes.has(key)) episodes.set(key, episode);
  episode.views++;
  return () => {
    episode.views--;
    release(key, episode);
  };
}

function applyServerState(episode: Episode, server: PodcastJobState, client: PodcastJobClient) {
  // The server's report is newer than any lookup still running.
  episode.lookup?.abort();
  const path = server.phase === "ready" ? server.audioPath : undefined;
  const previous = episode.store.getState();
  episode.store.setState({
    server,
    path,
    ...(path || server.audioStaged ? { pendingAudio: undefined } : {}),
    checked: true,
    lookupError: undefined,
    // A failed request stays visible until a job it did not start supersedes it.
    ...(isActivePodcastJob(server) || path ? { requestError: undefined } : {}),
  });
  if (path && path !== previous.path) client.refresh();
}

/** Reads the episode's job, or its saved MP3 when it has no job. */
export async function lookUpPodcastEpisode(episode: Episode, client: PodcastJobClient) {
  episode.lookup?.abort();
  const controller = new AbortController();
  const { signal } = controller;
  episode.lookup = controller;
  const events = episode.events;
  try {
    const status = await client.job({ ...episode.target, action: "status" }, signal);
    if (signal.aborted || episode.events !== events) return;
    if (status) return applyServerState(episode, status, client);
    // An MP3 without a job record was added by hand or by an agent.
    const names = await client.listPodcasts(signal);
    if (signal.aborted) return;
    const audio = episodeAudio(names, episode.target.stem);
    episode.store.setState({
      checked: true,
      ...(audio ? { pendingAudio: undefined } : {}),
      path: audio ? "Podcasts/" + audio : undefined,
      server: undefined,
      lookupError: undefined,
    });
  } catch (error) {
    if (!signal.aborted) episode.store.setState({ checked: true, lookupError: message(error) });
  } finally {
    if (episode.lookup === controller) episode.lookup = undefined;
  }
}

/** Looks the episode up unless its state is already known, or a lookup is already reading it. */
export function checkPodcastEpisode(episode: Episode, client: PodcastJobClient) {
  const current = episode.store.getState();
  if (episode.lookup || current.requesting || current.path || isActivePodcastJob(current.server))
    return;
  void lookUpPodcastEpisode(episode, client);
}

async function publishDesktopAudio(client: PodcastJobClient, input: DesktopPublication) {
  const { audio, projectId, stem, versionId, transcript, narrator } = input;
  if (audio.length <= PODCAST_UPLOAD_CHUNK_BYTES) return client.job(input);
  if (audio.length > MAX_PODCAST_AUDIO_BYTES)
    throw new Error("The recording exceeds the podcast file limit.");
  const target = {
    projectId,
    stem,
    ...(versionId ? { versionId } : {}),
    uploadId: randomUUID(),
  };
  // Keep individual requests shorter than the connection supervisor's silence threshold.
  const minimum = 32 * 1024;
  let limit = minimum;
  for (let offset = 0; offset < audio.length;) {
    const chunk = audio.subarray(offset, offset + limit);
    const start = performance.now();
    await client.job({ ...target, action: "upload-local", offset, chunk });
    offset += chunk.length;
    const elapsed = performance.now() - start;
    if (elapsed < 700) limit = Math.min(limit * 2, PODCAST_UPLOAD_CHUNK_BYTES);
    else if (elapsed > 1500) limit = Math.max(minimum, limit / 2);
  }
  return client.job({
    ...target,
    action: "publish-upload",
    size: audio.length,
    transcript,
    narrator,
  });
}

export async function sendPodcastJob(
  key: string,
  episode: Episode,
  client: PodcastJobClient,
  input: Extract<ProjectPodcastJobInput, { action: "start" | "cancel" | "publish-local" }>,
  noJob: string,
) {
  episode.lookup?.abort();
  const events = episode.events;
  episode.store.setState({
    ...(input.action === "publish-local" ? { pendingAudio: input } : {}),
    requesting: input.action === "cancel" ? "cancel" : "start",
    requestError: undefined,
  });
  let reconcile: boolean;
  let response: PodcastJobState | null = null;
  try {
    const state =
      input.action === "publish-local"
        ? await publishDesktopAudio(client, input)
        : await client.job(input);
    response = state;
    episode.store.setState({ requesting: undefined });
    // An event that arrived meanwhile may be older or newer than this reply, so ask again.
    reconcile = episode.events !== events;
    if (!reconcile) {
      if (state) applyServerState(episode, state, client);
      else episode.store.setState({ checked: true, requestError: noJob });
    }
  } catch (error) {
    // The server may have changed the job before failing, and may send no event for it.
    episode.store.setState({ requesting: undefined, checked: true, requestError: message(error) });
    reconcile = true;
  }
  try {
    if (reconcile || episode.reconcile) {
      episode.reconcile = false;
      await lookUpPodcastEpisode(episode, client);
    }
  } finally {
    release(key, episode);
  }
  return response;
}

/** Follow the admitted job to its terminal event even when the originating view unmounts. */
export function followPodcastJob(
  episode: Episode,
  start: Promise<PodcastJobState | null>,
  release: () => void,
  finished: (state: PodcastJobState) => void,
) {
  void start.then((started) => {
    if (!started) return release();
    const settle = () => {
      const { server, checked, lookupError } = episode.store.getState();
      if (server?.jobId === started.jobId && isActivePodcastJob(server)) return;
      if (!server && (!checked || lookupError)) return;
      unsubscribe();
      try {
        if (server?.jobId === started.jobId) finished(server);
      } finally {
        release();
      }
    };
    const unsubscribe = episode.store.subscribe(settle);
    settle();
  }, release);
}

/**
 * Applies one project event. `episodes` also arrives on every (re)subscription, so it reconciles
 * every shown episode, including those whose job looked active before a disconnect.
 */
export function receivePodcastJobEvent(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  event: PodcastJobEvent,
  client: PodcastJobClient,
) {
  if (event.type === "job") {
    const episode = episodes.get(
      podcastEpisodeKey(environmentId, {
        projectId,
        stem: event.stem,
        ...(event.versionId ? { versionId: event.versionId } : {}),
      }),
    );
    if (!episode) return;
    episode.events++;
    return applyServerState(episode, event.state, client);
  }
  const project = projectKey(environmentId, projectId);
  for (const episode of episodes.values()) {
    if (episode.project !== project || !episode.views) continue;
    // A fresh lookup replaces one started before the events resumed.
    if (episode.store.getState().requesting) episode.reconcile = true;
    else void lookUpPodcastEpisode(episode, client);
  }
  // Views it refreshes see the lookups already running.
  client.refresh();
}

/** The MP3 paired with the episode's script, whose stem may differ from the MP3's in case. */
function episodeAudio(names: readonly string[], stem: string) {
  const pairs = pairPodcastFiles(names);
  const script = pairs.find((pair) => pair.script?.slice(0, -3) === stem && pair.audio);
  if (script) return script.audio;
  const audio = pairs.filter((pair) => !pair.script && pair.stem === stem);
  return audio.length === 1 ? audio[0]?.audio : undefined;
}
