import { describe, expect, it, vi } from "vite-plus/test";

import { fakeTimers, stubGlobal } from "../../../test/render";
import type { CutVoicePiece } from "./voicePieces";
import { createVoiceRecorder } from "./voiceRecorder";

const media = vi.hoisted(() => ({ stop: vi.fn() }));
vi.mock("./voiceMedia.ts", () => ({
  acquireCurrentMicrophone: async () => ({ getTracks: () => [{ stop: media.stop }] }),
}));

const RATE = 24_000;

class FakeWorklet {
  static current: FakeWorklet;
  readonly events = new EventTarget();
  readonly port = {
    addEventListener: this.events.addEventListener.bind(this.events),
    removeEventListener: this.events.removeEventListener.bind(this.events),
    postMessage: vi.fn(),
    start: vi.fn(),
    close: vi.fn(),
  };
  connect = vi.fn();
  disconnect = vi.fn();
  constructor() {
    FakeWorklet.current = this;
  }
  samples(sampleCount: number, level = 0.1) {
    this.events.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "samples", samples: new Float32Array(sampleCount).fill(level), rms: level },
      }),
    );
  }
  flushed(requestId = 1) {
    this.events.dispatchEvent(
      new MessageEvent("message", { data: { type: "flushed", requestId } }),
    );
  }
}
class FakeAudioContext {
  state = "running";
  sampleRate = RATE;
  destination = {};
  audioWorklet = { addModule: async () => {} };
  createMediaStreamSource = () => ({ connect: vi.fn(), disconnect: vi.fn() });
  createGain = () => ({ gain: { value: 0 }, connect: vi.fn(), disconnect: vi.fn() });
  close = async () => {
    this.state = "closed";
  };
}

async function recording(options: Parameters<typeof createVoiceRecorder>[0] = {}) {
  media.stop.mockClear();
  const stack = new DisposableStack();
  stack.use(fakeTimers());
  stack.use(stubGlobal("AudioContext", FakeAudioContext));
  stack.use(stubGlobal("AudioWorkletNode", FakeWorklet));
  stack.use(stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } }));
  const recorder = createVoiceRecorder(options);
  expect(await recorder.start()).toBe(true);
  return { recorder, [Symbol.dispose]: () => stack.dispose() };
}

describe("voice recorder", () => {
  it.each(["acknowledged", "timeout", "closed port"])(
    "keeps captured frames and releases the microphone on flush: %s",
    async (finish) => {
      const pieces: CutVoicePiece[] = [];
      using fixture = await recording({ onPiece: (piece) => pieces.push(piece) });
      FakeWorklet.current.samples(240);
      if (finish === "closed port")
        FakeWorklet.current.port.postMessage.mockImplementationOnce(() => {
          throw new Error("closed");
        });
      const stopping = fixture.recorder.stop();
      expect(media.stop).not.toHaveBeenCalled();
      FakeWorklet.current.samples(120);
      if (finish === "acknowledged") {
        FakeWorklet.current.flushed();
        expect((await stopping)?.durationMs).toBe(15);
      } else {
        const rejected = expect(stopping).rejects.toThrow("flush failed");
        if (finish === "timeout") await vi.advanceTimersByTimeAsync(500);
        await rejected;
        expect(pieces[0]?.samples.length).toBe(360);
      }
      expect(media.stop).toHaveBeenCalledOnce();
    },
  );

  it("returns nothing for a recording that is cancelled, and records again after it", async () => {
    using fixture = await recording();
    FakeWorklet.current.samples(240);
    await fixture.recorder.cancel();
    expect(media.stop).toHaveBeenCalledOnce();
    expect(await fixture.recorder.start()).toBe(true);
    FakeWorklet.current.samples(480);
    const stopping = fixture.recorder.stop();
    FakeWorklet.current.flushed();
    expect((await stopping)?.durationMs).toBe(20);
  });

  it("records past three minutes, handing over pieces and losing nothing", async () => {
    const pieces: CutVoicePiece[] = [];
    using fixture = await recording({ onPiece: (piece) => pieces.push(piece) });
    // Ten minutes with a pause every 15 seconds.
    for (let quarter = 0; quarter < 40; quarter += 1) {
      for (let second = 0; second < 14; second += 1) FakeWorklet.current.samples(RATE);
      FakeWorklet.current.samples(RATE, 0);
    }
    const stopping = fixture.recorder.stop();
    FakeWorklet.current.flushed();
    const last = await stopping;
    expect(pieces.length).toBeGreaterThanOrEqual(4);
    const earlier = pieces.reduce((sum, piece) => sum + piece.samples.length, 0) / RATE;
    expect(earlier + last!.durationMs / 1000).toBeCloseTo(600, 2);
  });
});
