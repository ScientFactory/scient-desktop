import { MAX_PODCAST_SCRIPT_CHARACTERS } from "@t3tools/contracts";
import { expect, it } from "vitest";
import {
  formatPodcastDocument,
  podcastDocumentAudioStem,
  podcastDocumentSources,
  readPodcastDocument,
} from "./podcastDocument";
import {
  audioStem,
  defaultEpisode,
  isTargetMinutes,
  podcastSectionMinutes,
} from "./podcastVersions";

it("keeps the target and source report when saving a script at the narration limit", () => {
  const script = "a".repeat(MAX_PODCAST_SCRIPT_CHARACTERS);
  const sourceReport = [
    { name: "Sample paper", status: "abstract", sourceId: "sample" },
    {
      name: "methods.pdf",
      path: "methods.pdf",
      status: "ready",
      pdfPages: [{ first: 1, last: 3 }],
    },
    { name: "locked.pdf", path: "locked.pdf", status: "unreadable", reason: "Locked" },
  ] as const;
  const transcript = formatPodcastDocument({
    settings: { ...defaultEpisode, length: "60" },
    sources: ["methods.pdf"],
    library: [{ id: "sample", title: "Sample paper" }],
    sourceReport,
    sourceRoot: "/path/to/worktree",
    focus: "Explain the sample results.",
    script,
  });
  const reopened = readPodcastDocument(transcript);
  expect(reopened?.script).toBe(script);
  expect(reopened?.settings.length).toBe("60");
  expect(reopened?.sourceReport).toEqual(sourceReport);
  expect(reopened?.sourceRoot).toBe("/path/to/worktree");
  expect(podcastDocumentSources(reopened!, "Pasted text")).toEqual(sourceReport);
  expect(podcastDocumentAudioStem("Podcasts/Sample episode__12345678.md", reopened!)).toBe(
    "Sample episode__12345678",
  );
});

it("plans a 60-minute target in bounded sections without splitting a short target", () => {
  expect(isTargetMinutes("1")).toBe(true);
  expect(podcastSectionMinutes("1")).toEqual([]);
  expect(podcastSectionMinutes("15")).toEqual([]);
  expect(isTargetMinutes("60")).toBe(true);
  expect(podcastSectionMinutes("60")).toEqual([15, 15, 15, 15]);
  expect(podcastSectionMinutes("16")).toEqual([8, 8]);
  expect(isTargetMinutes("61")).toBe(false);
});

it("preserves swapped host voices in saved scripts and opens older scripts without the option", () => {
  const document = {
    sources: [],
    library: [],
    focus: "",
    script: "Host 1: Welcome.",
  };
  const settings = { ...defaultEpisode, hosts: 2 as const };
  expect(
    readPodcastDocument(formatPodcastDocument({ ...document, settings }))?.settings,
  ).not.toHaveProperty("reverseVoices");
  const swapped = { ...document, settings: { ...settings, reverseVoices: true as const } };
  expect(readPodcastDocument(formatPodcastDocument(swapped))).toEqual(swapped);
});

it("opens a two-host script saved before the hosts setting as two hosts", () => {
  const older = (secondVoice: string) =>
    [
      "---",
      "podcast: 1",
      'voice: "af_heart"',
      "secondVoice: " + secondVoice,
      'length: "20"',
      'language: "en"',
      "sources: []",
      "library: []",
      'focus: ""',
      "---",
      "",
      "# Script",
      "",
      "Host 1: Welcome.",
    ].join("\n");
  expect(readPodcastDocument(older('"am_adam"'))?.settings.hosts).toBe(2);
  expect(readPodcastDocument(older("null"))?.settings.hosts).toBe(1);
  const legacy = readPodcastDocument(older('"am_adam"'))!;
  const settings = {
    language: "en",
    voice: "af_heart",
    secondVoice: "am_adam",
    length: "20",
    reviewFirst: false,
  };
  expect(podcastDocumentAudioStem("notes.podcast.md", legacy)).toBe(
    audioStem(JSON.stringify(["notes.podcast.md", settings, legacy.script])),
  );
});
