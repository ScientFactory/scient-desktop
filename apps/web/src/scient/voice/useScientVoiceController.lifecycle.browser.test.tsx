import type { VoiceSetupSnapshot } from "./voiceClient";
import { render as _fixtureRender, type Screen, act, stubGlobal } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { VoiceDictationEngine, VoiceTranscript } from "@t3tools/contracts/voice";
import { useLayoutEffect } from "react";

import { describe, expect, it, vi } from "vite-plus/test";
import type { VoiceRecorderOptions } from "./voiceRecorder.ts";
import { VoicePieceCutter } from "./voicePieces.ts";
import { resetVoiceRecordingForTests } from "./voiceRecording.ts";
import type { VoiceSetupClient } from "./voiceClient";
import type { VoiceJobTranscriber } from "./voiceProcessing.ts";
import type { VoiceTranscriptCorrectionClient } from "./voiceTranscriptCorrectionClient.ts";

const recorder = vi.hoisted(() => ({
  start: vi.fn(async () => true),
  stop: vi.fn(async () => ({ base64: "synthetic", sampleRateHz: 24000, durationMs: 1000 })),
  cancel: vi.fn(async () => {}),
  errorKind: null,
}));
const callbacks = vi.hoisted(() => ({ current: undefined as VoiceRecorderOptions | undefined }));
const analytics = vi.hoisted(() => vi.fn());
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, resolve, reject };
}
vi.mock("./voiceRecorder.ts", () => ({
  createVoiceRecorder: (options: VoiceRecorderOptions) => {
    callbacks.current = options;
    return recorder;
  },
}));
vi.mock("../analytics/client.ts", () => ({
  useRecordScientAnalytics: () => analytics,
  useBeginVoiceAnalytics: () => () => analytics,
}));
import {
  useScientVoiceController,
  type ScientVoiceController,
} from "./useScientVoiceController.ts";

const snapshot = {
  runtimeAvailable: true,
  selectedModelId: "catalog/example-small",
  recommendation: null,
  models: [
    {
      id: "catalog/example-small",
      displayName: "Small",
      description: "Test",
      byteSize: 1,
      state: { state: "ready" },
    },
  ],
} satisfies VoiceSetupSnapshot;

describe("voice operation ownership", () => {
  let client: { -readonly [Key in keyof VoiceSetupClient]: VoiceSetupClient[Key] } & {
    cancelTranscription: () => Promise<void>;
  };
  let pending: ReturnType<typeof deferred<VoiceTranscript>>;

  let delivered = vi.fn<(owner: string, text: string) => void>();
  const submitted = vi.fn();
  let correctionClient: VoiceTranscriptCorrectionClient | undefined;
  /** Set to dictate with ChatGPT; null when no provider is signed in to it. */
  let chatGpt: VoiceJobTranscriber | null | undefined;
  /** The saved engine; unset means ChatGPT when `chatGpt` is set, else this computer. */
  let engine: VoiceDictationEngine | undefined;
  let chosen = vi.fn<(engine: "local" | "chatgpt") => void>();
  let now: number;
  function Probe({
    _fixture,
    owner,
    signIn = chatGpt,
  }: { owner: string; signIn?: VoiceJobTranscriber | null } & { _fixture: _Fixture }) {
    const control = useScientVoiceController({
      client,
      onTranscript: (text) => delivered(owner, text),
      onRequestSubmit: submitted,
      environmentId: EnvironmentId.make("test"),
      correctionEnabled: !!correctionClient,
      ...(correctionClient ? { correctionClient } : {}),
      ...(signIn !== undefined ? { chatGpt: signIn } : {}),
      engine: engine ?? (signIn !== undefined ? "chatgpt" : "local"),
      onEngineChosen: chosen,
    });
    useLayoutEffect(() => {
      _fixture.publishControl(owner, control);
    });
    return null;
  }
  async function _setupFixture0(_fixture: _Fixture) {
    vi.clearAllMocks();
    callbacks.current = undefined;
    _fixture.stack.defer(() => {
      callbacks.current = undefined;
    });
    correctionClient = undefined;
    chatGpt = undefined;
    engine = undefined;
    chosen = vi.fn();
    now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    pending = deferred<VoiceTranscript>();
    _fixture.resetControls();
    delivered = vi.fn();
    client = {
      getModelsState: async () => snapshot,
      downloadModel: async () => snapshot,
      cancelModelDownload: vi.fn(),
      selectModel: async () => snapshot,
      transcribe: vi.fn(() => pending.promise),
      cancelTranscription: vi.fn(async () => {}),
      cancelTranscriptionRequest: vi.fn(async () => {}),
      onModelDownloadProgress: () => () => {},
    };
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: document.createElement("div"), router: false }),
    );
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(async () => await _fixture.root0.unmount());
    resetVoiceRecordingForTests();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
  const control = (_fixture: _Fixture, owner = "owner") => _fixture.controls.get(owner)!;
  async function start(_fixture: _Fixture, owner = "owner") {
    await act(() => control(_fixture, owner).activate());
    now += 300;
  }
  async function stop(_fixture: _Fixture, owner = "owner", send = false) {
    let completion!: Promise<void>;
    await act(async () => {
      completion = control(_fixture, owner).stop(send);
    });
    return { completion };
  }
  async function finish(completion: Promise<void>, text = "dictation") {
    await act(async () => {
      pending.resolve({ text, engine: "local" });
      await completion;
    });
  }

  it.each(["composer", "comment"])(
    "unmounting an idle control preserves the %s result",
    async (owner) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);

      await act(
        async () =>
          await _fixture.root0.rerender(
            <>
              <Probe _fixture={_fixture} key="owner" owner={owner} />
              <Probe _fixture={_fixture} key="idle" owner="idle" />
            </>,
          ),
      );
      await start(_fixture, owner);
      const { completion } = await stop(_fixture, owner);
      await act(
        async () =>
          await _fixture.root0.rerender(
            <>
              <Probe _fixture={_fixture} key="owner" owner={owner} />
            </>,
          ),
      );
      expect(client.cancelTranscriptionRequest).not.toHaveBeenCalled();
      expect(client.cancelTranscription).not.toHaveBeenCalled();
      await finish(completion);
      expect(delivered).toHaveBeenCalledWith(owner, "dictation");
    },
  );

  it.each(["cancel", "unmount"])(
    "%s cancels only its immutable request and ignores late results",
    async (action) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);

      await act(
        async () => await _fixture.root0.rerender(<Probe _fixture={_fixture} owner="owner" />),
      );
      await start(_fixture);
      const { completion } = await stop(_fixture);
      const request = vi.mocked(client.transcribe).mock.calls[0]![0];
      expect(request.requestId).toBeTruthy();
      await act(async () =>
        action === "cancel" ? control(_fixture).cancel() : await _fixture.root0.rerender(null),
      );
      expect(client.cancelTranscriptionRequest).toHaveBeenCalledExactlyOnceWith({
        requestId: request.requestId,
      });
      expect(client.cancelTranscription).not.toHaveBeenCalled();
      await finish(completion);
      expect(delivered).not.toHaveBeenCalled();
    },
  );

  it("dictates with ChatGPT without consulting this computer's models", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    const transcribe = vi.fn(async () => ({ text: "from ChatGPT" }));
    chatGpt = { transcribe };
    client.getModelsState = vi.fn(async () => snapshot);

    await act(
      async () => await _fixture.root0.rerender(<Probe _fixture={_fixture} owner="owner" />),
    );
    await start(_fixture);
    expect(client.getModelsState).not.toHaveBeenCalled();
    const { completion } = await stop(_fixture);
    await act(async () => await completion);
    expect(transcribe).toHaveBeenCalledOnce();
    expect(client.transcribe).not.toHaveBeenCalled();
    expect(delivered).toHaveBeenCalledWith("owner", "from ChatGPT");
  });

  it("keeps a recording that failed until it is retried, and only inserts its text", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    const transcribe = vi
      .fn<VoiceJobTranscriber["transcribe"]>()
      .mockRejectedValueOnce(new Error("ChatGPT dictation isn't responding. Try again."))
      .mockResolvedValue({ text: "said once" });
    const signedIn: VoiceJobTranscriber = { transcribe };
    const show = (signIn: VoiceJobTranscriber | null) =>
      act(
        async () =>
          await _fixture.root0.rerender(
            <Probe _fixture={_fixture} owner="owner" signIn={signIn} />,
          ),
      );
    await show(signedIn);
    expect(control(_fixture).retry).toBeNull();
    await start(_fixture);
    const { completion } = await stop(_fixture, "owner", true);
    await act(async () => await completion);
    expect(control(_fixture).errorMessage).toContain("isn't responding");

    // Neither pressing the microphone nor Retry while signed out may lose the recording.
    await show(null);
    await act(() => control(_fixture).activate());
    await act(async () => await control(_fixture).retry!());
    expect(control(_fixture).errorMessage).toContain("Sign in to ChatGPT");
    expect(transcribe).toHaveBeenCalledOnce();

    await show(signedIn);
    // A send follows the inserted text by a frame.
    using _frames = stubGlobal("requestAnimationFrame", (send: FrameRequestCallback) => {
      send(0);
      return 0;
    });
    await act(async () => await control(_fixture).retry!());
    expect(transcribe.mock.calls[1]![0].audioBase64).toBe("synthetic");
    expect(recorder.start).toHaveBeenCalledOnce();
    expect(delivered).toHaveBeenCalledExactlyOnceWith("owner", "said once");
    expect(submitted).not.toHaveBeenCalled();
    expect(control(_fixture).retry).toBeNull();
    expect(control(_fixture).errorMessage).toBeNull();
  });

  it("retries with the model Automatic would dictate with now", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    const forModel = vi.fn((_id: string) => ({ transcribe: async () => ({ text: "locally" }) }));
    client = { ...client, forModel };
    const show = (signIn: VoiceJobTranscriber | undefined) =>
      act(
        async () =>
          await _fixture.root0.rerender(
            <Probe _fixture={_fixture} owner="owner" {...(signIn ? { signIn } : {})} />,
          ),
      );
    await show({ transcribe: () => Promise.reject(new Error("ChatGPT is down")) });
    await start(_fixture);
    const { completion } = await stop(_fixture);
    await act(async () => await completion);

    engine = "auto";
    await show(undefined);
    await act(async () => await control(_fixture).retry!());
    expect(forModel).toHaveBeenCalledExactlyOnceWith("catalog/example-small");
    expect(delivered).toHaveBeenCalledExactlyOnceWith("owner", "locally");
  });

  describe("before an engine is chosen", () => {
    const model = snapshot.models[0]!;

    async function render(_fixture: _Fixture) {
      engine = "auto";
      await act(
        async () => await _fixture.root0.rerender(<Probe _fixture={_fixture} owner="owner" />),
      );
    }

    it("asks once even with a model already set up, which it uses without downloading", async () => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);
      const transcribe = vi.fn(async () => ({ text: "from ChatGPT" }));
      chatGpt = { transcribe };
      client.downloadModel = vi.fn(async () => snapshot);
      await render(_fixture);

      await start(_fixture);
      expect(control(_fixture).phase).toBe("setup-prompt");
      expect(control(_fixture).chatGptOffered).toBe(true);
      expect(recorder.start).not.toHaveBeenCalled();

      await act(() => control(_fixture).setupModel(model.id));
      now += 300;
      expect(client.downloadModel).not.toHaveBeenCalled();
      expect(chosen).toHaveBeenCalledExactlyOnceWith("local");
      const { completion } = await stop(_fixture);
      await finish(completion, "on this computer");
      expect(transcribe).not.toHaveBeenCalled();
      expect(delivered).toHaveBeenCalledWith("owner", "on this computer");
    });
  });

  it("never sends unsafe global cancellation to an older host", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    delete client.cancelTranscriptionRequest;
    await act(
      async () => await _fixture.root0.rerender(<Probe _fixture={_fixture} owner="owner" />),
    );
    await start(_fixture);
    const { completion } = await stop(_fixture);
    await act(() => control(_fixture).cancel());
    await finish(completion);
    expect(client.cancelTranscription).not.toHaveBeenCalled();
    expect(delivered).not.toHaveBeenCalled();
  });

  it("does not cancel completed host work while correcting", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const correction = deferred<never>();
    correctionClient = { correct: vi.fn(() => correction.promise) };
    await act(
      async () => await _fixture.root0.rerender(<Probe _fixture={_fixture} owner="owner" />),
    );
    await start(_fixture);
    await stop(_fixture);
    await act(() => {
      pending.resolve({ text: "original", engine: "local" });
    });
    expect(control(_fixture).phase).toBe("correcting");
    await act(async () => await _fixture.root0.rerender(null));
    expect(vi.mocked(correctionClient.correct).mock.calls[0]![0].signal.aborted).toBe(true);
    expect(client.cancelTranscriptionRequest).not.toHaveBeenCalled();
    await act(() => correction.reject(new Error("cancelled")));
    expect(delivered).not.toHaveBeenCalled();
  });

  /** A pause of `seconds` after two minutes of a tone, which ends a piece. */
  function speak(seconds: number) {
    const cutter = new VoicePieceCutter(1_000, (piece) =>
      callbacks.current!.onPiece!(piece, 1_000),
    );
    cutter.push(new Float32Array(seconds * 1_000).fill(0.1));
    cutter.push(new Float32Array(500));
    cutter.push(new Float32Array(500).fill(0.1));
  }

  it("retries only the piece of a long recording that failed, and hands over the rest", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    const transcribe = vi
      .fn<VoiceJobTranscriber["transcribe"]>()
      .mockResolvedValueOnce({ text: "the first part" })
      .mockRejectedValueOnce(new Error("The connection dropped."))
      .mockResolvedValueOnce({ text: "and the ending" });
    chatGpt = { transcribe };
    await act(
      async () => await _fixture.root0.rerender(<Probe _fixture={_fixture} owner="owner" />),
    );
    await start(_fixture);
    speak(120);
    const { completion } = await stop(_fixture, "owner", true);
    await act(async () => await completion);
    expect(delivered).not.toHaveBeenCalled();
    expect(submitted).not.toHaveBeenCalled();
    expect(control(_fixture).heardText).toBe("the first part");

    await act(() => control(_fixture).insertHeardText());
    expect(delivered).toHaveBeenCalledExactlyOnceWith("owner", "the first part");
    expect(control(_fixture).heardText).toBe("");
    await act(async () => await control(_fixture).retry!());
    expect(transcribe.mock.calls[2]![0].audioBase64).toBe("synthetic");
    expect(delivered).toHaveBeenLastCalledWith("owner", "and the ending");
    expect(submitted).not.toHaveBeenCalled();
    expect(control(_fixture).retry).toBeNull();
  });

  it.each([
    [{ reason: "signed-out" }, "sign-in"],
    [{ reason: "key-rejected" }, "settings"],
    [{ reason: "invalid-audio" }, "record-again"],
    [{ reason: "connection" }, "other"],
  ])("tells what fixes a failure with %o", async (cause, kind) => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    chatGpt = { transcribe: () => Promise.reject(new Error("Failed", { cause })) };
    await act(
      async () => await _fixture.root0.rerender(<Probe _fixture={_fixture} owner="owner" />),
    );
    await start(_fixture);
    const { completion } = await stop(_fixture);
    await act(async () => await completion);
    expect(control(_fixture).errorKind).toBe(kind);
  });

  it("ends and inserts the recording on a second press of the microphone", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await act(
      async () => await _fixture.root0.rerender(<Probe _fixture={_fixture} owner="owner" />),
    );
    await start(_fixture);
    let completion!: Promise<void>;
    await act(async () => {
      completion = control(_fixture).activate();
    });
    await finish(completion);
    expect(recorder.start).toHaveBeenCalledOnce();
    expect(delivered).toHaveBeenCalledExactlyOnceWith("owner", "dictation");
    expect(submitted).not.toHaveBeenCalled();
  });

  it("late completion of a cancelled request cannot clear ownership of a replacement", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await act(
      async () => await _fixture.root0.rerender(<Probe _fixture={_fixture} owner="owner" />),
    );
    await start(_fixture);
    const first = await stop(_fixture);
    const oldPending = pending;
    const firstId = vi.mocked(client.transcribe).mock.calls[0]![0].requestId;
    await act(() => control(_fixture).cancel());
    pending = deferred<VoiceTranscript>();
    await start(_fixture);
    const second = await stop(_fixture);
    const secondId = vi.mocked(client.transcribe).mock.calls[1]![0].requestId;
    expect(secondId).not.toBe(firstId);
    await act(async () => {
      oldPending.resolve({ text: "stale", engine: "local" });
      await first.completion;
    });
    await act(() => control(_fixture).cancel());
    expect(client.cancelTranscriptionRequest).toHaveBeenLastCalledWith({ requestId: secondId });
    await finish(second.completion);
    expect(delivered).not.toHaveBeenCalled();
  });
});

function _createFixture() {
  const controls = new Map<string, ScientVoiceController>();

  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    get controls() {
      return controls;
    },
    resetControls() {
      controls.clear();
    },
    publishControl(owner: string, control: ScientVoiceController) {
      controls.set(owner, control);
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
