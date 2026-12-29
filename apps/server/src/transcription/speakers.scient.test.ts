import { expect, it } from "vite-plus/test";
import type { Segment } from "./ledger.ts";
import { openVoiceMemory } from "./speakers.ts";
import { frameSize, planWindows, sampleRate } from "./windows.ts";

const windowSeconds = 20;
const offset = 5;
/** Every sample is distinct, so a clip taken from the wrong place cannot pass. */
const recording = Float32Array.from(
  { length: 3 * windowSeconds * sampleRate },
  (_, index) => index + 1,
);
const turn = (windowId: number, index: number, speaker: string, start: number, end: number) =>
  ({
    id: `${windowId}-${index}`,
    windowId,
    speaker,
    start: windowId * windowSeconds + start + offset,
    end: windowId * windowSeconds + end + offset,
  }) as Segment;
const windows = [
  [
    turn(0, 0, "Dana", 0, 8),
    // Too short to recognize alone; a later turn completes the sample.
    turn(0, 1, "Speaker 1", 9, 9.7),
    turn(0, 2, "Speaker 2", 12, 16),
    turn(0, 3, "Dana", 14, 17),
  ],
  [turn(1, 0, "Speaker 1", 1, 1.8), turn(1, 1, "Dana", 5, 18)],
  [turn(2, 0, "Speaker 7", 2, 4)],
];
async function* decode() {
  for (let index = 0; index < recording.length; index += frameSize)
    yield recording.subarray(index, index + frameSize);
}
const noSource = (): AsyncIterable<Float32Array> => {
  throw new Error("A running job already holds its voices.");
};
const seconds = (from: number, to: number) =>
  recording.slice(Math.round(from * sampleRate), Math.round(to * sampleRate));

it("keeps each speaker's clearest audio, the same when the job is resumed", async () => {
  const running = await openVoiceMemory([], noSource, offset);
  expect(running.known()).toEqual({ voices: [], nextNumber: 1 });
  for (const [id, segments] of windows.entries()) {
    running.hear(
      segments,
      seconds(id * windowSeconds, (id + 1) * windowSeconds),
      id * windowSeconds + offset,
    );
    const resumed = await openVoiceMemory(windows.slice(0, id + 1).flat(), decode, offset);
    expect(resumed.known()).toEqual(running.known());
  }

  const { voices, nextNumber } = running.known();
  expect(nextNumber).toBe(8);
  expect(voices.map(({ speaker }) => speaker)).toEqual(["Dana", "Speaker 7", "Speaker 1"]);
  expect(voices[0]!.pcm).toEqual(seconds(25, 35));
  const brief = voices[2]!.pcm;
  const later = seconds(21, 21.8);
  const earlier = seconds(9, 9.7);
  expect(brief.slice(0, later.length)).toEqual(later);
  expect(brief.slice(-earlier.length)).toEqual(earlier);
});

it("keeps pauses inside long windows and cuts them within five minutes", async () => {
  async function* speechWithPauses() {
    const frames = Math.floor((700 * sampleRate) / frameSize);
    const cycle = Math.floor((20 * sampleRate) / frameSize);
    const pause = Math.floor((4 * sampleRate) / frameSize);
    for (let index = 0; index < frames; index++) {
      const speech = index % cycle >= pause;
      yield { pcm: new Float32Array(frameSize).fill(speech ? 0.5 : 0), speech };
    }
  }
  const planned = await Array.fromAsync(planWindows(speechWithPauses(), "long"));
  expect(planned).toHaveLength(3);
  for (const { pcm } of planned) expect(pcm.length / sampleRate).toBeLessThanOrEqual(300);
});
