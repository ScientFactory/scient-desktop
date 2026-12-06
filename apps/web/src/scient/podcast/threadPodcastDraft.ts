import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  ModelSelection,
  PhononPodcastVoice,
  ScopedThreadRef,
  PodcastLanguage,
} from "@t3tools/contracts";
import { createStore, useStore } from "zustand";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { scientPodcastSurface } from "../rightPanel/surfaces";
import type { EpisodeSources } from "./PodcastSources";
import { defaultEpisode, type PodcastLibrarySource } from "@t3tools/shared/podcastDocument";
import { clearPodcastRenderTarget } from "./podcastActivity";
import type { PodcastVoice } from "./podcastModels";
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
  voice: PodcastVoice;
  secondVoice: PodcastVoice;
  reverseVoices: boolean;
  phononVoice: PhononPodcastVoice;
  secondPhononVoice: PhononPodcastVoice;
  writer?: ModelSelection;
  narration?: Partial<NarrationPreference> | undefined;
  showEpisode?: boolean | undefined;
};
const empty: Draft = {
  title: "",
  text: "",
  sources: { paths: [], library: [], files: [] },
  minutes: "10",
  lengthMode: "auto",
  language: defaultEpisode.language,
  twoHosts: false,
  voice: defaultEpisode.voice,
  secondVoice: "am_adam",
  reverseVoices: false,
  phononVoice: "maeve",
  secondPhononVoice: "trevor",
};
const drafts = createStore<Record<string, Draft>>(() => ({}));
export function useThreadPodcastDraft(key: string) {
  return useStore(drafts, (state) => state[key] ?? empty);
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

export function openPodcastCollection(ref: ScopedThreadRef, collection: "all" | "project") {
  const panel = useRightPanelStore.getState();
  panel.openScient(ref, { ...scientPodcastSurface, collection });
  if (collection === "all") panel.setMaximized(ref, true);
}
export function openThreadPodcast(ref: ScopedThreadRef, start?: PodcastStart) {
  clearPodcastRenderTarget(ref);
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
