// SCIENT-FORK: coarse local dictation execution measurements.
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Recognize Windows catalog paths on any host.
import * as NodePath from "node:path";
import { WindowPriority } from "./WindowPriority.ts";
import { legacyUploadVocabulary } from "./legacyUploadVocabulary.ts";
import { legacyDictationVocabulary } from "@t3tools/shared/speech";
import {
  SPEECH_STREAM_MAX_CHUNK_BYTES,
  type EnvironmentSpeechModel,
  type EnvironmentSpeechModelDownload,
  type EnvironmentSpeechStatus,
  type SpeechAcceleration,
  type SpeechAudioEncoding,
  type SpeechModelUnloadTimeout,
  type SpeechTranscriptionOptions,
} from "@t3tools/contracts/speech";
import { makeVoiceDecoder } from "@t3tools/shared/m4a";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { speechPcm16ToFloat32 } from "@t3tools/shared/speech";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";
import * as SpeechCleanupTagger from "./cleanup/CleanupTagger.ts";
import { removeSpeechFillerWords } from "./fillerWords.ts";
import {
  DEFAULT_SPEECH_MODEL_ID,
  effectiveSpeechLanguage,
  getSpeechModel,
  SPEECH_MODELS,
  type SpeechModel,
} from "./model.ts";
import { listNativeSpeechGpuDevices, loadNativeSpeechModel } from "./native.ts";
import { nativeSpeechLanguage } from "./nativeLanguage.ts";
import { SILERO_VAD } from "./silero.ts";
import { isSpeechPlatformSupported } from "./platform.ts";
import * as SpeechModelStore from "./SpeechModelStore.ts";

const PREPARED_MODEL_IDLE_MS = 5 * 60_000;

export class SpeechInvalidAudioError extends Schema.TaggedError<SpeechInvalidAudioError>()(
  "SpeechInvalidAudioError",
  { byteLength: Schema.Number, message: Schema.String },
) {}

const isPcm16Length = Schema.is(
  Schema.Number.check(Schema.isGreaterThan(0), Schema.isMultipleOf(Int16Array.BYTES_PER_ELEMENT)),
);

export function decodeSpeechPcm(
  pcmBytes: Uint8Array,
  encoding: SpeechAudioEncoding = "float32",
): Float32Array {
  if (encoding === "pcm16") {
    if (!isPcm16Length(pcmBytes.byteLength))
      throw new SpeechInvalidAudioError({
        byteLength: pcmBytes.byteLength,
        message: "audio must be 16 kHz mono PCM16",
      });
    return new Float32Array(speechPcm16ToFloat32(pcmBytes).buffer);
  }
  if (pcmBytes.byteLength === 0 || pcmBytes.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) {
    throw new SpeechInvalidAudioError({
      byteLength: pcmBytes.byteLength,
      message: "audio must be 16 kHz mono Float32 PCM",
    });
  }
  // WebSocket frames can be pooled Node Buffers whose backing storage is larger
  // than the frame. Avoid copying when the view already owns its exact ArrayBuffer.
  const pcm =
    pcmBytes.byteOffset === 0 && pcmBytes.byteLength === pcmBytes.buffer.byteLength
      ? new Float32Array(pcmBytes.buffer)
      : new Float32Array(
          pcmBytes.buffer.slice(pcmBytes.byteOffset, pcmBytes.byteOffset + pcmBytes.byteLength),
        );
  for (let i = 0; i < pcm.length; i++) {
    const sample = pcm[i]!;
    if (!Number.isFinite(sample) || sample < -1 || sample > 1) {
      throw new SpeechInvalidAudioError({
        byteLength: pcmBytes.byteLength,
        message: "audio contains an invalid PCM sample",
      });
    }
  }
  return pcm;
}

export class SpeechOperationError extends Schema.TaggedError<SpeechOperationError>()(
  "SpeechOperationError",
  { operation: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Environment speech ${this.operation} failed.`;
  }
}

export class SpeechUnsupportedPlatformError extends Schema.TaggedError<SpeechUnsupportedPlatformError>()(
  "SpeechUnsupportedPlatformError",
  { platform: Schema.String, architecture: Schema.String },
) {}

export class SpeechBusyError extends Schema.TaggedError<SpeechBusyError>()("SpeechBusyError", {
  operation: Schema.String,
}) {}

export class SpeechModelNotFoundError extends Schema.TaggedError<SpeechModelNotFoundError>()(
  "SpeechModelNotFoundError",
  { modelId: Schema.String },
) {}

export class SpeechModelUnmatchedError extends Schema.TaggedError<SpeechModelUnmatchedError>()(
  "SpeechModelUnmatchedError",
  { source: Schema.String },
) {
  override get message(): string {
    return "No file at that path matches a speech model that is not installed yet.";
  }
}

export class SpeechDownloadCancelledError extends Schema.TaggedError<SpeechDownloadCancelledError>()(
  "SpeechDownloadCancelledError",
  { modelId: Schema.String },
) {}

export class SpeechUnsupportedLanguageError extends Schema.TaggedError<SpeechUnsupportedLanguageError>()(
  "SpeechUnsupportedLanguageError",
  { language: Schema.String },
) {}

export type SpeechError =
  | SpeechUnsupportedLanguageError
  | SpeechOperationError
  | SpeechInvalidAudioError
  | SpeechUnsupportedPlatformError
  | SpeechModelNotFoundError
  | SpeechModelUnmatchedError
  | SpeechDownloadCancelledError
  | SpeechBusyError;

const isSpeechError = Schema.is(
  Schema.Union([
    SpeechUnsupportedLanguageError,
    SpeechInvalidAudioError,
    SpeechUnsupportedPlatformError,
    SpeechBusyError,
    SpeechModelNotFoundError,
    SpeechModelUnmatchedError,
    SpeechDownloadCancelledError,
    SpeechOperationError,
  ]),
);

type LoadedModel = Awaited<ReturnType<typeof loadNativeSpeechModel>>;
type SpeechModels = { readonly models: ReadonlyArray<EnvironmentSpeechModel> };

export type SpeechStream = {
  readonly feed: (
    pcm: Uint8Array,
  ) => Effect.Effect<Awaited<ReturnType<LoadedModel["feed"]>>, SpeechError>;
  readonly finish: Effect.Effect<string, SpeechError>;
};

export type SpeechStreamWire = {
  readonly audioEncoding: SpeechAudioEncoding;
  readonly partialText: boolean;
  // SCIENT-FORK: the installed model dictation chose; without it the selected one streams.
  readonly modelId?: string;
};
const DEFAULT_STREAM_WIRE: SpeechStreamWire = { audioEncoding: "float32", partialText: true };

export const NativeSpeechRuntime = Context.Reference<{
  readonly loadNativeSpeechModel: typeof loadNativeSpeechModel;
  readonly listNativeSpeechGpuDevices: typeof listNativeSpeechGpuDevices;
}>("t3/speech/NativeSpeechRuntime", {
  defaultValue: () => ({
    loadNativeSpeechModel,
    listNativeSpeechGpuDevices,
  }),
});

export class SpeechService extends Context.Service<
  SpeechService,
  {
    readonly openRecordingVad: (signal: AbortSignal) => Promise<{
      scoreFrames: LoadedModel["scoreFrames"];
      dispose: LoadedModel["dispose"];
    }>;
    readonly waitingForWorker: Effect.Effect<boolean>;
    readonly withRecordingWindow: <A>(
      path: string,
      acceleration: string,
      signal: AbortSignal,
      use: (worker: LoadedModel, signal: AbortSignal) => Promise<A>,
    ) => Promise<A>;
    readonly dictateLocal: (
      modelId: string,
      pcm: Uint8Array,
      options: SpeechTranscriptionOptions,
    ) => Effect.Effect<string, SpeechError>;
    readonly status: Effect.Effect<EnvironmentSpeechStatus, SpeechError>;
    readonly models: (includeBenchmarks: boolean) => Effect.Effect<SpeechModels, SpeechError>;
    readonly downloadModel: (
      modelId: string,
    ) => Effect.Effect<Required<EnvironmentSpeechModelDownload>, SpeechError>;
    readonly selectModel: (modelId: string) => Effect.Effect<SpeechModels, SpeechError>;
    readonly cancelDownload: (modelId: string) => Effect.Effect<SpeechModels, SpeechError>;
    readonly removeModel: (modelId: string) => Effect.Effect<SpeechModels, SpeechError>;
    /** Uses catalog model files already on this machine, from a file or folder path. */
    readonly linkModels: (source: string) => Effect.Effect<SpeechModels, SpeechError>;
    readonly prepareModel: Effect.Effect<void, SpeechError>;
    readonly unloadModel: () => Effect.Effect<void, SpeechError>;
    readonly transcribe: (
      audioBytes: Uint8Array,
      options: SpeechTranscriptionOptions,
      encoding?: SpeechAudioEncoding | "m4a",
    ) => Effect.Effect<string, SpeechError>;
    readonly startStream: (
      options: SpeechTranscriptionOptions,
      wire?: SpeechStreamWire,
    ) => Effect.Effect<SpeechStream, SpeechError, Scope.Scope>;
    readonly updateAcceleration: (
      acceleration: SpeechAcceleration,
    ) => Effect.Effect<EnvironmentSpeechStatus, SpeechError>;
    readonly updateModelUnloadTimeout: (
      timeout: SpeechModelUnloadTimeout,
    ) => Effect.Effect<EnvironmentSpeechStatus, SpeechError>;
  }
>()("t3/speech/SpeechService") {}

const countCue = (text: string, cue: string) => {
  if (!cue) return 0;
  const words = cue.split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])${words.join("\\s+")}(?![\\p{L}\\p{N}_])`, "giu");
  return text.match(pattern)?.length ?? 0;
};

const UNLOAD_MILLISECONDS: Record<Exclude<SpeechModelUnloadTimeout, "never">, number> = {
  immediately: 0,
  min_2: 2 * 60_000,
  min_5: 5 * 60_000,
  min_10: 10 * 60_000,
  min_15: 15 * 60_000,
  hour_1: 60 * 60_000,
};

const make = Effect.gen(function* () {
  // SCIENT-FORK: sampled only for explicit local dictation jobs.
  const analytics = yield* Effect.serviceOption(AnalyticsService.AnalyticsService);
  const platform = yield* HostProcess.Platform;
  const architecture = yield* HostProcess.Architecture;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const store = yield* SpeechModelStore.SpeechModelStore;
  const cleanupTagger = yield* SpeechCleanupTagger.SpeechCleanupTagger;
  const nativeRuntime = yield* NativeSpeechRuntime;
  const decodeVoice = yield* makeVoiceDecoder;
  const scope = yield* Effect.scope;
  const clock = yield* Clock.Clock;
  const now = () => clock.currentTimeMillisUnsafe();
  const libc = platform === "linux" ? yield* HostProcess.LinuxLibc : undefined;
  const unsupportedReason = isSpeechPlatformSupported(platform, architecture, libc)
    ? null
    : `voice transcription is not available on ${platform}-${architecture}`;

  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  const priority = new WindowPriority((expire) => {
    const timer = new AbortController();
    void run(
      Effect.sleep("2 seconds").pipe(
        Effect.provideService(Clock.Clock, clock),
        Effect.andThen(Effect.sync(expire)),
      ),
      { signal: timer.signal },
    ).catch(() => undefined);
    return () => timer.abort();
  });
  let retiring: Promise<void> | undefined;
  let model: LoadedModel | undefined;
  let loadedModelId: string | undefined;
  let loadedArtifact: string | undefined;
  let loadedAcceleration: string | undefined;
  const autoCpuModels = new Set<string>();
  let loading: Promise<LoadedModel> | undefined;
  const discoverGpuDevices = yield* Effect.tryPromise({
    try: () => nativeRuntime.listNativeSpeechGpuDevices(),
    catch: (cause) => new SpeechOperationError({ operation: "discover GPU devices", cause }),
  }).pipe(Effect.cachedWithTTL((exit) => (Exit.isSuccess(exit) ? Duration.infinity : "1 minute")));
  let downloading:
    | {
        modelId: string;
        downloaded: number;
        verifying: boolean;
        fiber: Deferred.Deferred<Fiber.Fiber<string, SpeechError>>;
      }
    | undefined;
  let activeTranscriptions = 0;
  // One native request at a time; the slot is a promise so unload waits for it.
  let activeOperation: Promise<unknown> | undefined;
  // SCIENT-FORK:START — Scient queues dictation behind native work instead of refusing it, and
  // behind a download only when it is the model the request uses (or the model is unknown).
  const operationBusy = (modelId?: string) =>
    Boolean(
      activeOperation ||
      (downloading && (modelId === undefined || downloading.modelId === modelId)),
    );
  // SCIENT-FORK:END
  let closing = false;
  // oxlint-disable-next-line effecttsgo/abort-controller-in-effect -- Cached native workers must also stop on service shutdown.
  let lifetime = new AbortController();
  let unloadTimeout: SpeechModelUnloadTimeout = "min_15";

  // Deadlines are absolute: the consumer fiber registers its sleep a few scheduler
  // hops after the request, so a relative delay would drift.
  const unloadRequests = yield* Queue.sliding<{ deadline: number } | null>(1);
  const clearUnloadTimer = () => Queue.offerUnsafe(unloadRequests, null);
  const scheduleUnload = (minimumDelayMs = 0) => {
    clearUnloadTimer();
    if (!model || closing || unloadTimeout === "never") return;
    Queue.offerUnsafe(unloadRequests, {
      deadline: now() + Math.max(minimumDelayMs, UNLOAD_MILLISECONDS[unloadTimeout]),
    });
  };

  const forgetModel = (target: LoadedModel) => {
    if (model !== target) return;
    model = undefined;
    loadedModelId = undefined;
    loadedArtifact = undefined;
    loadedAcceleration = undefined;
  };
  const unloadModel = () => {
    lifetime.abort();
    lifetime = new AbortController();
    return disposeModel();
  };
  // Stops the isolated process without waiting for native work to settle.
  const dropModel = (target: LoadedModel) => {
    if (model !== target) return;
    forgetModel(target);
    retiring = Promise.resolve(retiring)
      .then(() => target.dispose())
      .catch(() => undefined);
  };
  const disposeModel = async () => {
    if (model) dropModel(model);
    await retiring;
  };

  // Auto placement may land on a GPU the native engine cannot actually run; one retry on
  // this host's CPU recovers it. A GPU the person chose, and CPU itself, report the error.
  const canRetryOnCpu = (acceleration: SpeechAcceleration, loaded: LoadedModel) =>
    acceleration === "auto" && loaded.backend.toLowerCase() !== "cpu";

  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      closing = true;
      clearUnloadTimer();
      lifetime.abort();
      await loading?.catch(() => undefined);
      await disposeModel();
    }).pipe(Effect.andThen(cleanupTagger.release)),
  );

  yield* Stream.fromQueue(unloadRequests).pipe(
    Stream.switchMap((request) =>
      request === null
        ? Stream.empty
        : Stream.fromEffect(
            Effect.gen(function* () {
              yield* Effect.sleep(Math.max(0, request.deadline - now()));
              if (closing) return;
              if (activeOperation || activeTranscriptions || loading) {
                scheduleUnload(1000);
                return;
              }
              yield* Effect.promise(() => disposeModel().catch(() => undefined)).pipe(
                Effect.andThen(cleanupTagger.release),
                Effect.uninterruptible,
              );
            }),
          ),
    ),
    Stream.runDrain,
    Effect.forkScoped,
  );

  type SettingsSnapshot = Effect.Success<
    ServerSettings.ServerSettingsService["Service"]["getSettings"]
  >;

  const selectedModel = (settings: SettingsSnapshot): SpeechModel =>
    getSpeechModel(settings.speechModelId) ?? getSpeechModel(DEFAULT_SPEECH_MODEL_ID)!;

  let silenceRetryAt = 0;
  const acquireSilenceModel = Effect.fn("SpeechService.acquireSilenceModel")(function* (
    purpose: "installation" | "recording",
  ) {
    if (purpose === "recording" && now() < silenceRetryAt) return undefined;
    // A model download already fetches Silero; avoid racing on the shared .part file.
    if (purpose === "recording" && downloading) return yield* store.installedPath(SILERO_VAD);
    const path = yield* store.download(SILERO_VAD).pipe(
      Effect.timeout(purpose === "recording" ? "15 seconds" : "2 minutes"),
      Effect.orElseSucceed(() => undefined),
    );
    if (path !== undefined) {
      silenceRetryAt = 0;
      return path;
    }
    silenceRetryAt = now() + 10 * 60_000;
    yield* Effect.logWarning("Silero unavailable; using raw audio with bounded ASR processing.");
  });

  // Publish the reservation before forking: a cached transfer can finish before forkIn returns.
  const downloadFiber = Effect.fn("SpeechService.downloadFiber")(function* (modelId: string) {
    const definition = getSpeechModel(modelId);
    if (!definition) return yield* new SpeechModelNotFoundError({ modelId });
    if (closing || (downloading ? downloading.modelId !== modelId : activeOperation))
      return yield* new SpeechBusyError({ operation: "model download" });
    if (downloading) return yield* Deferred.await(downloading.fiber);
    const transfer = {
      modelId,
      downloaded: 0,
      verifying: false,
      fiber: Deferred.makeUnsafe<Fiber.Fiber<string, SpeechError>>(),
    };
    downloading = transfer;
    const fiber = yield* store
      .download(definition, {
        onProgress: (downloaded) => {
          transfer.downloaded = downloaded;
          transfer.verifying = false;
        },
        onVerificationStart: () => {
          transfer.verifying = true;
        },
      })
      .pipe(
        (modelDownload) =>
          Effect.all([modelDownload, acquireSilenceModel("installation")], { concurrency: 2 }),
        Effect.map(([modelPath]) => modelPath),
        Effect.mapError((cause) => speechError("model download", cause)),
        Effect.forkIn(scope),
      );
    fiber.addObserver(() => {
      if (downloading !== transfer) return;
      downloading = undefined;
      scheduleUnload();
    });
    yield* Deferred.succeed(transfer.fiber, fiber);
    return fiber;
  }, Effect.uninterruptible);

  const download = Effect.fn("SpeechService.download")(function* (modelId: string) {
    const exit = yield* Fiber.await(yield* downloadFiber(modelId));
    if (Exit.isSuccess(exit)) return exit.value;
    return yield* Cause.hasInterruptsOnly(exit.cause)
      ? new SpeechDownloadCancelledError({ modelId })
      : Effect.failCause(exit.cause);
  });

  const installedModelPath = (definition: SpeechModel) =>
    store.installedPath(definition).pipe(
      Effect.filterOrFail(
        (modelPath) => modelPath !== undefined,
        () => new SpeechModelNotFoundError({ modelId: definition.id }),
      ),
    );

  const modelPathApi = (path: string) =>
    platform === "win32" || NodePath.win32.parse(NodePath.win32.normalize(path)).root.length > 1
      ? NodePath.win32
      : NodePath.posix;

  const normalizeModelPath = (path: string) =>
    modelPathApi(path) === NodePath.win32
      ? NodePath.win32.normalize(path).toLowerCase()
      : NodePath.posix.normalize(path);

  const loadModel = async (
    modelPath: string,
    definition: Pick<SpeechModel, "id"> & Partial<Pick<SpeechModel, "revision">>,
    signal = lifetime.signal,
    requestedAcceleration = "auto",
    vadPath?: string,
    prewarmTimeout?: SpeechModelUnloadTimeout,
  ) => {
    const acceleration =
      requestedAcceleration === "auto" && autoCpuModels.has(definition.id)
        ? "cpu"
        : requestedAcceleration;
    const artifact = JSON.stringify([
      normalizeModelPath(modelPath),
      definition.id,
      definition.revision,
    ]);
    const scheduleAfterLoad = () =>
      scheduleUnload(
        prewarmTimeout === "immediately" &&
          unloadTimeout === "immediately" &&
          !activeOperation &&
          !activeTranscriptions
          ? PREPARED_MODEL_IDLE_MS
          : 0,
      );
    // A prewarm may be loading another model or acceleration; wait for it, then check again.
    for (let pending = loading; pending; pending = loading) await pending.catch(() => undefined);
    signal.throwIfAborted();
    if (
      model &&
      !model.isStopped?.() &&
      loadedArtifact === artifact &&
      loadedAcceleration === acceleration
    ) {
      scheduleAfterLoad();
      return model;
    }
    // A prewarm holds no busy slot, so it must not replace the worker a recording is using.
    if (prewarmTimeout !== undefined && (closing || activeOperation))
      throw new SpeechBusyError({ operation: "model preparation" });
    // No await before `loading = pending`: a caller that arrives during disposal joins this load.
    const pending = disposeModel()
      .then(() => {
        signal.throwIfAborted();
        return nativeRuntime.loadNativeSpeechModel(
          modelPath,
          signal,
          undefined,
          acceleration,
          false,
          "asr",
          vadPath,
        );
      })
      .then(async (loaded) => {
        if (closing || signal.aborted) {
          await loaded.dispose();
          signal.throwIfAborted();
          throw new SpeechBusyError({ operation: "model preparation" });
        }
        model = loaded;
        loadedModelId = definition.id;
        loadedArtifact = artifact;
        loadedAcceleration = acceleration;
        scheduleAfterLoad();
        return loaded;
      });
    const release = () => {
      if (loading === pending) loading = undefined;
    };
    loading = pending;
    try {
      return await pending;
    } finally {
      release();
    }
  };

  const speechError = (operation: string, cause: unknown): SpeechError =>
    isSpeechError(cause) ? cause : new SpeechOperationError({ operation, cause });

  const attempt = <A>(operation: string, run: (signal: AbortSignal) => Promise<A>) =>
    Effect.tryPromise({ try: run, catch: (cause) => speechError(operation, cause) });

  // A failed load or discarded stream can also leave no model to start the idle timer.
  const releaseIfUnloaded = Effect.suspend(() => (model ? Effect.void : cleanupTagger.release));

  // The busy slot is released by a finalizer, so interrupting the fiber frees it at
  // once instead of waiting for native work that may never settle.
  const exclusive = <A, E, R>(
    operation: string,
    effect: Effect.Effect<A, E, R>,
    blockedByDownload = () => Boolean(downloading),
  ) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.suspend<A, E | SpeechBusyError, R>(() => {
        if (closing || activeOperation || blockedByDownload())
          return Effect.fail(new SpeechBusyError({ operation }));
        const gate = Promise.withResolvers<void>();
        activeOperation = gate.promise;
        return restore(effect).pipe(
          Effect.ensuring(releaseIfUnloaded),
          Effect.ensuring(
            Effect.sync(() => {
              if (activeOperation === gate.promise) activeOperation = undefined;
              scheduleUnload();
              gate.resolve();
            }),
          ),
        );
      }),
    );

  const readSettings = (operation: string) =>
    serverSettings.getSettings.pipe(
      Effect.tap((settings) =>
        Effect.sync(() => {
          if (settings.speechAcceleration !== "auto") autoCpuModels.clear();
          if (unloadTimeout !== settings.speechModelUnloadTimeout) {
            unloadTimeout = settings.speechModelUnloadTimeout;
            scheduleUnload();
          }
        }),
      ),
      Effect.mapError((cause) => new SpeechOperationError({ operation, cause })),
    );

  const writeSettings = (
    operation: string,
    patch: Parameters<ServerSettings.ServerSettingsService["Service"]["updateSettings"]>[0],
  ) =>
    serverSettings
      .updateSettings(patch)
      .pipe(Effect.mapError((cause) => new SpeechOperationError({ operation, cause })));

  const currentStatus = Effect.fn("SpeechService.currentStatus")(function* (
    settings: SettingsSnapshot,
  ): Effect.fn.Return<EnvironmentSpeechStatus> {
    if (unsupportedReason) return { supported: false, reason: unsupportedReason };
    const definition = selectedModel(settings);
    const ready = yield* store.isReady(definition);
    const gpuDevices = yield* discoverGpuDevices.pipe(Effect.orElseSucceed(() => []));
    const autoUsesCpu =
      gpuDevices.length === 0 ||
      autoCpuModels.has(definition.id) ||
      (loadedModelId === definition.id &&
        loadedAcceleration === "auto" &&
        model?.backend.toLowerCase() === "cpu");
    return {
      supported: true,
      state: activeTranscriptions > 0 ? "transcribing" : ready ? "ready" : "missing-model",
      modelId: definition.id,
      model: definition.name,
      size: definition.size,
      supportsStreaming: definition.supportsStreaming,
      supportsBufferedStreaming: true,
      supportsModelLinking: true,
      supportsStreamPcm16: true,
      supportsStreamModel: true, // SCIENT-FORK
      supportsConcurrentPreparation: true,
      supportsTranslation: definition.supportsTranslation,
      languages: definition.languages,
      supportsLanguageDetection: definition.supportsLanguageDetection,
      acceleration: settings.speechAcceleration,
      benchmarkTier:
        settings.speechAcceleration === "cpu" ||
        (settings.speechAcceleration === "auto" && autoUsesCpu)
          ? "cpu"
          : "accelerated",
      modelUnloadTimeout: settings.speechModelUnloadTimeout,
      modelLoadState: activeOperation || loading ? "busy" : model ? "loaded" : "unloaded",
      gpuDevices,
    };
  });

  const listModels = Effect.fn("SpeechService.listModels")(function* (
    settings: SettingsSnapshot,
    includeBenchmarks: boolean,
  ): Effect.fn.Return<SpeechModels> {
    const selected = selectedModel(settings);
    const models = yield* Effect.forEach(
      SPEECH_MODELS,
      (definition) =>
        Effect.all([store.isReady(definition), store.linkedFrom(definition)]).pipe(
          Effect.map(([ready, linkedFrom]): EnvironmentSpeechModel => {
            const operation = downloading?.modelId === definition.id ? downloading : undefined;
            return {
              id: definition.id,
              name: definition.name,
              description: definition.description,
              size: definition.size,
              languages: definition.languages,
              accuracy: definition.accuracy,
              speed: definition.speed,
              ...(includeBenchmarks ? { benchmark: definition.benchmark } : {}),
              recommended: definition.recommended,
              supportsStreaming: definition.supportsStreaming,
              supportsLanguageDetection: definition.supportsLanguageDetection,
              supportsTranslation: definition.supportsTranslation,
              active: ready && selected.id === definition.id,
              state: operation
                ? operation.verifying
                  ? "verifying"
                  : "downloading"
                : ready
                  ? "installed"
                  : "downloadable",
              ...(operation ? { downloaded: operation.downloaded } : {}),
              ...(ready && linkedFrom ? { linkedFrom } : {}),
            };
          }),
        ),
      { concurrency: "unbounded" },
    );
    return { models };
  });

  const freshStatus = (operation: string) =>
    readSettings(operation).pipe(Effect.flatMap(currentStatus));
  const readModels = (includeBenchmarks: boolean) =>
    readSettings("model listing").pipe(
      Effect.flatMap((settings) => listModels(settings, includeBenchmarks)),
    );
  const modelsEffect = readModels(false);

  const requireSupported = Effect.suspend(() =>
    unsupportedReason
      ? Effect.fail(new SpeechUnsupportedPlatformError({ platform, architecture }))
      : Effect.void,
  );

  // English final transcripts go through the cleanup tagger when it is installed and answers
  // in time; anything else keeps the word-list filler removal.
  const finalizeTranscript = Effect.fn("SpeechService.finalizeTranscript")(function* (
    text: string,
    options: SpeechTranscriptionOptions,
    language: string | undefined,
    modelId: string,
    terms: ReadonlyArray<string>,
  ) {
    if (!options.speechRemoveFillerWords) return text.trim();
    const cue = options.speechCorrectionWord?.trim() ?? "";
    if (language?.split(/[-_]/, 1)[0]?.toLowerCase() === "en") {
      const cleaned = yield* cleanupTagger.clean({
        text,
        asr: /parakeet/i.test(modelId) ? "parakeet" : "qwen3",
        terms: [...(options.speechHints ?? []), ...terms, cue],
      });
      // The correction cue is kept for the separately consented cleanup pass.
      if (cleaned !== undefined && countCue(cleaned, cue) === countCue(text, cue))
        return cleaned.trim();
    }
    return removeSpeechFillerWords(text, language, options.speechCorrectionWord).trim();
  });

  // Prewarm: loads the selected model and Silero when installed. It holds no busy slot, so a
  // recording that starts meanwhile joins the same load instead of failing or loading twice.
  const prepareModel = Effect.gen(function* () {
    // Selection invalidates the old load before it saves the new model id.
    if (activeOperation) return yield* new SpeechBusyError({ operation: "model preparation" });
    const { signal } = lifetime;
    const settings = yield* readSettings("model preparation");
    yield* requireSupported;
    const definition = selectedModel(settings);
    if (closing || downloading?.modelId === definition.id) return;
    const modelPath = yield* installedModelPath(definition);
    const vadPath = yield* store.installedPath(SILERO_VAD);
    // The load and its deadline run in the service scope: a client that leaves must not abort a
    // load a recording may be waiting on, and a stalled load must still end.
    // oxlint-disable-next-line effecttsgo/abort-controller-in-effect -- The load outlives the request fiber by design.
    const stall = new AbortController();
    const load = yield* attempt("model preparation", () =>
      loadModel(
        modelPath,
        definition,
        AbortSignal.any([stall.signal, signal]),
        settings.speechAcceleration,
        vadPath,
        settings.speechModelUnloadTimeout,
      ),
    ).pipe(
      Effect.timeoutOrElse({
        duration: "2 minutes",
        orElse: () =>
          Effect.sync(() => stall.abort()).pipe(
            Effect.andThen(
              Effect.fail(
                new SpeechOperationError({
                  operation: "model preparation",
                  cause: new Cause.TimeoutError(),
                }),
              ),
            ),
          ),
      }),
      Effect.onError(() => (activeOperation ? Effect.void : releaseIfUnloaded)),
      Effect.forkIn(scope),
    );
    yield* Fiber.join(load).pipe(
      Effect.catchIf(
        () => signal.aborted,
        () => Effect.void,
      ),
    );
  }).pipe(Effect.withSpan("SpeechService.prepareModel"));

  const silenceModelPath = Effect.fn("SpeechService.silenceModelPath")(function* (
    loaded: LoadedModel,
    options: SpeechTranscriptionOptions,
    nativeStreaming: boolean,
  ) {
    if (!options.speechSilenceFiltering && (nativeStreaming || loaded.supportsLongForm))
      return undefined;
    return yield* acquireSilenceModel("recording");
  });

  // SCIENT-FORK:START — aggregate stages only. Never persist a model identifier.
  type Stages = {
    queueMs?: number;
    loadMs?: number;
    inferenceMs?: number;
    backend?: string;
    modelSize?: string;
    fallback?: boolean;
    cold?: boolean;
  };
  // SCIENT-FORK:END
  const transcribeHeld = Effect.fn("SpeechService.transcribeHeld")(function* (
    audioBytes: Uint8Array,
    options: SpeechTranscriptionOptions,
    modelId?: string,
    encoding: SpeechAudioEncoding | "m4a" = "float32",
    stages?: Stages,
  ) {
    const settings = yield* readSettings("transcription");
    return yield* Effect.gen(function* () {
      yield* requireSupported;
      // Bound decoded PCM16 to the same duration as a 1 GiB Float32 upload.
      const samples =
        encoding === "m4a"
          ? yield* decodeVoice(audioBytes, 512 * 1024 * 1024)
          : Option.some(audioBytes);
      if (Option.isNone(samples))
        return yield* new SpeechInvalidAudioError({
          byteLength: audioBytes.byteLength,
          message: "Invalid M4A audio.",
        });
      const pcm = yield* Effect.try({
        try: () => decodeSpeechPcm(samples.value, encoding === "m4a" ? "pcm16" : encoding),
        catch: (cause) => speechError("transcription", cause),
      });
      if (pcm.length === 0) return "";
      activeTranscriptions += 1;
      return yield* Effect.gen(function* () {
        const definition = modelId ? getSpeechModel(modelId) : selectedModel(settings);
        if (!definition) return yield* new SpeechModelNotFoundError({ modelId: modelId! });
        const language = effectiveSpeechLanguage(definition, options.speechLanguage);
        if (modelId && options.speechLanguage !== "auto" && language !== options.speechLanguage)
          return yield* new SpeechUnsupportedLanguageError({ language: options.speechLanguage });
        const translateToEnglish =
          options.speechTranslateToEnglish && definition.supportsTranslation && language !== "en";
        const modelPath = yield* installedModelPath(definition);
        // SCIENT-FORK:START
        const priorModel = model;
        const loadStart = now();
        if (stages) {
          stages.cold = loadedModelId !== definition.id || !model;
          stages.modelSize =
            definition.size < 256 * 1024 * 1024
              ? "small"
              : definition.size < 1024 ** 3
                ? "medium"
                : "large";
        }
        // SCIENT-FORK:END
        const loaded = yield* Effect.tryPromise({
          try: (signal) =>
            loadModel(
              modelPath,
              definition,
              AbortSignal.any([signal, lifetime.signal]),
              settings.speechAcceleration,
            ),
          catch: (cause) => speechError("model preparation", cause),
        });
        if (stages) {
          stages.loadMs = Math.max(0, now() - loadStart);
          stages.cold = loaded !== priorModel;
          stages.fallback =
            stages.cold && "loadedAfterCpuRetry" in loaded && loaded.loadedAfterCpuRetry === true;
        }
        const vadPath = yield* silenceModelPath(loaded, options, false);
        const { hints: recognitionWords, spell } = modelId
          ? legacyDictationVocabulary(options)
          : legacyUploadVocabulary(options, settings.transcriptionWords, language);
        // The vocabulary capability guarantees plain transcription, not translation.
        const vocabularyFor = (inference: LoadedModel) =>
          inference.supportsVocabulary && !translateToEnglish ? recognitionWords : [];
        const transcribeWith = (inference: LoadedModel) =>
          Effect.tryPromise({
            try: (signal) => {
              if (stages)
                stages.backend =
                  !inference.backend || inference.backend === "unknown"
                    ? "unknown"
                    : inference.backend.toLowerCase() === "cpu"
                      ? "cpu"
                      : "accelerated";
              // Interruption kills the isolated process; the next request reloads the model.
              signal.addEventListener("abort", () => dropModel(inference), { once: true });
              const hint = nativeSpeechLanguage(inference.languages, language);
              return inference.transcribe(
                pcm,
                {
                  timestamps: "none",
                  ...(hint ? { language: hint } : {}),
                  ...(translateToEnglish
                    ? { task: "translate" as const, targetLanguage: "en" as const }
                    : {}),
                  ...(vocabularyFor(inference).length > 0 ? { vocabulary: recognitionWords } : {}),
                },
                options.speechSilenceFiltering,
                vadPath,
              );
            },
            catch: (cause) => {
              dropModel(inference);
              return speechError("inference", cause);
            },
          });
        const inferenceStart = now();
        const result = yield* transcribeWith(loaded).pipe(
          Effect.catch((error) => {
            if (!canRetryOnCpu(settings.speechAcceleration, loaded)) return Effect.fail(error);
            return Effect.tryPromise({
              try: (signal) =>
                loadModel(modelPath, definition, AbortSignal.any([signal, lifetime.signal]), "cpu"),
              catch: (cause) => speechError("model preparation", cause),
            }).pipe(
              Effect.flatMap((cpu) => {
                autoCpuModels.add(definition.id);
                if (stages) stages.fallback = true;
                return transcribeWith(cpu);
              }),
            );
          }),
        );
        if (stages) stages.inferenceMs = Math.max(0, now() - inferenceStart);
        return yield* finalizeTranscript(
          spell(result.text),
          options,
          translateToEnglish ? "en" : language === "auto" ? undefined : language,
          definition.id,
          recognitionWords,
        );
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            activeTranscriptions -= 1;
          }),
        ),
      );
    });
  });
  const waitForOperation = async (signal: AbortSignal, modelId?: string) => {
    while (operationBusy(modelId)) {
      signal.throwIfAborted();
      if (activeOperation) {
        const completion = activeOperation;
        await run(
          Effect.promise(() => completion),
          { signal },
        );
      } else if (downloading && (modelId === undefined || downloading.modelId === modelId))
        await run(Deferred.await(downloading.fiber).pipe(Effect.flatMap(Fiber.await)), { signal });
    }
    signal.throwIfAborted();
  };
  const dictate = Effect.fn("SpeechService.dictate")(function* (
    pcm: Uint8Array,
    options: SpeechTranscriptionOptions,
    modelId?: string,
    encoding: SpeechAudioEncoding | "m4a" = "float32",
  ) {
    const started = now();
    const stages: Stages | undefined = modelId ? { fallback: false } : undefined;
    const usedModelId = modelId ?? selectedModel(yield* readSettings("transcription")).id;
    const outcome = yield* Effect.tryPromise({
      try: (signal) => {
        const request = AbortSignal.any([signal, lifetime.signal]);
        return priority.dictate(now(), request, async (admitted) => {
          do {
            await waitForOperation(request, usedModelId);
          } while (operationBusy(usedModelId));
          request.throwIfAborted();
          const gate = Promise.withResolvers<void>();
          activeOperation = gate.promise;
          admitted();
          try {
            if (stages) stages.queueMs = Math.max(0, now() - started);
            return await run(
              transcribeHeld(pcm, options, modelId, encoding, stages).pipe(Effect.result),
              {
                signal: request,
              },
            );
          } finally {
            await retiring;
            if (activeOperation === gate.promise) activeOperation = undefined;
            scheduleUnload();
            gate.resolve();
          }
        });
      },
      catch: (cause) => speechError("local dictation", cause),
    });
    // SCIENT-FORK:START — actual backend, including automatic CPU recovery.
    if (stages && Option.isSome(analytics)) {
      yield* analytics.value
        .record("work.observed", {
          signal: "speech",
          step: outcome._tag === "Failure" ? "failed" : "inference",
          ...stages,
          elapsedMs: Math.max(0, now() - started),
        })
        .pipe(Effect.ignoreCause);
    }
    // SCIENT-FORK:END
    if (outcome._tag === "Failure") return yield* outcome.failure;
    return outcome.success;
  });
  const transcribe: SpeechService["Service"]["transcribe"] = (pcm, options, encoding) =>
    dictate(pcm, options, undefined, encoding);

  // Stream setup shares the public startStream span.
  const openStream = Effect.fnUntraced(function* (
    options: SpeechTranscriptionOptions,
    wire: SpeechStreamWire,
  ) {
    const operation = "streaming transcription";
    yield* requireSupported;
    const released = Promise.withResolvers<void>();
    // oxlint-disable-next-line effecttsgo/abort-controller-in-effect -- Stream cancellation must abort native work independently of the caller fiber.
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, lifetime.signal]);
    let finished = false;
    let closed = false;
    let started = false;
    let loaded: LoadedModel | undefined;
    // SCIENT-FORK: dictation streams with the model it names.
    const usedModelId = wire.modelId ?? selectedModel(yield* readSettings(operation)).id;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (activeOperation !== released.promise) return;
        activeTranscriptions -= 1;
        activeOperation = undefined;
        scheduleUnload();
        released.resolve();
      }),
    );
    yield* Effect.tryPromise({
      try: (interrupt) => {
        const request = AbortSignal.any([interrupt, signal]);
        return priority.dictate(now(), request, async (admitted) => {
          do {
            await waitForOperation(request, usedModelId);
          } while (operationBusy(usedModelId));
          request.throwIfAborted();
          activeOperation = released.promise;
          activeTranscriptions += 1;
          admitted();
        });
      },
      catch: (cause) => speechError(operation, cause),
    });
    yield* Effect.addFinalizer(() => releaseIfUnloaded);
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        closed = true;
        if (!finished) {
          const dispose = Effect.promise(async () => {
            controller.abort();
            if (loaded) {
              forgetModel(loaded);
              await loaded.dispose();
            }
          });
          if (loaded && started) {
            yield* attempt("reset stream", () => loaded!.reset()).pipe(
              Effect.timeout("2500 millis"),
              Effect.catch(() => dispose),
            );
          } else {
            yield* dispose;
          }
        }
      }),
    );
    const settings = yield* readSettings(operation);
    // SCIENT-FORK:START — a named model is used as `dictateLocal` uses it.
    const definition = wire.modelId ? getSpeechModel(wire.modelId) : selectedModel(settings);
    if (!definition) return yield* new SpeechModelNotFoundError({ modelId: usedModelId });
    // SCIENT-FORK:END
    if (downloading?.modelId === definition.id) return yield* new SpeechBusyError({ operation });
    const language = effectiveSpeechLanguage(definition, options.speechLanguage);
    // SCIENT-FORK:START
    if (wire.modelId && options.speechLanguage !== "auto" && language !== options.speechLanguage)
      return yield* new SpeechUnsupportedLanguageError({ language: options.speechLanguage });
    const { hints: recognitionWords, spell } = wire.modelId
      ? legacyDictationVocabulary(options)
      : legacyUploadVocabulary(options, settings.transcriptionWords, language);
    // SCIENT-FORK:END
    const [modelPath, installedVadPath] = yield* Effect.all(
      [installedModelPath(definition), store.installedPath(SILERO_VAD)],
      { concurrency: "unbounded" },
    );
    let streamModel = yield* attempt(operation, () =>
      loadModel(modelPath, definition, signal, settings.speechAcceleration, installedVadPath),
    );
    loaded = streamModel;
    const vadPath = yield* silenceModelPath(streamModel, options, streamModel.supportsStreaming);
    let translateToEnglish = false;
    // Native streaming decoders ignore vocabulary, so a stream with dictionary terms decodes
    // the finished recording once more the way a batch transcription would. Hints alone
    // (sent with nearly every recording) are not worth a second decode.
    // SCIENT-FORK:START — vocabulary is Scient's Words beyond the recording's own hints.
    const hasDictionaryTerms = recognitionWords.some(
      (term) => !(options.speechHints ?? []).includes(term),
    );
    // SCIENT-FORK:END
    const finalPass = () =>
      streamModel.supportsStreaming && streamModel.supportsVocabulary && hasDictionaryTerms;
    const finalVadPath = finalPass()
      ? yield* silenceModelPath(streamModel, options, false)
      : undefined;
    let nativeOptions: Parameters<LoadedModel["begin"]>[0] = { timestamps: "none" };
    const beginStream = async () => {
      translateToEnglish =
        options.speechTranslateToEnglish &&
        !streamModel.supportsStreaming &&
        definition.supportsTranslation &&
        streamModel.supportsTranslation &&
        language !== "en";
      const vocabulary =
        streamModel.supportsVocabulary && !translateToEnglish && recognitionWords.length
          ? recognitionWords
          : undefined;
      const hint = nativeSpeechLanguage(streamModel.languages, language);
      nativeOptions = {
        timestamps: "none",
        ...(hint ? { language: hint } : {}),
        ...(translateToEnglish ? { task: "translate", targetLanguage: "en" } : {}),
        ...(vocabulary ? { vocabulary } : {}),
      };
      await streamModel.begin(nativeOptions, options.speechSilenceFiltering, vadPath);
      started = true;
    };
    // Audio already fed is kept only for the final pass or while a CPU restart is still possible.
    const received: Float32Array[] = [];
    let retriedOnCpu = false;
    const shouldRetainForRetry = () =>
      !retriedOnCpu && canRetryOnCpu(settings.speechAcceleration, streamModel);
    const recoverOnCpu = async (cause: unknown) => {
      started = false;
      if (closed || signal.aborted || retriedOnCpu) throw cause;
      if (!canRetryOnCpu(settings.speechAcceleration, streamModel)) throw cause;
      retriedOnCpu = true;
      forgetModel(streamModel);
      await streamModel.dispose();
      if (closed || signal.aborted) throw cause;
      streamModel = await loadModel(modelPath, definition, signal, "cpu", installedVadPath);
      autoCpuModels.add(definition.id);
      loaded = streamModel;
      await beginStream();
      let update: Awaited<ReturnType<LoadedModel["feed"]>> | undefined;
      const replay = finalPass() ? [...received] : received.splice(0, received.length);
      for (const chunk of replay) {
        if (closed || signal.aborted) throw new Error("Speech stream is closed.");
        update = await streamModel.feed(chunk);
      }
      return update;
    };
    yield* attempt(operation, async () => {
      try {
        await beginStream();
      } catch (cause) {
        await recoverOnCpu(cause);
      }
    });
    let busy = false;
    // Client revisions stay monotonic across a native restart, whose own counter resets.
    let revisionBase = 0;
    let lastNativeRevision = 0;
    let lastRawCommitted = "";
    let lastCorrectedCommitted = "";
    const run = <A>(work: () => Promise<A>) =>
      attempt(operation, async () => {
        if (busy || finished || closed || !started || signal.aborted)
          throw new Error("Speech stream is not ready.");
        busy = true;
        try {
          return await work();
        } finally {
          busy = false;
        }
      });
    return {
      feed: (bytes: Uint8Array) =>
        run(async () => {
          if (bytes.byteLength > SPEECH_STREAM_MAX_CHUNK_BYTES)
            throw new SpeechInvalidAudioError({
              byteLength: bytes.byteLength,
              message: "Speech stream audio limit exceeded.",
            });
          const pcm = decodeSpeechPcm(bytes, wire.audioEncoding);
          if (finalPass() || shouldRetainForRetry()) received.push(pcm);
          let update: Awaited<ReturnType<LoadedModel["feed"]>> | undefined;
          try {
            update = await streamModel.feed(pcm);
          } catch (cause) {
            update = await recoverOnCpu(cause);
            revisionBase += lastNativeRevision;
            lastNativeRevision = 0;
            lastRawCommitted = "";
            lastCorrectedCommitted = "";
          }
          if (update) lastNativeRevision = update.revision;
          if (wire.partialText && update?.text) {
            if (update.text.committed !== lastRawCommitted) {
              lastRawCommitted = update.text.committed;
              lastCorrectedCommitted = spell(update.text.committed);
            }
          }
          return {
            revision: revisionBase + (update?.revision ?? lastNativeRevision),
            text:
              wire.partialText && update?.text
                ? {
                    committed: lastCorrectedCommitted,
                    tentative: spell(update.text.tentative),
                  }
                : null,
          };
        }),
      finish: run(async () => {
        let text: string;
        try {
          text = await streamModel.finish().catch(async (cause: unknown) => {
            await recoverOnCpu(cause);
            if (closed || signal.aborted) throw cause;
            return streamModel.finish();
          });
        } catch (cause) {
          started = false;
          throw cause;
        }
        if (text && finalPass()) {
          const recording = new Float32Array(
            received.reduce((sum, chunk) => sum + chunk.length, 0),
          );
          let offset = 0;
          for (const chunk of received.splice(0, received.length)) {
            recording.set(chunk, offset);
            offset += chunk.length;
          }
          const inference = streamModel;
          text = await inference
            .transcribe(recording, nativeOptions, options.speechSilenceFiltering, finalVadPath)
            .then(
              (result) => result.text || text,
              () => {
                // The streamed text stands; a model that failed a run is not reused.
                dropModel(inference);
                return text;
              },
            );
        }
        finished = true;
        return spell(text);
      }).pipe(
        Effect.flatMap((text) =>
          finalizeTranscript(
            text,
            options,
            translateToEnglish ? "en" : language === "auto" ? undefined : language,
            definition.id,
            recognitionWords,
          ),
        ),
      ),
    };
  });

  const withRecordingWindow: SpeechService["Service"]["withRecordingWindow"] = (
    path,
    acceleration,
    signal,
    use,
  ) =>
    priority.recognize(AbortSignal.any([signal, lifetime.signal]), async (attemptSignal) => {
      do {
        await waitForOperation(attemptSignal);
      } while (operationBusy());
      const gate = Promise.withResolvers<void>();
      activeOperation = gate.promise;
      activeTranscriptions += 1;
      let worker: LoadedModel | undefined;
      const stop = () => {
        if (worker) dropModel(worker);
      };
      attemptSignal.addEventListener("abort", stop, { once: true });
      try {
        const pathApi = modelPathApi(path);
        const filename = pathApi.basename(path);
        const candidate = SPEECH_MODELS.find((entry) =>
          pathApi === NodePath.win32
            ? filename.toLowerCase() === entry.filename?.toLowerCase()
            : filename === entry.filename,
        );
        const installedPath = candidate
          ? await run(store.installedPath(candidate), { signal: attemptSignal })
          : undefined;
        const normalizedPath = normalizeModelPath(path);
        const definition =
          installedPath !== undefined && normalizeModelPath(installedPath) === normalizedPath
            ? candidate
            : { id: normalizedPath };
        worker = await loadModel(
          path,
          definition ?? { id: normalizedPath },
          AbortSignal.any([attemptSignal, lifetime.signal]),
          acceleration,
        );
        attemptSignal.throwIfAborted();
        return await use(worker, attemptSignal);
      } catch (error) {
        stop();
        throw error;
      } finally {
        attemptSignal.removeEventListener("abort", stop);
        await retiring?.catch(() => undefined);
        if (activeOperation === gate.promise) activeOperation = undefined;
        activeTranscriptions -= 1;
        scheduleUnload();
        gate.resolve();
      }
    });

  return SpeechService.of({
    openRecordingVad: async (signal) => {
      const request = AbortSignal.any([signal, lifetime.signal]);
      const path = await run(store.download(SILERO_VAD), { signal: request });
      return nativeRuntime.loadNativeSpeechModel(path, request, undefined, "cpu", true, "vad");
    },
    waitingForWorker: Effect.sync(() => priority.waiting(now())),
    withRecordingWindow,
    dictateLocal: Effect.fn("SpeechService.dictateLocal")((modelId, pcm, options) =>
      dictate(pcm, options, modelId),
    ),
    status: freshStatus("status"),
    models: readModels,
    prepareModel,
    unloadModel: Effect.fn("SpeechService.unloadModel")(() =>
      exclusive(
        "model unload",
        requireSupported.pipe(
          Effect.andThen(attempt("model unload", unloadModel)),
          Effect.uninterruptible,
        ),
        () => false,
      ),
    ),
    transcribe,
    startStream: Effect.fn("SpeechService.startStream")(function* (
      options,
      wire = DEFAULT_STREAM_WIRE,
    ) {
      const session = yield* Scope.fork(yield* Effect.scope);
      return yield* openStream(options, wire).pipe(
        Scope.provide(session),
        Effect.onError((cause) => Scope.close(session, Exit.failCause(cause))),
      );
    }),
    downloadModel: Effect.fn("SpeechService.downloadModel")(function* (modelId) {
      yield* requireSupported;
      const cancelled = yield* download(modelId).pipe(
        Effect.as(false),
        Effect.catchTags({ SpeechDownloadCancelledError: () => Effect.succeed(true) }),
      );
      return { ...(yield* modelsEffect), cancelled };
    }),
    selectModel: Effect.fn("SpeechService.selectModel")((modelId) =>
      exclusive(
        "model selection",
        Effect.gen(function* () {
          const definition = getSpeechModel(modelId);
          if (!definition || !(yield* store.isReady(definition)))
            return yield* new SpeechModelNotFoundError({ modelId });
          yield* attempt("model selection", unloadModel);
          yield* writeSettings("model selection", { speechModelId: modelId });
        }),
        () => downloading?.modelId === modelId,
      ).pipe(Effect.andThen(modelsEffect)),
    ),
    cancelDownload: Effect.fn("SpeechService.cancelDownload")((modelId) =>
      Effect.suspend(() =>
        downloading?.modelId === modelId
          ? Deferred.await(downloading.fiber).pipe(Effect.flatMap(Fiber.interrupt))
          : Effect.void,
      ).pipe(Effect.andThen(modelsEffect)),
    ),
    removeModel: Effect.fn("SpeechService.removeModel")((modelId) =>
      exclusive(
        "model removal",
        Effect.gen(function* () {
          const settings = yield* readSettings("model removal");
          const definition = getSpeechModel(modelId);
          if (!definition) return yield* new SpeechModelNotFoundError({ modelId });
          yield* attempt("model removal", async () => {
            await loading?.catch(() => undefined);
            if (loadedModelId === modelId) await disposeModel();
            await retiring;
          });
          yield* store
            .remove(definition)
            .pipe(Effect.mapError((cause) => speechError("model removal", cause)));
          autoCpuModels.delete(modelId);
          if (selectedModel(settings).id !== modelId) return;
          const candidates = yield* Effect.forEach(
            SPEECH_MODELS.filter((candidate) => candidate.id !== modelId),
            (candidate) =>
              store.isReady(candidate).pipe(Effect.map((ready) => ({ candidate, ready }))),
            { concurrency: "unbounded" },
          );
          const replacement = candidates.find(({ ready }) => ready)?.candidate;
          if (replacement) yield* writeSettings("model removal", { speechModelId: replacement.id });
        }),
      ).pipe(Effect.andThen(modelsEffect)),
    ),
    linkModels: Effect.fn("SpeechService.linkModels")(function* (source) {
      yield* requireSupported;
      const settings = yield* readSettings("model linking");
      const linked = yield* exclusive(
        "model linking",
        store
          .link(SPEECH_MODELS, source)
          .pipe(Effect.mapError((cause) => speechError("model linking", cause))),
      );
      const first = linked[0]?.id;
      if (first === undefined) return yield* new SpeechModelUnmatchedError({ source });
      if (!(yield* store.isReady(selectedModel(settings))))
        yield* writeSettings("model linking", { speechModelId: first });
      return yield* modelsEffect;
    }),
    updateAcceleration: Effect.fn("SpeechService.updateAcceleration")((acceleration) =>
      writeSettings("acceleration update", { speechAcceleration: acceleration }).pipe(
        Effect.andThen(freshStatus("acceleration update")),
      ),
    ),
    updateModelUnloadTimeout: Effect.fn("SpeechService.updateModelUnloadTimeout")((timeout) =>
      writeSettings("model unload timeout update", { speechModelUnloadTimeout: timeout }).pipe(
        Effect.andThen(freshStatus("model unload timeout update")),
      ),
    ),
  });
});

export const layer = Layer.effect(SpeechService, make);
