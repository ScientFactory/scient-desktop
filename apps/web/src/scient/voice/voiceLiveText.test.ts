import type { SpeechStreamText } from "@t3tools/contracts/speech";
import { expect, it, vi } from "vite-plus/test";

import { VoiceLiveText, type OpenVoiceLiveStream } from "./voiceLiveText";

function streams() {
  const opened: {
    onText: (text: SpeechStreamText) => void;
    signal: AbortSignal;
    fed: number;
    finish: ReturnType<typeof vi.fn<() => Promise<string>>>;
    cancel: ReturnType<typeof vi.fn<() => void>>;
  }[] = [];
  const open: OpenVoiceLiveStream = async ({ onText, signal }) => {
    const stream = {
      onText,
      signal,
      fed: 0,
      finish: vi.fn(async () => "finished"),
      cancel: vi.fn(),
    };
    opened.push(stream);
    return {
      feed: (samples) => {
        stream.fed += samples.length;
      },
      finish: stream.finish,
      cancel: stream.cancel,
    };
  };
  return { opened, open };
}
const second = () => new Float32Array(16_000);
/** Lets the opened stream's promises run. */
const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
};

it("feeds speech that came before the engine was ready, then shows its text", async () => {
  const { opened, open } = streams();
  const shown = vi.fn();
  const live = new VoiceLiveText(open, undefined, shown);
  live.feed(second(), 16_000);
  await settle();
  expect(opened[0]!.fed).toBeGreaterThan(15_000);
  opened[0]!.onText({ committed: "hello", tentative: " wor" });
  expect(shown).toHaveBeenLastCalledWith("hello wor");
  live.stop();
});

it("continues in a new stream for a long recording, keeping the words in order", async () => {
  const { opened, open } = streams();
  const shown = vi.fn();
  const live = new VoiceLiveText(open, undefined, shown);
  await settle();
  opened[0]!.onText({ committed: "first", tentative: "" });
  live.nextPiece();
  await settle();
  expect(opened).toHaveLength(2);
  opened[1]!.onText({ committed: "second", tentative: "" });
  expect(shown).toHaveBeenLastCalledWith("finished second");
  // The replaced stream has no more to say.
  opened[0]!.onText({ committed: "stale", tentative: "" });
  expect(shown).toHaveBeenLastCalledWith("finished second");
  live.stop();
});

it("ends the engine's work on stop and shows nothing after it", async () => {
  const { opened, open } = streams();
  const shown = vi.fn();
  const live = new VoiceLiveText(open, undefined, shown);
  await settle();
  live.stop();
  expect(opened[0]!.cancel).toHaveBeenCalledOnce();
  expect(opened[0]!.signal.aborted).toBe(true);
  opened[0]!.onText({ committed: "late", tentative: "" });
  expect(shown).not.toHaveBeenCalled();
});

it("shows nothing where the engine cannot keep up, or fails", async () => {
  for (const open of [async () => null, async () => Promise.reject(new Error("no model"))]) {
    const shown = vi.fn();
    const live = new VoiceLiveText(open, undefined, shown);
    await settle();
    live.feed(second(), 16_000);
    live.nextPiece();
    expect(shown).not.toHaveBeenCalled();
  }
});
