import { expect, it } from "vite-plus/test";
import { createSpeechAudio } from "./audio.ts";

const frame = 512;
const rate = 16_000;

// Hebrew dictation runs on ivrit.ai Whisper, a long-form model. Measured on a synthesized
// three-minute Hebrew recording, one pass made fewer word errors than 30-second pieces (2.1% vs
// 2.4%), so a long-form model must get the whole recording, however long, in one pass.
it("gives a long-form model a ten-minute recording whole, in one pass, when it ends", () => {
  const audio = createSpeechAudio({
    frameSamples: frame,
    filterSilence: false,
    nativeStreaming: false,
    longForm: true,
    maxAudioMs: 0,
  });
  const frames = Math.floor((10 * 60 * rate) / frame);
  // Speech with a pause every few seconds, where a chunking model would be cut.
  const pcm = Float32Array.from({ length: frames * frame }, (_, i) =>
    Math.floor(i / rate) % 4 === 3 ? 0 : 0.2,
  );
  for (let index = 0; index < frames; index++) {
    audio.append(pcm.subarray(index * frame, (index + 1) * frame));
    audio.score(index, [Math.floor((index * frame) / rate) % 4 === 3 ? 0 : 0.9]);
    expect(audio.take()).toEqual([]);
  }
  const chunks = audio.take(true);
  expect(chunks).toHaveLength(1);
  expect(chunks[0]).toEqual(pcm);
});
