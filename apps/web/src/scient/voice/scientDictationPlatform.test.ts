import {
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  EnvironmentId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createScientDictationPlatform,
  dictationRequestLanguage,
  dictationSelection,
} from "./scientDictationPlatform";

type CapturePrepare = (
  options: { readonly signal: AbortSignal },
  canStream: () => boolean,
  recording: Promise<void>,
) => Promise<{
  readonly streaming?: {
    readonly feed: (pcm: Float32Array) => void;
    readonly finish: (options: { readonly signal: AbortSignal }) => Promise<string>;
  };
}>;

const capture = vi.hoisted(() => ({ prepare: null as CapturePrepare | null }));
const engine = vi.hoisted(() => ({
  requests: 0,
  first: Promise.withResolvers<void>(),
  selections: [] as unknown[],
}));

vi.mock("../../speech/browserPcmCapture", () => ({
  createBrowserPcmCapture: (_input: unknown, prepare: CapturePrepare) => {
    capture.prepare = prepare;
    return {};
  },
}));

vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: async (_registry: unknown, _command: unknown, target: { input?: unknown }) => {
    engine.selections.push((target.input as { readonly selection?: unknown }).selection);
    engine.requests += 1;
    engine.first.resolve();
    return { _tag: "Success", value: { text: `piece${engine.requests}` } };
  },
}));

const ENVIRONMENT = EnvironmentId.make("environment-primary");
const CODEX = ProviderInstanceId.make("codex");
const RATE = 16_000;

function tone(seconds: number): Float32Array {
  const samples = new Float32Array(Math.round(seconds * RATE));
  for (let index = 0; index < samples.length; index += 1)
    samples[index] = 0.2 * Math.sin((2 * Math.PI * 220 * index) / RATE);
  return samples;
}

describe("long dictation", () => {
  it("sends finished pieces while the recording continues, instead of keeping it all", async () => {
    createScientDictationPlatform({
      destination: { kind: "engine", environmentId: ENVIRONMENT, engineId: "deepgram" },
      hasAudioConsent: () => true,
      getTranscriptionOptions: () => ({
        ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        speechLanguage: "en",
      }),
      getContext: () => null,
      getMicrophoneId: () => "",
      onLevel: () => {},
      onError: () => {},
      getDraft: () => null,
      keptReport: () => () => {},
    });
    const signal = new AbortController().signal;
    const prepared = await capture.prepare!({ signal }, () => true, Promise.resolve());
    const streaming = prepared.streaming;
    expect(streaming).toBeDefined();

    streaming!.feed(tone(12));
    streaming!.feed(new Float32Array(RATE));
    // The first piece ends at that pause and is sent before the recording stops.
    await engine.first.promise;
    streaming!.feed(tone(2));

    await expect(streaming!.finish({ signal })).resolves.toBe("piece1 piece2");
    expect(engine.requests).toBe(2);
  });
});

describe("a ChatGPT sign-in still being checked", () => {
  it("records at once and sends the first piece to the sign-in once it is known", async () => {
    let checks = 0;
    createScientDictationPlatform({
      destination: { kind: "chatgpt", environmentId: ENVIRONMENT },
      hasAudioConsent: () => true,
      getTranscriptionOptions: () => ({
        ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        speechLanguage: "en",
      }),
      // Still being checked when recording starts and at the piece's first try.
      getContext: () =>
        (checks += 1) <= 2
          ? {
              chatGptInstanceId: null,
              chatGptUnavailableMessage: "Sign in",
              chatGptWait: "pending",
            }
          : { chatGptInstanceId: CODEX, chatGptUnavailableMessage: "" },
      getMicrophoneId: () => "",
      onLevel: () => {},
      onError: () => {},
      getDraft: () => null,
      keptReport: () => () => {},
    });
    const signal = new AbortController().signal;
    const prepared = await capture.prepare!({ signal }, () => true, Promise.resolve());
    engine.selections = [];

    prepared.streaming!.feed(tone(1));

    await expect(prepared.streaming!.finish({ signal })).resolves.toMatch(/^piece\d+$/u);
    expect(engine.selections).toEqual([{ kind: "chatgpt", instanceId: CODEX }]);
    expect(checks).toBe(3);
  });
});

describe("dictation engine routes", () => {
  it("sends a cloud engine choice to that engine, whatever ChatGPT sign-in exists", () => {
    expect(
      dictationSelection(
        { kind: "engine", environmentId: ENVIRONMENT, engineId: "deepgram" },
        { chatGptInstanceId: CODEX, chatGptUnavailableMessage: "" },
      ),
    ).toEqual({ kind: "cloud", engineId: "deepgram" });
    expect(
      dictationSelection({ kind: "engine", environmentId: ENVIRONMENT, engineId: "openai" }, null),
    ).toEqual({ kind: "cloud", engineId: "openai" });
  });

  it("sends ChatGPT to the signed-in provider", () => {
    expect(
      dictationSelection(
        { kind: "chatgpt", environmentId: ENVIRONMENT },
        { chatGptInstanceId: CODEX, chatGptUnavailableMessage: "" },
      ),
    ).toEqual({ kind: "chatgpt", instanceId: CODEX });
  });

  it("explains why ChatGPT cannot transcribe without a sign-in", () => {
    expect(() =>
      dictationSelection(
        { kind: "chatgpt", environmentId: ENVIRONMENT },
        { chatGptInstanceId: null, chatGptUnavailableMessage: "Sign in to ChatGPT in Codex." },
      ),
    ).toThrow(
      expect.objectContaining({ code: "unavailable", message: "Sign in to ChatGPT in Codex." }),
    );
    expect(() => dictationSelection({ kind: "chatgpt", environmentId: ENVIRONMENT }, null)).toThrow(
      expect.objectContaining({ code: "unavailable" }),
    );
  });

  it("names a supported language and leaves the rest to automatic detection", () => {
    expect(dictationRequestLanguage("he-IL")).toBe("he");
    expect(dictationRequestLanguage("en_US")).toBe("en");
    expect(dictationRequestLanguage("auto")).toBeUndefined();
  });
});
