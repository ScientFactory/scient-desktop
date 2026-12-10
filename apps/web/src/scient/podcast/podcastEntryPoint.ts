import { createContext, use } from "react";
import type { PodcastStart } from "./threadPodcastDraft";

export const OpenPodcastContext = createContext<((start?: PodcastStart) => void) | null>(null);

export function useOpenPodcast() {
  return use(OpenPodcastContext);
}
