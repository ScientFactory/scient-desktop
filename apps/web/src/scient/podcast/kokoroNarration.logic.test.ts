import { RawAudio, Tensor } from "@huggingface/transformers";
import { KokoroTTS } from "kokoro-js";
import { expect, it, vi } from "vitest";
import { generateKokoroPassage, guardKokoroTokenizer, kokoroPassages } from "./kokoroNarration";

function narratorWithTokenCounts() {
  const counts: number[] = [];
  const tokenize = (phonemes: string, { truncation }: { truncation?: boolean }) => {
    const count = Array.from(phonemes).length + 2;
    counts.push(count);
    const length = truncation ? Math.min(512, count) : count;
    return { input_ids: new Tensor("int64", new BigInt64Array(length), [1, length]) };
  };
  const narrator = new KokoroTTS(
    vi.fn() as unknown as KokoroTTS["model"],
    Object.assign(tokenize, { model_max_length: 512 }) as unknown as KokoroTTS["tokenizer"],
  );
  const synthesize = vi
    .spyOn(narrator, "generate_from_ids")
    .mockResolvedValue(new RawAudio(new Float32Array([0.25]), 24_000));
  return { narrator, counts, synthesize };
}

it("sends the whole concentration list and final caveat in model-sized token sequences", async () => {
  const script =
    "Concentrations were: " + "0.987654321, ".repeat(12) + "but the study was underpowered.";
  const { narrator, counts, synthesize } = narratorWithTokenCounts();
  expect(kokoroPassages(script, "en")).toEqual([script]);

  await narrator.generate(script, { voice: "af_heart" });
  expect(counts[0]).toBeGreaterThan(512);
  expect(synthesize.mock.calls[0]?.[0].dims).toEqual([1, 512]);
  synthesize.mockClear();
  counts.length = 0;

  narrator.tokenizer = guardKokoroTokenizer(narrator.tokenizer);
  const generate = vi.spyOn(narrator, "generate");
  const consumeAudio = vi.fn();
  await generateKokoroPassage(narrator, script, "af_heart", consumeAudio);
  const accepted = generate.mock.calls.filter((_, i) => counts[i]! <= 512);
  expect(accepted.map(([text]) => text).join(" ")).toBe(script);
  expect(accepted.at(-1)?.[0]).toMatch(/but the study was underpowered\.$/u);
  expect(synthesize.mock.calls.map(([ids]) => ids.dims.at(-1))).toEqual(
    counts.filter((count) => count <= 512),
  );
  expect(consumeAudio).toHaveBeenCalledTimes(accepted.length);
});

it("reports a passage that cannot fit at any word boundary", async () => {
  const { narrator, synthesize } = narratorWithTokenCounts();
  narrator.tokenizer = guardKokoroTokenizer(narrator.tokenizer);
  const concentration = "0." + "987654321".repeat(15);
  await expect(generateKokoroPassage(narrator, concentration, "af_heart", vi.fn())).rejects.toThrow(
    /512-token limit/u,
  );
  expect(synthesize).not.toHaveBeenCalled();
});
