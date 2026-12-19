import {
  render as _fixtureRender,
  type Screen,
  stubGlobal as _fixtureStubGlobal,
  fakeTimers as _fixtureFakeTimers,
  act,
} from "../../../test/render";
import { useLayoutEffect } from "react";

import { describe, expect, it, vi } from "vite-plus/test";
import { useVoiceRecorder, type VoiceRecorderControls } from "./useVoiceRecorder.ts";

const media = vi.hoisted(() => ({ stop: vi.fn() }));
vi.mock("./voiceMedia.ts", () => ({
  acquireCurrentMicrophone: async () => ({ getTracks: () => [{ stop: media.stop }] }),
}));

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
  samples(rms = 0.1, sampleCount = 240) {
    this.events.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "samples", samples: new Float32Array(sampleCount), rms },
      }),
    );
  }
}
class FakeAudioContext {
  state = "running";
  sampleRate = 24000;
  destination = {};
  audioWorklet = { addModule: async () => {} };
  createMediaStreamSource = () => ({ connect: vi.fn(), disconnect: vi.fn() });
  createGain = () => ({ gain: { value: 0 }, connect: vi.fn(), disconnect: vi.fn() });
  close = async () => {
    this.state = "closed";
  };
}

describe("recording finalization", () => {
  function Probe({ _fixture }: { _fixture: _Fixture }) {
    const value = useVoiceRecorder();
    useLayoutEffect(() => {
      _fixture.publishRecorder(value);
    });
    return null;
  }
  async function _setupFixture0(_fixture: _Fixture) {
    _fixture.stack.use(_fixtureFakeTimers());
    vi.clearAllMocks();

    _fixture.stack.use(_fixtureStubGlobal("AudioContext", FakeAudioContext));
    _fixture.stack.use(_fixtureStubGlobal("AudioWorkletNode", FakeWorklet));
    _fixture.stack.use(
      _fixtureStubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } }),
    );
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: document.createElement("div"), router: false }),
    );
    await act(async () => await _fixture.root0.rerender(<Probe _fixture={_fixture} />));
    await act(() => _fixture.recorder.start());
    await act(() => FakeWorklet.current.samples());
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(async () => await _fixture.root0.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }

  it("keeps recording past three minutes, with no time limit", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
    expect(FakeWorklet.current.port.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "flush" }),
    );
    expect(media.stop).not.toHaveBeenCalled();
    expect(_fixture.recorder.status).toBe("recording");
  });

  it("an explicit stop keeps its final frame when the control unmounts during the flush", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    let stopping!: ReturnType<VoiceRecorderControls["stop"]>;
    await act(async () => {
      stopping = _fixture.recorder.stop();
    });
    await act(async () => {
      await _fixture.root0.rerender(null);
    });
    expect(media.stop).not.toHaveBeenCalled();
    await act(async () => {
      FakeWorklet.current.samples(0.1, 120);
      FakeWorklet.current.events.dispatchEvent(
        new MessageEvent("message", { data: { type: "flushed", requestId: 1 } }),
      );
    });
    const clip = await stopping;
    expect(clip?.durationMs).toBe(15);
    expect(media.stop).toHaveBeenCalledOnce();
  });

  it("allows a new recording after cancelling one", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    let cancellation!: Promise<void>;
    await act(async () => {
      cancellation = _fixture.recorder.cancel();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
      await cancellation;
    });
    await act(() => _fixture.recorder.start());
    await act(() => FakeWorklet.current.samples());
    expect(_fixture.recorder.status).toBe("recording");
  });
});

function _createFixture() {
  let _published_recorder = undefined! as VoiceRecorderControls;

  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    get recorder() {
      return _published_recorder;
    },
    publishRecorder(next: typeof _published_recorder) {
      _published_recorder = next;
      return next;
    },

    stack,
    cleanup,
    root0: undefined! as Screen,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;
