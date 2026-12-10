import { expect, it } from "vite-plus/test";
import { pairPodcastFiles } from "./podcastFiles.ts";

it("pairs a script and MP3 whose stems and extensions differ only in case", () => {
  expect(pairPodcastFiles(["talk.md", "Talk.MP3", "notes.txt"])).toEqual([
    { stem: "Talk", script: "talk.md", audio: "Talk.MP3" },
  ]);
});

it("keeps stems that collide by case separate, pairing each with its exact-case partner", () => {
  expect(pairPodcastFiles(["Talk.mp3", "talk.mp3", "talk.md"])).toEqual([
    { stem: "Talk", audio: "Talk.mp3" },
    { stem: "talk", script: "talk.md", audio: "talk.mp3" },
  ]);
});
