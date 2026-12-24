import "../../index.css";

import { MAX_PODCAST_AUDIO_BYTES } from "@t3tools/contracts/project";
import { PODCAST_MP3_KBPS } from "@t3tools/shared/podcastDocument";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { AudioPreview } from "~/components/files/AudioPreview";
import { formatPodcastDocument, readPodcastDocument } from "./podcastDocument";
import { defaultEpisode } from "./podcastVersions";

// MPEG-2 Layer III, 96 kbps, 24 kHz mono, no CRC: the bit rate the server's encoder uses.
const frameDuration = 576 / 24_000;
const frameSize = (PODCAST_MP3_KBPS * 1000 * frameDuration) / 8;

function audioFixture(seconds: number) {
  // Zeroed side information decodes as silence, so repeated frames exercise long playback.
  const bytes = Math.round(seconds / frameDuration) * frameSize;
  expect(bytes).toBeLessThan(MAX_PODCAST_AUDIO_BYTES);
  // Reuse blocks of 1,000 frames instead of handing the browser 145,000 separate parts.
  const block = new Uint8Array(1_000 * frameSize);
  for (let offset = 0; offset < block.length; offset += frameSize) {
    block.set([0xff, 0xf3, 0xa4, 0xc0], offset);
  }
  const parts = [];
  for (let remaining = bytes; remaining > 0; remaining -= block.length) {
    parts.push(block.subarray(0, remaining));
  }
  return new Blob(parts, { type: "audio/mpeg" });
}

it.each([
  { length: "1", seconds: 55.2, resume: 20, repetitions: 1 },
  { length: "60", seconds: 3480, resume: 3390, repetitions: 3300 },
] as const)(
  "plays and reopens a $length-minute-target podcast",
  async ({ length, seconds, resume, repetitions }) => {
    const savedMarkdown = formatPodcastDocument({
      settings: { ...defaultEpisode, length },
      sources: ["sample.md"],
      library: [],
      focus: "Synthetic episode",
      script: "Synthetic narration. ".repeat(repetitions).trim(),
    });
    const media = audioFixture(seconds);
    const name = "Synthetic episode.mp3";
    const open = async (position: number) => {
      const src = URL.createObjectURL(media);
      try {
        await using screen = await render(<AudioPreview name={name} src={src} compact />);
        const audio = screen.getByLabelText(name).element() as HTMLAudioElement;
        await expect.poll(() => Number.isFinite(audio.duration) && audio.readyState > 0).toBe(true);
        expect(audio.duration).toBeCloseTo(seconds, 0);
        audio.muted = true;
        audio.currentTime = position;
        await expect.poll(() => !audio.seeking && audio.readyState >= 2).toBe(true);
        await screen.getByRole("button", { name: `Play ${name}` }).click();
        await expect.poll(() => audio.currentTime).toBeGreaterThan(position);
        audio.pause();
        const captures = import.meta.env.VITE_PODCAST_POLISH_CAPTURES;
        if (captures && position === resume)
          await page.screenshot({
            path: `${captures}/playback-${length}-minute-target.png`,
            element: screen.container,
          });
      } finally {
        URL.revokeObjectURL(src);
      }
    };

    await open(0);
    const reopened = readPodcastDocument(savedMarkdown);
    expect(reopened?.settings.length).toBe(length);
    expect(reopened?.script).toHaveLength("Synthetic narration. ".length * repetitions - 1);
    expect(seconds).not.toBe(Number(length) * 60);
    await open(resume);
  },
);
