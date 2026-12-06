import "../../index.css";

import { MAX_PODCAST_AUDIO_BYTES } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { AudioPreview } from "~/components/files/AudioPreview";
import { encodeWavClip } from "../voice/voiceWavEncoder";
import { formatPodcastDocument, readPodcastDocument } from "./podcastDocument";
import { PODCAST_MP3_KBPS } from "./podcastModels";
import { defaultEpisode } from "./podcastVersions";
import { renderNarration } from "./renderNarration";

const sampleRate = 24_000;
const frameDuration = 576 / sampleRate;
const frameSize = (PODCAST_MP3_KBPS * 1000 * frameDuration) / 8;

async function audioFixture(seconds: number) {
  const pcm = Float32Array.from({ length: sampleRate }, (_, i) => Math.sin(i * 0.1) * 0.2);
  const wav = encodeWavClip([pcm], sampleRate).wavBytes;
  const { mp3 } = await renderNarration(
    "Synthetic narration.",
    false,
    new AbortController().signal,
    () => undefined,
    async () => Uint8Array.from(wav).buffer,
  );
  // Repeat valid CBR frames from the real encoder to exercise long playback without TTS.
  const bytes = Math.round(seconds / frameDuration) * frameSize;
  expect(mp3.length % frameSize).toBe(0);
  expect(bytes).toBeLessThan(MAX_PODCAST_AUDIO_BYTES);
  const parts = Array.from({ length: Math.floor(bytes / mp3.length) }, () => mp3);
  parts.push(mp3.subarray(0, bytes % mp3.length));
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
    const media = await audioFixture(seconds);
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
