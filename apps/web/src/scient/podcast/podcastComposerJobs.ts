import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { createStore, type StoreApi, useStore } from "zustand";
import type { PodcastSourceResult } from "./podcastSourceReport";
import type { PodcastVersion } from "./podcastVersions";
import type { useThreadPodcastDraft } from "./threadPodcastDraft";

type EpisodeDraft = ReturnType<typeof useThreadPodcastDraft>;
type Work = {
  episode?: PodcastVersion;
  /** Desktop rendering can stop after saving the script but before creating a server job. */
  savedScriptCwd?: string;
  submitted: Pick<EpisodeDraft, "language" | "twoHosts" | "narration">;
  writing?: AbortController;
  reviewFirst?: boolean;
  stopping?: boolean;
  issue?: { message: string; stopped: boolean } | undefined;
  sourceReport?: readonly PodcastSourceResult[] | undefined;
};
export const jobs: StoreApi<Record<string, Work>> =
  import.meta.hot?.data.threadPodcastEpisode ?? createStore<Record<string, Work>>(() => ({}));
if (import.meta.hot) import.meta.hot.data.threadPodcastEpisode = jobs;

export function removePodcastComposerJob(key: string) {
  jobs.setState((state) => {
    if (!state[key]) return state;
    const next = { ...state };
    delete next[key];
    return next;
  }, true);
}

export function useThreadPodcastHasEpisode(threadRef: ScopedThreadRef) {
  return useStore(jobs, (state) => Boolean(state[scopedThreadKey(threadRef)]));
}
