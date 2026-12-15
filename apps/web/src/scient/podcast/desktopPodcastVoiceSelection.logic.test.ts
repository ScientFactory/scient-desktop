import * as Schema from "effect/Schema";
import { expect, it, vi } from "vitest";
import {
  getLocalStorageItem,
  removeLocalStorageItem,
  setLocalStorageItem,
} from "~/hooks/useLocalStorage";
import { openPocketPodcastNarrator } from "./pocketPodcastNarrator";
import { defaultEpisode } from "./podcastVersions";
import { renderLocalPodcast } from "./renderLocalPodcast";
import { choosePodcastVoices, desktopPodcastVoiceOptions } from "./usePodcastVoices";

vi.mock(import("./pocketPodcastNarrator"), () => ({
  openPocketPodcastNarrator: vi.fn(async () => {
    throw new Error("A rejected render must not start the model.");
  }),
}));

it("rejects a new Pocket recording when its saved second voice is no longer enabled", async () => {
  const key = "scient.podcasts.pocket.enabled-voices";
  const schema = Schema.Array(Schema.String);
  const saved = getLocalStorageItem(key, schema);
  setLocalStorageItem(key, ["alba", "liat"], schema);
  try {
    await expect(
      renderLocalPodcast(
        { kind: "desktop", model: "pocket", installed: true },
        "Host 1: שלום.\nHost 2: נתחיל.",
        {
          ...defaultEpisode,
          language: "he",
          hosts: 2,
          desktopVoices: { model: "pocket", first: "liat", second: "omer" },
        },
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toThrow(/two enabled voices/u);
    expect(openPocketPodcastNarrator).not.toHaveBeenCalled();
  } finally {
    if (saved === null) removeLocalStorageItem(key);
    else setLocalStorageItem(key, saved, schema);
  }
});

it("keeps a compatible solo voice and uses distinct enabled voices after another is added", () => {
  expect(
    choosePodcastVoices(
      desktopPodcastVoiceOptions("pocket", "he", ["anna", "omer"]),
      "liat",
      "omer",
    ),
  ).toEqual({ firstVoice: "omer", secondVoice: undefined });
  expect(
    choosePodcastVoices(
      desktopPodcastVoiceOptions("pocket", "he", ["anna", "omer", "liat"]),
      "omer",
      "omer",
    ),
  ).toEqual({ firstVoice: "omer", secondVoice: "liat" });
});
