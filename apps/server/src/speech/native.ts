// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - native inference and IPC cleanup need killable Promise boundaries outside the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import * as NodeSea from "node:sea";
import type { TranscriptionResult } from "transcribe-cpp";
import type { SpeechStreamText } from "@t3tools/contracts";
import type { SpeakerTurn } from "../transcription/speakerAssignment.ts";
import { createSpeechAudio } from "./audio.ts";

// Inline the small child entry so the packaged CLI does not need a separate worker artifact.
const entry = `
const createSpeechAudio = ${createSpeechAudio.toString()};
let speech;
let model;
let threads;
let vadModel;
let vad;
let session;
let offlineSession;
let stream;
let audio;
let options;
let nativeStreaming;
let lowLatency;
let useVad;
let scored;
let revision;
let texts;
let heardAudio;
const warnVad = () => console.warn("Silero silence filtering unavailable; preserving raw recording and using bounded ASR chunks.");
const resetAsr = () => {
  if (stream) stream.reset();
  if (session) session.dispose();
  if (offlineSession) offlineSession.dispose();
  stream = session = offlineSession = undefined;
};
const newAudio = (filterSilence) => createSpeechAudio({
  frameSamples: 512, filterSilence, nativeStreaming,
  longForm: model.supports("long_form"), maxAudioMs: model.capabilities.maxAudioMs,
});
const openAsr = async () => {
  if (nativeStreaming) {
    session = model.createSession(threads);
    stream = await session.stream(lowLatency ? { ...options, family: lowLatency } : options);
  }
};
const disposeVad = () => {
  vad?.dispose();
  vadModel?.dispose();
  vad = vadModel = undefined;
};
const loadVad = async (vadPath) => {
  if (vadModel) return;
  vadModel = await speech.TranscribeModel.load(vadPath, { backend: "cpu" });
  if (vadModel.vadInfo.sampleRate !== 16000 || vadModel.vadInfo.frameSamples !== 512)
    throw new Error("Unsupported Silero model frames.");
  vad = vadModel.createVadSession({ nThreads: 1 });
};
const begin = async (message, live) => {
  resetAsr();
  options = message.options;
  nativeStreaming = live && model.capabilities.supportsStreaming;
  texts = [];
  scored = revision = 0;
  heardAudio = false;
  useVad = Boolean(message.vadPath) && (message.filterSilence ||
    (!nativeStreaming && !model.supports("long_form")));
  if (useVad) {
    try {
      await loadVad(message.vadPath);
      await vad.streamReset();
    } catch {
      disposeVad();
      useVad = false;
      warnVad();
    }
  }
  audio = newAudio(useVad && message.filterSilence);
  await openAsr();
};
const transcribe = async (pcm) => {
  try {
    // One session serves every chunk of a recording. model.transcribe would open its own with
    // the library's default thread count.
    offlineSession ??= model.createSession(threads);
    texts.push((await offlineSession.run(pcm, options)).text);
  } catch (error) {
    // A session that failed a run is not trusted with the next one.
    offlineSession?.dispose();
    offlineSession = undefined;
    if ((error?.constructor?.name !== "OutputTruncated" &&
         error?.constructor?.name !== "InputTooLong") || pcm.length <= 4000) throw error;
    const middle = Math.floor(pcm.length / 2);
    await transcribe(pcm.subarray(0, middle));
    await transcribe(pcm.subarray(middle));
  }
};
const decode = async (final) => {
  let preview = null;
  for (const pcm of audio.take(final)) {
    if (!pcm.length) continue;
    heardAudio = true;
    if (nativeStreaming) {
      const update = await stream.feed(pcm);
      if (update.committedChanged || update.tentativeChanged) {
        const text = stream.text;
        preview = { committed: text.committed, tentative: text.tentative };
      }
    } else {
      await transcribe(pcm);
      preview = { committed: texts.join(" ").trim(), tentative: "" };
    }
  }
  return preview;
};
const feed = async (pcm, final = false) => {
  if (pcm) audio.append(pcm);
  try {
    if (useVad) {
      if (pcm) {
        const result = await vad.streamFeed(pcm);
        audio.score(result.firstFrame, result.probs);
        if (result.firstFrame + result.probs.length !== Math.floor(audio.samples() / 512))
          throw new Error("Incomplete Silero frames.");
      }
      if (final) {
        const result = await vad.streamFlush();
        audio.score(result.firstFrame, result.probs);
        if (result.firstFrame + result.probs.length !== Math.ceil(audio.samples() / 512))
          throw new Error("Incomplete Silero tail.");
      }
    } else {
      const count = final ? Math.ceil(audio.samples() / 512) : Math.floor(audio.samples() / 512);
      audio.score(scored, new Array(count - scored).fill(1));
      scored = count;
    }
  } catch {
    // Replay on optional VAD failure, including audio it had withheld; ASR errors stay separate.
    const raw = audio.audio();
    useVad = false;
    warnVad();
    resetAsr();
    texts = [];
    heardAudio = false;
    audio = newAudio(false);
    audio.append(raw);
    scored = final ? Math.ceil(raw.length / 512) : Math.floor(raw.length / 512);
    audio.score(0, new Array(scored).fill(1));
    await openAsr();
  }
  return await decode(final);
};
let diarizer;
let diarizeStream;
let pyannote;
let heardChunks;
const toTurns = (segments) => segments.map((segment) => ({
  start: segment.t0Ms / 1000, end: segment.t1Ms / 1000, speaker: segment.speakerId,
}));
process.on("message", async (message) => {
  try {
    if (message.kind === "load" && message.role === "pyannote") {
      const sherpa = loadSherpaModule();
      pyannote = new sherpa.OfflineSpeakerDiarization({
        segmentation: { pyannote: { model: message.path }, numThreads: message.nThreads, debug: 0 },
        embedding: { model: message.embeddingPath, numThreads: message.nThreads, debug: 0 },
        clustering: { numClusters: -1, threshold: message.threshold },
        minDurationOn: 0.2,
        minDurationOff: 0.5,
      });
      if (pyannote.sampleRate !== 16000) throw new Error("Unsupported speaker model rate.");
      process.send({ type: "t3-speech-reply", ok: true, backend: "cpu" });
      return;
    }
    if (message.kind === "diarize-begin") {
      if (pyannote) {
        // Whole recording at once: the clustering needs every voice before it numbers them.
        pyannote.setConfig({ clustering: { numClusters: message.speakers ?? -1,
          threshold: pyannote.config.clustering.threshold } });
        heardChunks = [];
      } else {
        await diarizeStream?.reset();
        diarizer ??= model.createDiarizeSession(threads);
        diarizeStream = await diarizer.stream({ family: message.family });
      }
      process.send({ type: "t3-speech-reply", ok: true });
      return;
    }
    if (message.kind === "diarize-feed") {
      if (pyannote) heardChunks.push(message.pcm);
      else await diarizeStream.feed(message.pcm);
      process.send({ type: "t3-speech-reply", ok: true });
      return;
    }
    if (message.kind === "diarize-flush") {
      let turns;
      if (pyannote) {
        const samples = new Float32Array(heardChunks.reduce((size, chunk) => size + chunk.length, 0));
        let at = 0;
        for (const chunk of heardChunks) {
          samples.set(chunk, at);
          at += chunk.length;
        }
        heardChunks = undefined;
        turns = samples.length ? pyannote.process(samples) : [];
      } else {
        turns = toTurns((await diarizeStream.flush()).segments);
        diarizeStream = undefined;
      }
      process.send({ type: "t3-speech-reply", ok: true, turns: turns.map(({ start, end, speaker }) =>
        ({ start, end, speaker })) });
      return;
    }
    if (message.kind === "load") {
      speech = await loadSpeechModule(message.moduleUrl);
      const { TranscribeModel, getAvailableBackends } = speech;
      const device = message.acceleration.startsWith("gpu:")
        ? getAvailableBackends().find((item) =>
            (item.deviceType === "gpu" || item.deviceType === "igpu") &&
            JSON.stringify([item.kind, item.deviceId ?? item.name]) === message.acceleration.slice(4))
        : undefined;
      if (message.acceleration.startsWith("gpu:") && !device)
        throw new Error("The selected speech GPU is unavailable.");
      model = await TranscribeModel.load(message.path, device ? { device } : { backend: message.acceleration });
      threads = { nThreads: message.nThreads };
      if (message.role === "vad") {
        process.send({ type: "t3-speech-reply", ok: true, backend: model.backend });
        return;
      }
      if (message.role === "diarize") {
        process.send({ type: "t3-speech-reply", ok: true, backend: model.backend,
          maxSpeakers: model.diarizeInfo.maxSpeakers });
        return;
      }
      // A smaller window finalizes sooner but costs several times the compute, which only a
      // dedicated GPU absorbs; CPUs and integrated GPUs keep the model's own window.
      const buffered = { kind: "parakeet_buffered", chunkMs: 560, rightMs: 560 };
      lowLatency = model.device?.deviceType === "gpu" && model.capabilities.supportsStreaming &&
        model.accepts?.(buffered) ? buffered : undefined;
      // Loading Silero with the model keeps the first recording from waiting on it.
      if (message.vadPath) await loadVad(message.vadPath).catch(disposeVad);
      process.send({ type: "t3-speech-reply", ok: true, backend: model.backend,
        languages: model.capabilities.languages,
        supportsStreaming: model.capabilities.supportsStreaming,
        supportsLongForm: model.supports("long_form"),
        supportsTranslation: model.capabilities.supportsTranslate,
        supportsLanguageDetection: model.capabilities.supportsLanguageDetect,
        supportsVocabulary: model.supports("vocabulary"),
        supportsInitialPrompt: model.supports("initial_prompt"),
        supportsContextPrompt: model.supports("context_prompt") });
    } else if (message.kind === "begin") {
      await begin(message, true);
      process.send({ type: "t3-speech-reply", ok: true });
    } else if (message.kind === "feed") {
      const preview = await feed(message.pcm);
      process.send({ type: "t3-speech-reply", ok: true, revision: ++revision, preview });
    } else if (message.kind === "finish") {
      await feed(undefined, true);
      if (nativeStreaming && heardAudio) await stream.finalize();
      const text = nativeStreaming ? (heardAudio ? stream.text.full : "") : texts.join(" ").trim();
      resetAsr();
      audio = undefined;
      process.send({ type: "t3-speech-reply", ok: true, text });
    } else if (message.kind === "reset") {
      resetAsr();
      if (vad) await vad.streamReset();
      audio = undefined;
      process.send({ type: "t3-speech-reply", ok: true });
    } else if (message.kind === "score") {
      if (!vad) {
        if (model.vadInfo?.sampleRate !== 16000 || model.vadInfo.frameSamples !== 512)
          throw new Error("Unsupported Silero model frames.");
        vad = model.createVadSession({ nThreads: 1 });
      }
      const { probs } = await vad.streamFeed(message.pcm);
      process.send({ type: "t3-speech-reply", ok: true, probabilities: Array.from(probs) });
    } else if (message.kind === "window") {
      const options = message.options;
      const terms = message.hints.vocabulary ?? [];
      const promptText = message.hints.prompt?.trim();
      const supportsVocabulary = model.supports("vocabulary");
      const supportsContextPrompt = model.supports("context_prompt");
      const supportsInitialPrompt = model.supports("initial_prompt");
      if (supportsVocabulary && terms.length) options.vocabulary = terms;
      if (supportsContextPrompt || supportsInitialPrompt) {
        let prompt = "";
        const parts = [
          ...(supportsVocabulary ? [] : terms.map((value) => ({ value, separator: ", " }))),
          ...(promptText ? promptText.split(/\\s+/u).map((value) => ({ value, separator: " " })) : []),
        ];
        for (const { value, separator } of parts) {
          const candidate = prompt ? prompt + separator + value : value;
          let length = Buffer.byteLength(candidate);
          try { if (typeof model.tokenize === "function") length = model.tokenize(candidate).length; } catch {}
          if (length <= 96) prompt = candidate;
          else if (separator === " ") break;
        }
        if (prompt && supportsContextPrompt) options.prompt = prompt;
        else if (prompt && supportsInitialPrompt) options.family = { kind: "whisper", initialPrompt: prompt };
      }
      if (model.supports("temperature_fallback")) {
        options.family = { kind: "whisper", conditionOnPrevTokens: false, ...options.family };
      }
      const result = await model.transcribe(message.pcm, options);
      process.send({ type: "t3-speech-reply", ok: true, result });
    } else if (message.kind === "transcribe") {
      let text;
      try {
        await begin(message, false);
        await feed(message.pcm, true);
        text = texts.join(" ").trim();
      } finally {
        // The offline session lives for this batch only; a loaded model can idle for minutes.
        resetAsr();
        audio = undefined;
      }
      process.send({ type: "t3-speech-reply", ok: true, text });
    }
  } catch (error) {
    process.send({ type: "t3-speech-reply", ok: false,
      errorName: error?.constructor?.name,
      error: error instanceof Error ? error.stack ?? error.message : String(error) });
  }
});
// Exit teardown under in-flight native inference segfaults, so terminate without it.
process.on("disconnect", () => process.kill(process.pid, "SIGKILL"));
`;

type Reply = {
  readonly type: "t3-speech-reply";
  readonly ok: boolean;
  readonly text?: string;
  readonly result?: TranscriptionResult;
  readonly probabilities?: readonly number[];
  readonly errorName?: string;
  readonly error?: string;
  readonly supportsStreaming?: boolean;
  readonly supportsLongForm?: boolean;
  readonly supportsTranslation?: boolean;
  readonly supportsVocabulary?: boolean;
  readonly supportsInitialPrompt?: boolean;
  readonly supportsContextPrompt?: boolean;
  readonly supportsLanguageDetection?: boolean;
  readonly backend?: string;
  readonly languages?: unknown;
  readonly revision?: number;
  readonly preview?: SpeechStreamText | null;
  readonly maxSpeakers?: number;
  readonly turns?: readonly SpeakerTurn[];
};

/** Which local model finds speakers: Nemotron on transcribe-cpp, or pyannote on sherpa-onnx. */
export type SpeakerEngine = "nemotron" | "pyannote";

/** Where to find the pyannote pipeline's second model and how it clusters voices. */
type PyannoteOptions = { readonly embeddingPath: string; readonly threshold: number };

// transcribe-cpp has an import-only export. Load its disk entry with require so
// Node SEA can reach it, including its native dependencies.
const loaderEntry = `
  const { createRequire, findPackageJSON } = await import("node:module");
  const { dirname, join } = await import("node:path");
  const loadSpeechModule = async (moduleUrl) => {
    let speech;
    if (moduleUrl) speech = await import(moduleUrl);
    else {
      const packagePath = findPackageJSON("transcribe-cpp", baseUrl);
      if (!packagePath) throw new Error("The native speech package is unavailable.");
      speech = createRequire(packagePath)(join(dirname(packagePath), "dist/index.js"));
    }
    if (process.versions.electron && !process.env.TRANSCRIBE_LIBRARY) {
      const directory = speech.artifactDir();
      const unpacked = directory.replace(/\\.asar([\\\\/])/g, ".asar.unpacked$1");
      // Koffi opens native libraries outside Electron's ASAR-aware filesystem.
      if (unpacked !== directory) process.env.TRANSCRIBE_LIBRARY = join(unpacked,
        process.platform === "win32" ? "transcribe.dll"
          : process.platform === "darwin" ? "libtranscribe.dylib" : "libtranscribe.so");
    }
    return speech;
  };
  // sherpa-onnx-node finds its platform package beside it; Electron reads the native file from
  // the unpacked ASAR copy by itself.
  const loadSherpaModule = () => {
    const packagePath = findPackageJSON("sherpa-onnx-node", baseUrl);
    if (!packagePath) throw new Error("The speaker package is unavailable.");
    return createRequire(packagePath)(join(dirname(packagePath), "sherpa-onnx.js"));
  };
`;

const discoveryEntry = `
  const { getAvailableBackends } = await loadSpeechModule(moduleUrl);
  process.send(getAvailableBackends().filter((device) =>
    device.deviceType === "gpu" || device.deviceType === "igpu").map((device) => ({
      id: JSON.stringify([device.kind, device.deviceId ?? device.name]),
      name: device.description || device.name,
    })));
`;

export async function runNativeSpeechWorker(mode: "discover" | "model", moduleUrl?: string) {
  if (!process.send) throw new Error("Speech workers require an IPC channel.");
  const run = new Function(
    "baseUrl",
    "moduleUrl",
    `return (async () => {${loaderEntry}${mode === "discover" ? discoveryEntry : entry}})();`,
  ) as (baseUrl: string, moduleUrl?: string) => Promise<void>;
  await run(import.meta.url, moduleUrl);
}

function speechWorkerArgs(mode: "discover" | "model", moduleUrl?: string) {
  if (NodeSea.isSea()) return ["__speech-worker", mode, ...(moduleUrl ? [moduleUrl] : [])];
  // Normal Node and Electron hosts can evaluate the same entry without a sibling artifact.
  const loader = `const baseUrl = ${JSON.stringify(import.meta.url)};
    const moduleUrl = process.argv[1];${loaderEntry}`;
  return [
    "--input-type=module",
    "-e",
    loader + (mode === "discover" ? discoveryEntry : entry),
    ...(moduleUrl ? [moduleUrl] : []),
  ];
}

// A native library reports its failures on stderr. Read it through a pipe rather than inheriting
// the server's stderr, which would make the server's own writes block, and keep a short tail.
// The tail is the error's cause, never its message: native output stays out of messages.
const STDERR_TAIL_CHARS = 2000;
function keepStderrTail(stderr: NodeJS.ReadableStream | null): () => Error | undefined {
  let tail = "";
  stderr?.setEncoding("utf8");
  stderr?.on("data", (chunk: string) => {
    tail = (tail + chunk).slice(-STDERR_TAIL_CHARS);
  });
  return () => {
    const text = tail.trim();
    return text === "" ? undefined : new Error(text);
  };
}

export async function listNativeSpeechGpuDevices(moduleUrl?: string) {
  const child = NodeChildProcess.spawn(process.execPath, speechWorkerArgs("discover", moduleUrl), {
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  const stderrTail = keepStderrTail(child.stderr);
  return await new Promise<{ id: string; name: string }[]>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Speech device discovery timed out."));
    }, 10_000);
    child.on("message", (devices: unknown) => {
      if (
        Array.isArray(devices) &&
        devices.every(
          (device: unknown) =>
            typeof device === "object" &&
            device !== null &&
            "id" in device &&
            typeof device.id === "string" &&
            "name" in device &&
            typeof device.name === "string",
        )
      ) {
        clearTimeout(timer);
        resolve(devices);
        child.kill();
      }
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      child.kill();
      reject(error);
    });
    // "close" follows the last stderr chunk; "exit" can come first and drop the final diagnostics.
    child.once("close", (code) => {
      clearTimeout(timer);
      reject(new Error(`Speech device discovery exited (${code}).`, { cause: stderrTail() }));
    });
  });
}

/** Loads a model in an isolated process. "auto" retries on the CPU when GPU setup fails. */
export async function loadNativeSpeechModel(
  path: string,
  signal: AbortSignal,
  moduleUrl?: string,
  acceleration = "auto",
  gracefulStop = false,
  role: "asr" | "vad" = "asr",
  vadPath?: string,
) {
  const load = (placement: string) =>
    startNativeWorker(path, signal, moduleUrl, placement, gracefulStop, role, vadPath).then(
      asrModel,
    );
  try {
    return await load(acceleration);
  } catch (error) {
    if (acceleration !== "auto" || signal.aborted) throw error;
    return await load("cpu");
  }
}

/**
 * Loads a speaker model in its own process: Nemotron on transcribe-cpp ("auto" retries on the
 * CPU), or pyannote on sherpa-onnx. Audio goes in with `feedSpeakers` and turns come out of
 * `flushSpeakers`.
 */
export async function loadNativeSpeakerFinder(
  engine: SpeakerEngine,
  path: string,
  signal: AbortSignal,
  acceleration: string,
  pyannote?: PyannoteOptions,
) {
  const load = (placement: string) =>
    startNativeWorker(
      path,
      signal,
      undefined,
      placement,
      false,
      engine === "nemotron" ? "diarize" : "pyannote",
      undefined,
      pyannote,
    );
  let worker: NativeWorker;
  try {
    worker = await load(acceleration);
  } catch (error) {
    if (acceleration !== "auto" || signal.aborted) throw error;
    worker = await load("cpu");
  }
  const { loaded, send, dispose } = worker;
  return {
    maxSpeakers: loaded.maxSpeakers,
    /** Starts a recording; `speakers` is a known count, which only pyannote takes. */
    beginSpeakers: async (speakers?: number) => {
      await send({
        kind: "diarize-begin",
        speakers,
        family: { kind: "nemotron3_diar_diarize", preset: "very_high_latency" },
      });
    },
    feedSpeakers: async (pcm: Float32Array) => {
      await send({ kind: "diarize-feed", pcm });
    },
    /** Turns in seconds from the first sample fed, with the model's own speaker ids. */
    flushSpeakers: async () => {
      const { turns } = await send({ kind: "diarize-flush" });
      if (!turns) throw new Error("Invalid speaker response.");
      return turns;
    },
    dispose,
  };
}
export type NativeSpeakerFinder = Awaited<ReturnType<typeof loadNativeSpeakerFinder>>;

/** "diarize" is Nemotron on transcribe-cpp's DIARIZE role; "pyannote" loads sherpa-onnx. */
type NativeSpeechRole = "asr" | "vad" | "diarize" | "pyannote";

type NativeWorker = Awaited<ReturnType<typeof startNativeWorker>>;

async function startNativeWorker(
  path: string,
  signal: AbortSignal,
  moduleUrl?: string,
  acceleration = "auto",
  gracefulStop = false,
  role: NativeSpeechRole = "asr",
  vadPath?: string,
  pyannote?: PyannoteOptions,
) {
  signal.throwIfAborted();
  const child = NodeChildProcess.spawn(process.execPath, speechWorkerArgs("model"), {
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    serialization: "advanced",
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      // Backend registration can initialize drivers even when model placement is CPU.
      ...(acceleration === "cpu" ? { TRANSCRIBE_BACKENDS: "cpu" } : {}),
    },
  });
  let stopped = false;
  let stopRequested = false;
  let pending: ReturnType<typeof Promise.withResolvers<Reply>> | undefined;
  const exited = Promise.withResolvers<void>();
  const fail = (error: Error) => {
    stopped = true;
    pending?.reject(error);
    pending = undefined;
  };
  child.on("error", (error) => {
    fail(error);
    if (child.pid === undefined) {
      clearTimeout(escalation);
      signal.removeEventListener("abort", stop);
      exited.resolve();
    }
  });
  const stderrTail = keepStderrTail(child.stderr);
  // "close" follows the last stderr chunk; "exit" can come first and drop the final diagnostics.
  child.on("close", (code, exitSignal) => {
    fail(new Error(`Speech process exited (${exitSignal ?? code}).`, { cause: stderrTail() }));
    clearTimeout(escalation);
    signal.removeEventListener("abort", stop);
    exited.resolve();
  });
  child.on("message", (message: unknown) => {
    if (
      typeof message !== "object" ||
      message === null ||
      !("type" in message) ||
      message.type !== "t3-speech-reply"
    )
      return;
    const reply = message as Reply;
    const request = pending;
    pending = undefined;
    if (reply.ok) request?.resolve(reply);
    else {
      const error = new Error(reply.error ?? "Native speech failed.");
      if (reply.errorName) error.name = reply.errorName;
      request?.reject(error);
    }
  });
  let escalation: ReturnType<typeof setTimeout> | undefined;
  function stop() {
    if (stopRequested || child.exitCode !== null || child.signalCode !== null) return;
    stopRequested = true;
    fail(new Error("Speech process stopped."));
    // Never call native dispose while inference is active. The OS owns cleanup of the isolated process.
    if (gracefulStop) {
      child.kill("SIGTERM");
      escalation = setTimeout(() => child.kill("SIGKILL"), 1_000);
      escalation.unref();
    } else {
      child.kill("SIGKILL");
    }
  }
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  const send = (message: object) => {
    if (stopped) return Promise.reject(new Error("Speech process stopped."));
    if (pending) return Promise.reject(new Error("Speech process is busy."));
    const request = Promise.withResolvers<Reply>();
    pending = request;
    child.send(message, (error) => {
      if (error) {
        request.reject(error);
        if (pending === request) pending = undefined;
      }
    });
    return request.promise;
  };
  const dispose = async () => {
    stop();
    await exited.promise;
  };
  const cores = NodeOS.availableParallelism();
  let loaded: Reply;
  try {
    loaded = await send({
      kind: "load",
      path,
      moduleUrl,
      acceleration,
      role,
      vadPath,
      ...pyannote,
      // The library default is a thread per core, and those threads spin while they wait on
      // each other, so a decode on a machine busy with agents slows down several times over.
      // Half the cores avoids most of that at a modest cost when the machine is idle. Speaker
      // models gained nothing past 4 threads on a 4-core PC, and their output does not change.
      nThreads:
        role === "diarize" || role === "pyannote"
          ? Math.min(4, cores)
          : Math.min(cores, Math.max(2, Math.floor(cores / 2))),
    });
  } catch (error) {
    await dispose();
    throw error;
  }
  return {
    loaded,
    send,
    dispose,
    inFlight: () => pending?.promise,
    isStopped: () => stopped,
  };
}

function asrModel({ loaded, send, dispose, inFlight: running, isStopped }: NativeWorker) {
  return {
    backend: loaded.backend ?? "unknown",
    languages: Array.isArray(loaded.languages)
      ? loaded.languages.filter((entry): entry is string => typeof entry === "string")
      : [],
    supportsStreaming: loaded.supportsStreaming === true,
    supportsLongForm: loaded.supportsLongForm === true,
    supportsTranslation: loaded.supportsTranslation === true,
    supportsVocabulary: loaded.supportsVocabulary === true,
    supportsInitialPrompt: loaded.supportsInitialPrompt === true,
    supportsContextPrompt: loaded.supportsContextPrompt === true,
    supportsLanguageDetection: loaded.supportsLanguageDetection === true,
    supportsWindowHints:
      loaded.supportsVocabulary === true ||
      loaded.supportsInitialPrompt === true ||
      loaded.supportsContextPrompt === true,
    begin: async (options: NativeSpeechOptions, filterSilence: boolean, vadPath?: string) => {
      await send({ kind: "begin", options, filterSilence, vadPath });
    },
    feed: async (pcm: Float32Array) => {
      const reply = await send({ kind: "feed", pcm });
      if (typeof reply.revision !== "number" || reply.preview === undefined)
        throw new Error("Invalid speech stream response.");
      return { revision: reply.revision, text: reply.preview };
    },
    finish: async () => {
      const reply = await send({ kind: "finish" });
      if (typeof reply.text !== "string") throw new Error("Invalid speech stream response.");
      return reply.text;
    },
    reset: async () => {
      const inFlight = running();
      if (inFlight) {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            inFlight.catch(() => undefined),
            new Promise<never>((_, reject) => {
              timeout = setTimeout(
                () => reject(new Error("Speech stream reset timed out.")),
                1_000,
              );
            }),
          ]);
        } finally {
          clearTimeout(timeout);
        }
      }
      await send({ kind: "reset" });
    },
    transcribe: async (
      pcm: Float32Array,
      options: NativeSpeechOptions,
      filterSilence: boolean,
      vadPath?: string,
    ) => {
      const result = await send({ kind: "transcribe", pcm, options, filterSilence, vadPath });
      if (typeof result.text !== "string") throw new Error("Invalid speech process response.");
      return { text: result.text };
    },
    scoreFrames: async (pcm: Float32Array) => {
      const { probabilities } = await send({ kind: "score", pcm });
      if (!probabilities) throw new Error("Missing Silero frame.");
      return probabilities;
    },
    recognizeWindow: async (
      pcm: Float32Array,
      options: NativeWindowOptions = {},
    ): Promise<TranscriptionResult> => {
      const { result } = await send({
        kind: "window",
        pcm,
        hints: {
          vocabulary: options.vocabulary?.filter((term) => term.trim().length > 0).slice(0, 32),
          prompt: options.prompt,
        },
        options: { language: options.language, timestamps: "auto" },
      });
      if (!result) throw new Error("Invalid speech process response.");
      return result;
    },
    isStopped,
    dispose,
  };
}

export type NativeWindowOptions = {
  readonly language?: string | undefined;
  readonly vocabulary?: readonly string[] | undefined;
  readonly prompt?: string | undefined;
};

type NativeSpeechOptions = {
  readonly timestamps: "none";
  readonly task?: "translate";
  readonly targetLanguage?: "en";
  readonly language?: string;
  readonly vocabulary?: readonly string[];
};
