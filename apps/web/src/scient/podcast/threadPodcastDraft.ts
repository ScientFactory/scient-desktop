import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  ModelSelection,
  PhononPodcastVoice,
  ScopedThreadRef,
  PodcastLanguage,
} from "@t3tools/contracts";
import { createStore, useStore } from "zustand";
import { msg } from "gt-react";
import { requestConfirmDialog } from "~/confirmDialog";
import { m } from "~/i18n/messages";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { scientPodcastSurface } from "../rightPanel/surfaces";
import type { EpisodeSources } from "./PodcastSources";
import {
  defaultEpisode,
  type EpisodeSettings,
  type PodcastLibrarySource,
} from "@t3tools/shared/podcastDocument";
import { jobs } from "./podcastComposerJobs";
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
export function useThreadPodcastDraft(key: string) {
  return useStore(drafts, (state) => state[key] ?? empty);
}
export function usePodcastCollectionEpisode(key: string | null) {
  return useStore(drafts, (state) => (key ? state[key]?.collectionEpisode : undefined));
}
export function updatePodcastDraft(key: string, patch: Partial<Draft>) {
  drafts.setState((state) => ({ [key]: { ...(state[key] ?? empty), ...patch } }));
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
  const showingEpisode = useStore(drafts, (state) => Boolean(state[key]?.showEpisode));
  return tabOpen && !showingEpisode;
}

export function applyPodcastPrompt(ref: ScopedThreadRef, prompt: string) {
  const key = scopedThreadKey(ref);
  if (
    !isPodcastSetupTabOpen(useRightPanelStore.getState(), ref) ||
    drafts.getState()[key]?.showEpisode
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

/**
 * Returns the chat's podcast tab to a new episode's setup, so a reused draft chat does not reopen
 * its previous episode. An episode still being written stays, and finished work is released.
 */
export function resetThreadPodcast(ref: ScopedThreadRef) {
  const key = scopedThreadKey(ref);
  updatePodcastDraft(key, { showEpisode: false, collectionEpisode: undefined });
  if (jobs.getState()[key]?.writing) return;
  jobs.setState((current) => {
    if (!current[key]) return current;
    const next = { ...current };
    delete next[key];
    return next;
  }, true);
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
      m(msg("Discard the unsaved script and start a new podcast?")),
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
  // Creation can fail or the old draft can change during navigation. Only retire the review
  // whose discard was confirmed, and leave earlier writing and narration jobs alone.
  if (previous && previousKey && review && jobs.getState()[previousKey] === review)
    resetThreadPodcast(previous);
}

export function openThreadPodcast(ref: ScopedThreadRef, start?: PodcastStart) {
  const key = scopedThreadKey(ref);
  const current = drafts.getState()[key] ?? empty;
  if (!current.showEpisode && typeof start === "string") updatePodcastDraft(key, { folder: start });
  else if (!current.showEpisode && start && typeof start !== "string") {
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
  useRightPanelStore.getState().openScient(ref, scientPodcastSurface);
}

export function readPodcastPromptReply(text: string) {
  return /^[ \t]*```podcast-prompt[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```[ \t]*$/mu
    .exec(text)?.[1]
    ?.trim();
}
