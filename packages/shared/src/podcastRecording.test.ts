import { expect, it } from "vite-plus/test";
import { readPodcastRecording, tagPodcastRecording } from "./podcastRecording.ts";

const frames = Uint8Array.of(255, 243, 64, 196);
const recording = { engine: "kokoro", model: "kokoro-q8", voices: ["am_adam", "af_heart"] };

it("keeps ordered speaker information with the audio frames and excludes extra fields", () => {
  const request = { ...recording, account: "private" };
  const bytes = tagPodcastRecording(frames, request);
  expect(String.fromCharCode(...bytes.subarray(0, 3))).toBe("ID3");
  const tag = readPodcastRecording(bytes);
  expect(tag?.recording).toEqual(recording);
  expect(bytes.subarray(tag?.audioOffset)).toEqual(frames);
  expect(new TextDecoder().decode(bytes)).not.toContain("private");
});

it("ignores legacy, truncated and foreign recording tags", () => {
  const bytes = tagPodcastRecording(frames, recording);
  expect(readPodcastRecording(frames)).toBeUndefined();
  expect(readPodcastRecording(bytes.subarray(0, bytes.length - frames.length - 1))).toBeUndefined();
  bytes[20] = 0;
  expect(readPodcastRecording(bytes)).toBeUndefined();
});
