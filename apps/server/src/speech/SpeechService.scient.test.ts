import * as SpeechCleanupTagger from "./cleanup/CleanupTagger.ts";
import { beforeEach, expect, vi } from "vite-plus/test";
import { it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS } from "@t3tools/contracts/speech";
import * as ServerSettings from "../serverSettings.ts";
import * as SpeechModelStore from "./SpeechModelStore.ts";
import * as SpeechService from "./SpeechService.ts";

const native = vi.hoisted(() => ({
  backend: "Vulkan0",
  supportsStreaming: true,
  supportsLongForm: false,
  supportsTranslation: true,
  supportsVocabulary: false,
  languages: ["en", "fr"] as readonly string[],
  begin: vi.fn(async (_options?: unknown, _filterSilence?: boolean, _vadPath?: string) => {}),
  feed: vi.fn(async (_pcm: Float32Array) => ({
    revision: 1,
    text: { committed: "", tentative: "hello" },
  })),
  finish: vi.fn(async () => "hello"),
  reset: vi.fn(async () => {}),
  dispose: vi.fn(),
  transcribe: vi.fn(async (_pcm: Float32Array, _options?: unknown) => ({ text: "hello" })),
}));
const loadNative = vi.hoisted(() =>
  vi.fn(
    async (
      _path: string,
      _signal: AbortSignal,
      _moduleUrl?: string,
      backend: "auto" | "cpu" = "auto",
    ) => {
      native.backend = backend === "cpu" ? "CPU" : "Vulkan0";
      return native;
    },
  ),
);
const installedFile = vi.hoisted(() => ({ path: "test.gguf" }));
const readyModels = vi.hoisted(() => new Set(["test-model", "fallback-model"]));
const modelDefinitions = vi.hoisted(() => [
  {
    id: "test-model",
    filename: "test.gguf",
    name: "test",
    description: "test",
    size: 4,
    languages: ["en", "fr"],
    accuracy: 1,
    benchmark: {
      accuracy: { en: { grade: "A-", errorPercent: 4 } },
      secondsPer30s: { cpu: 3, accelerated: 1.2 },
    },
    speed: 1,
    recommended: true,
    supportsStreaming: true,
    supportsLanguageDetection: false,
    supportsTranslation: true,
  },
  {
    id: "fallback-model",
    filename: "fallback.gguf",
    name: "fallback",
    description: "fallback",
    size: 8,
    languages: ["en", "fr"],
    accuracy: 2,
    speed: 2,
    recommended: false,
    supportsStreaming: false,
    supportsLanguageDetection: false,
    supportsTranslation: true,
  },
]);
vi.mock("./native.ts", () => ({
  loadNativeSpeechModel: loadNative,
  listNativeSpeechGpuDevices: vi.fn(async () => [{ id: '["vulkan","gpu-1"]', name: "Test GPU" }]),
}));
vi.mock("./model.ts", () => ({
  DEFAULT_SPEECH_MODEL_ID: "test-model",
  SPEECH_MODELS: modelDefinitions,
  getSpeechModel: (modelId: string) => modelDefinitions.find((model) => model.id === modelId),
  effectiveSpeechLanguage: (model: { languages: string[] }, intent: string) =>
    intent !== "auto" && model.languages.includes(intent) ? intent : "en",
}));
const download = vi.fn<SpeechModelStore.SpeechModelStore["Service"]["download"]>(() =>
  Effect.succeed("test.gguf"),
);
const store = Layer.succeed(
  SpeechModelStore.SpeechModelStore,
  SpeechModelStore.SpeechModelStore.of({
    isReady: (model) => Effect.sync(() => readyModels.has(model.id)),
    installedPath: (model) =>
      Effect.sync(() => (readyModels.has(model.id) ? installedFile.path : undefined)),
    download,
    link: () => Effect.succeed([]),
    linkedFrom: () => Effect.undefined,
    remove: (model) =>
      Effect.sync(() => {
        readyModels.delete(model.id);
      }),
  }),
);
const layer = SpeechService.layer.pipe(
  Layer.provide(
    Layer.succeed(
      SpeechCleanupTagger.SpeechCleanupTagger,
      SpeechCleanupTagger.SpeechCleanupTagger.of({
        clean: () => Effect.undefined,
        release: Effect.void,
      }),
    ),
  ),
  Layer.provide(store),
  Layer.provideMerge(ServerSettings.layerTest({ speechModelId: "test-model" })),
  Layer.provide(NodeServices.layer),
);
const pcm = () => new Uint8Array(new Float32Array([0.25]).buffer);

beforeEach(() => {
  vi.clearAllMocks();
  loadNative.mockReset();
  native.finish.mockReset();
  native.backend = "Vulkan0";
  installedFile.path = "test.gguf";
  native.supportsVocabulary = false;
  native.supportsStreaming = true;
  native.languages = ["en", "fr"];
  readyModels.clear();
  readyModels.add("test-model");
  readyModels.add("fallback-model");
});

it.effect("shares Windows catalog paths and retires the worker before removing the model", () =>
  Effect.gen(function* () {
    installedFile.path = "C:\\models\\test.gguf";
    const speech = yield* SpeechService.SpeechService;
    yield* Effect.promise((signal) =>
      speech.withRecordingWindow("c:/MODELS/TEST.gguf", "auto", signal, async () => undefined),
    );
    expect(
      yield* speech.dictateLocal("test-model", pcm(), DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS),
    ).toBe("hello");
    expect(loadNative).toHaveBeenCalledTimes(1);
    yield* speech.removeModel("test-model");
    expect(native.dispose).toHaveBeenCalledTimes(1);
  }).pipe(Effect.provide(layer)),
);

it.effect.each(["upload", "stream"] as const)(
  "admits a legacy %s at the next recording window boundary",
  (kind) =>
    Effect.gen(function* () {
      const speech = yield* SpeechService.SpeechService;
      const started = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      const window = yield* Effect.promise((signal) =>
        speech.withRecordingWindow("test.gguf", "auto", signal, async () => {
          started.resolve();
          await finish.promise;
        }),
      ).pipe(Effect.forkChild);
      yield* Effect.promise(() => started.promise);
      const settings = yield* ServerSettings.ServerSettingsService;
      yield* settings.updateSettings({
        transcriptionWords: [
          ...Array.from({ length: 33 }, (_, index) => ({
            term: `word${index}`,
            language: "en",
            source: "user" as const,
          })),
          { term: "Alpha Beta", variants: ["alfa"], language: "en", source: "user" },
          { term: "Gamma", variants: ["Beta"], language: "en", source: "user" },
        ],
      });
      native.supportsVocabulary = true;
      native.transcribe.mockResolvedValueOnce({ text: "alfa" });
      native.finish.mockResolvedValueOnce("alfa");
      const options = {
        ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        speechLanguage: "en",
        speechCustomWords: [{ term: "Wrong", aliases: ["Alpha Beta", "alfa"] }],
      };
      const request =
        kind === "upload"
          ? speech.transcribe(pcm(), options)
          : Effect.scoped(
              Effect.gen(function* () {
                const stream = yield* speech.startStream(options);
                yield* stream.feed(pcm());
                return yield* stream.finish;
              }),
            );
      const dictation = yield* request.pipe(Effect.forkChild({ startImmediately: true }));
      expect(dictation.pollUnsafe()).toBeUndefined();
      finish.resolve();
      yield* Fiber.join(window);
      expect(yield* Fiber.join(dictation)).toBe("Alpha Beta");
      const nativeOptions =
        kind === "upload" ? native.transcribe.mock.lastCall?.[1] : native.begin.mock.lastCall?.[0];
      expect(nativeOptions).toMatchObject({
        vocabulary: Array.from({ length: 16 }, (_, index) => `word${index}`),
      });
    }).pipe(Effect.provide(layer)),
);

it.effect("a canceled queued dictation leaves the active recording window in place", () =>
  Effect.gen(function* () {
    const speech = yield* SpeechService.SpeechService;
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const window = yield* Effect.promise((signal) =>
      speech.withRecordingWindow("test.gguf", "auto", signal, async (_worker, attempt) => {
        started.resolve();
        await finish.promise;
        expect(attempt.aborted).toBe(false);
      }),
    ).pipe(Effect.forkChild);
    yield* Effect.promise(() => started.promise);
    const dictation = yield* speech
      .dictateLocal("fallback-model", pcm(), DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS)
      .pipe(Effect.forkChild({ startImmediately: true }));
    try {
      yield* TestClock.adjust("1 second");
      yield* Fiber.interrupt(dictation);
      yield* TestClock.adjust("2 seconds");
      expect(yield* speech.waitingForWorker).toBe(false);
      expect(native.transcribe).not.toHaveBeenCalled();
      for (const change of [
        speech.selectModel("fallback-model"),
        speech.removeModel("test-model"),
      ]) {
        expect(yield* Effect.flip(change)).toBeInstanceOf(SpeechService.SpeechBusyError);
      }
    } finally {
      finish.resolve();
    }
    yield* Fiber.join(window);
    expect(loadNative).toHaveBeenCalledTimes(1);
  }).pipe(Effect.provide(layer)),
);

it.effect("removing a catalog model leaves an unrelated same-name recording worker loaded", () =>
  Effect.gen(function* () {
    installedFile.path = "C:\\models\\test.gguf";
    const speech = yield* SpeechService.SpeechService;
    yield* Effect.promise((signal) =>
      speech.withRecordingWindow(
        "C:\\recordings\\test.gguf",
        "auto",
        signal,
        async () => undefined,
      ),
    );
    yield* speech.removeModel("test-model");
    expect(native.dispose).not.toHaveBeenCalled();
    yield* Effect.promise((signal) =>
      speech.withRecordingWindow("c:/RECORDINGS/test.gguf", "auto", signal, async () => undefined),
    );
    expect(loadNative).toHaveBeenCalledTimes(1);
  }).pipe(Effect.provide(layer)),
);

it.effect("streams with the model dictation names, and refuses a language it lacks", () =>
  Effect.gen(function* () {
    const speech = yield* SpeechService.SpeechService;
    native.finish.mockResolvedValue("hello");
    loadNative.mockImplementation(async () => native);
    expect(yield* speech.status).toMatchObject({ supportsStreamModel: true });
    const wire = {
      audioEncoding: "float32",
      partialText: true,
      modelId: "fallback-model",
    } as const;
    const refused = yield* speech
      .startStream({ ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, speechLanguage: "he" }, wire)
      .pipe(Effect.scoped, Effect.flip);
    expect(refused._tag).toBe("SpeechUnsupportedLanguageError");
    const unknown = yield* speech
      .startStream(DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, { ...wire, modelId: "missing" })
      .pipe(Effect.scoped, Effect.flip);
    expect(unknown._tag).toBe("SpeechModelNotFoundError");

    native.supportsStreaming = false;
    yield* Effect.gen(function* () {
      const stream = yield* speech.startStream(DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, wire);
      yield* stream.feed(pcm());
      expect(yield* stream.finish).toBe("hello");
    }).pipe(Effect.scoped);
    // Reusing the loaded worker proves the stream loaded the named model, not the selected one.
    loadNative.mockClear();
    yield* speech.dictateLocal("fallback-model", pcm(), DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS);
    expect(loadNative).not.toHaveBeenCalled();
  }).pipe(Effect.provide(layer)),
);
