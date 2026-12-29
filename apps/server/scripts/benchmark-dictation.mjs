// Offline, explicit reference material only. No profile access or analytics client.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeOS from "node:os";
import { loadNativeSpeechModel } from "../src/speech/native.ts";

export function decodeReference(bytes) {
  if (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE")
    throw Error("WAV required");
  let pcm = false;
  for (let i = 12; i + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(i + 4),
      start = i + 8;
    if (start + size > bytes.length) break;
    const tag = bytes.toString("ascii", i, i + 4);
    if (tag === "fmt " && size >= 16)
      pcm =
        bytes.readUInt16LE(start) === 1 &&
        bytes.readUInt16LE(start + 2) === 1 &&
        bytes.readUInt32LE(start + 4) === 16000 &&
        bytes.readUInt16LE(start + 14) === 16;
    if (tag === "data" && pcm && size > 0 && size % 2 === 0 && size <= 180 * 32000) {
      return Float32Array.from(
        { length: size / 2 },
        (_, j) => bytes.readInt16LE(start + 2 * j) / 32768,
      );
    }
    i = start + size + (size % 2);
  }
  throw Error("Use 16 kHz mono PCM16 WAV, up to three minutes");
}

function words(text) {
  return (
    text
      .normalize("NFC")
      .toLowerCase()
      .match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? []
  );
}
export function score(reference, hypothesis) {
  const a = words(reference),
    b = words(hypothesis);
  if (!a.length || a.length > 5000 || b.length > 5000)
    throw Error("Invalid reference or hypothesis size");
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prior = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const old = row[j];
      row[j] = Math.min(old + 1, row[j - 1] + 1, prior + Number(a[i - 1] !== b[j - 1]));
      prior = old;
    }
  }
  return { errors: row[b.length], words: a.length };
}

export async function benchmark(worker, clips) {
  const totals = [];
  for (const pass of ["first", "warm"]) {
    let audio = 0,
      elapsed = 0,
      errors = 0,
      wordCount = 0;
    for (const clip of clips) {
      const start = performance.now();
      const result = await worker.transcribe(clip.pcm, { timestamps: "none" }, false);
      elapsed += performance.now() - start;
      const s = score(clip.expected, result.text);
      wordCount += s.words;
      errors += s.errors;
      audio += clip.pcm.length / 16;
    }
    totals.push({
      pass,
      clips: clips.length,
      audioMs: Math.round(audio),
      elapsedMs: Math.round(elapsed),
      realTimeFactor: +(elapsed / audio).toFixed(4),
      wordErrors: errors,
      referenceWords: wordCount,
      wordErrorRate: +(errors / wordCount).toFixed(5),
    });
  }
  return totals;
}

async function main() {
  const [agree, model, ...pairs] = process.argv.slice(2);
  if (agree !== "--consented" || !model || !pairs.length || pairs.length % 2) {
    console.error(
      "Usage: node scripts/benchmark-dictation.mjs --consented MODEL WAV REFERENCE.txt [WAV REFERENCE.txt ...]",
    );
    process.exitCode = 2;
    return;
  }
  const clips = [];
  for (let i = 0; i < pairs.length; i += 2)
    clips.push({
      pcm: decodeReference(await NodeFSP.readFile(pairs[i])),
      expected: await NodeFSP.readFile(pairs[i + 1], "utf8"),
    });
  const start = performance.now();
  const controller = new AbortController();
  const worker = await loadNativeSpeechModel(NodePath.resolve(model), controller.signal);
  const loadMs = Math.round(performance.now() - start);
  try {
    const totals = await benchmark(worker, clips);
    console.log(
      JSON.stringify({
        platform: NodeOS.type(),
        backend:
          !worker.backend || worker.backend === "unknown"
            ? "unknown"
            : worker.backend.toLowerCase() === "cpu"
              ? "cpu"
              : "accelerated",
        loadedAfterCpuRetry: worker.loadedAfterCpuRetry === true,
        loadMs,
        totals,
      }),
    );
  } finally {
    await worker.dispose();
  }
}
if (
  process.argv[1] &&
  NodeURL.pathToFileURL(NodePath.resolve(process.argv[1])).href === import.meta.url
) {
  main().catch(() => {
    console.error(
      "Local benchmark failed. Check the installed model, WAV format and reference text.",
    );
    process.exitCode = 1;
  });
}
