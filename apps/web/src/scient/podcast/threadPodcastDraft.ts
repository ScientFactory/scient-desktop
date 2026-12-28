import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  PhononPodcastVoice,
  PodcastLanguage,
} from "@t3tools/contracts/scient/chatGptDictation";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { createStore, useStore } from "zustand";
import { getMessages, msg } from "gt-react";
import { requestConfirmDialog } from "~/confirmDialog";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { scientPodcastSurface } from "../rightPanel/surfaces";
import type { EpisodeSources } from "./PodcastSources";
import {
  defaultEpisode,
  type EpisodeSettings,
  type PodcastLibrarySource,
} from "@t3tools/shared/podcastDocument";
import { jobs, removePodcastComposerJob } from "./podcastComposerJobs";
import type { NarrationPreference } from "../voice/PodcastNarrationSettings";

export type PodcastStart =
  | string
  | {
      files?: readonly string[];
      library?: readonly PodcastLibrarySource[];
      text?: string;
      prompt?: string;
    };
type Draft = {
  title: string;
  text: string;
  sources: EpisodeSources;
  folder?: string | undefined;
  minutes: string;
  lengthMode: "auto" | "manual";
  language: PodcastLanguage;
  twoHosts: boolean;
  reverseVoices: boolean;
  phononVoice: PhononPodcastVoice;
  secondPhononVoice: PhononPodcastVoice;
  localVoices?: Pick<EpisodeSettings, "voice" | "secondVoice" | "desktopVoices">;
  writer?: ModelSelection;
  narration?: Partial<NarrationPreference> | undefined;
  showEpisode?: boolean | undefined;
  /** The most recent recording can be resumed from disk. */
  savedEpisode?: string | undefined;
  /** The saved episode (its collection key) the project collection opens on, once. */
  collectionEpisode?: string | undefined;
};
const empty: Draft = {
  title: "",
  text: "",
  sources: { paths: [], library: [], files: [] },
  minutes: "10",
  lengthMode: "auto",
  language: defaultEpisode.language,
  twoHosts: false,
  reverseVoices: false,
  phononVoice: "maeve",
  secondPhononVoice: "trevor",
};
const drafts = createStore<Record<string, Draft>>(() => ({}));
const MAX_SAVED_EPISODE_LINKS = 32;

function removePodcastDraft(key: string) {
  drafts.setState((state) => {
    if (!state[key]) return state;
    const next = { ...state };
    delete next[key];
    return next;
  }, true);
}
export function useThreadPodcastDraft(key: string) {
  return useStore(drafts, (state) => state[key] ?? empty);
}
export function usePodcastCollectionEpisode(key: string | null) {
  return useStore(drafts, (state) => (key ? state[key]?.collectionEpisode : undefined));
}
function hasPodcastSetup(draft: Draft) {
  return (Object.keys(draft) as (keyof Draft)[]).some(
    (field) =>
      field !== "collectionEpisode" && field !== "savedEpisode" && draft[field] !== empty[field],
  );
}

export function hasUnfinishedThreadPodcast(ref: ScopedThreadRef) {
  const key = scopedThreadKey(ref);
  const draft = drafts.getState()[key];
  return Boolean(jobs.getState()[key] || (draft && hasPodcastSetup(draft)));
}

export function updatePodcastDraft(key: string, patch: Partial<Draft>) {
  drafts.setState((state) => {
    const draft = { ...(state[key] ?? empty), ...patch };
    const next = { ...state };
    // Consuming a one-shot collection link should not leave an empty draft in the store.
    if (!draft.savedEpisode && !draft.collectionEpisode && !hasPodcastSetup(draft))
      delete next[key];
    else next[key] = draft;
    return next;
  }, true);
}

function isPodcastSetupTabOpen(
  state: ReturnType<typeof useRightPanelStore.getState>,
  ref: ScopedThreadRef,
) {
  const surface = selectActiveRightPanelSurface(state.byThreadKey, ref);
  return surface?.kind === "scient" && surface.module === "podcast" && !surface.collection;
}

export function usePodcastPromptAvailable(ref: ScopedThreadRef) {
  const tabOpen = useRightPanelStore((state) => isPodcastSetupTabOpen(state, ref));
  const key = scopedThreadKey(ref);
  const showingEpisode = useStore(drafts, (state) => {
    const draft = state[key];
    return Boolean(draft?.showEpisode || draft?.savedEpisode);
  });
  return tabOpen && !showingEpisode;
}

export function applyPodcastPrompt(ref: ScopedThreadRef, prompt: string) {
  const key = scopedThreadKey(ref);
  const draft = drafts.getState()[key];
  if (
    !isPodcastSetupTabOpen(useRightPanelStore.getState(), ref) ||
    draft?.showEpisode ||
    draft?.savedEpisode
  ) {
    return;
  }
  updatePodcastDraft(key, { title: prompt });
}

/** Opens a podcast collection beside the chat, on `episode` (a collection key) when given. */
export function openPodcastCollection(
  ref: ScopedThreadRef,
  collection: "all" | "project",
  episode?: string,
) {
  if (episode) updatePodcastDraft(scopedThreadKey(ref), { collectionEpisode: episode });
  const panel = useRightPanelStore.getState();
  panel.openScient(ref, { ...scientPodcastSurface, collection });
  if (collection === "all") panel.setMaximized(ref, true);
}

export function resetThreadPodcast(ref: ScopedThreadRef) {
  const key = scopedThreadKey(ref);
  if (jobs.getState()[key]?.writing) return;
  removePodcastDraft(key);
  removePodcastComposerJob(key);
}

/** A deleted chat cannot resume its writer. Audio already handed to the project can finish. */
export function deleteThreadPodcast(ref: ScopedThreadRef) {
  const key = scopedThreadKey(ref);
  jobs.getState()[key]?.writing?.abort();
  removePodcastDraft(key);
  removePodcastComposerJob(key);
}

export function releasePodcastInputs(key: string) {
  const work = jobs.getState()[key];
  if (!work?.episode || work.reviewFirst || work.writing) return;
  updatePodcastDraft(key, { text: "", sources: empty.sources, folder: undefined });
}

/** Keep a navigation link to the recording and release the in-memory script and setup. */
export function completeThreadPodcast(key: string, versionId: string | undefined, path: string) {
  const work = jobs.getState()[key];
  if (
    !versionId ||
    work?.episode?.scriptVersionId !== versionId ||
    work.reviewFirst ||
    work.writing
  )
    return;
  drafts.setState((state) => {
    const next = { ...state };
    delete next[key];
    next[key] = { ...empty, collectionEpisode: state[key]?.collectionEpisode, savedEpisode: path };
    // Only durable episodes can age out. Their files are still in Collections.
    const saved = Object.keys(next).filter((id) => next[id]?.savedEpisode);
    for (const id of saved.slice(0, Math.max(0, saved.length - MAX_SAVED_EPISODE_LINKS)))
      delete next[id];
    return next;
  }, true);
  removePodcastComposerJob(key);
}

/** Checks the current review before creating or navigating to its replacement draft. */
export async function startThreadPodcast({
  previous,
  createDraft,
  sources,
}: {
  previous: ScopedThreadRef | null | undefined;
  createDraft: () => Promise<ScopedThreadRef | undefined>;
  sources?: PodcastStart | undefined;
}) {
  const previousKey = previous ? scopedThreadKey(previous) : undefined;
  const work = previousKey ? jobs.getState()[previousKey] : undefined;
  const review = work?.reviewFirst && work.episode && !work.writing ? work : undefined;
  if (previous && previousKey && review) {
    const discard = await requestConfirmDialog(
      (await getMessages())(msg("Discard the unsaved script and start a new podcast?")),
      { variant: "destructive" },
    );
    if (!discard || jobs.getState()[previousKey] !== review) {
      openThreadPodcast(previous);
      return;
    }
  }

  const ref = await createDraft();
  if (!ref) return;
  openThreadPodcast(ref, sources);
  // The new composer must open before retiring the exact review whose discard was confirmed.
  if (previous && previousKey && review && jobs.getState()[previousKey] === review) {
    resetThreadPodcast(previous);
    if (scopedThreadKey(ref) === previousKey) seedPodcastDraft(previousKey, sources);
  }
}

function seedPodcastDraft(key: string, start?: PodcastStart) {
  const current = drafts.getState()[key] ?? empty;
  const setup = !current.showEpisode && !current.savedEpisode;
  if (setup && typeof start === "string") updatePodcastDraft(key, { folder: start });
  else if (setup && start && typeof start !== "string") {
    const library = new Map(current.sources.library.map((source) => [source.id, source]));
    for (const source of start.library ?? []) library.set(source.id, source);
    updatePodcastDraft(key, {
      ...(start.text !== undefined ? { text: start.text } : {}),
      ...(start.prompt !== undefined ? { title: start.prompt } : {}),
      sources: {
        ...current.sources,
        paths: [...new Set([...current.sources.paths, ...(start.files ?? [])])],
        library: [...library.values()],
      },
    });
  }
}

export function openThreadPodcast(ref: ScopedThreadRef, start?: PodcastStart) {
  useRightPanelStore.getState().openScient(ref, scientPodcastSurface);
  seedPodcastDraft(scopedThreadKey(ref), start);
}

export function readPodcastPromptReply(text: string) {
  return /^[ \t]*```podcast-prompt[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```[ \t]*$/mu
    .exec(text)?.[1]
    ?.trim();
}
