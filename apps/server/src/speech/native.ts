// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- native inference and IPC cleanup need killable Promise boundaries outside the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import * as NodeSea from "node:sea";
import type { TranscriptionResult } from "transcribe-cpp";
import type { SpeakerTurn } from "../transcription/speakerAssignment.ts";
import type { SpeechStreamText } from "@t3tools/contracts/speech";
import { createSpeechAudio } from "./audio.ts";
import { rawAsset } from "../rawAsset.ts";

const entry =
  `const createSpeechAudio = ${createSpeechAudio.toString()};\n` +
  rawAsset("speech/dictation.raw.mjs");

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
const loaderEntry = rawAsset("speech/loadSpeech.raw.mjs");

const discoveryEntry = rawAsset("speech/discoverSpeech.raw.mjs");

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
