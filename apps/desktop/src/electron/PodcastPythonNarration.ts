// @effect-diagnostics nodeBuiltinImport:off -- The Electron protocol adapter owns the Python worker's native stdio.
// @effect-diagnostics globalTimers:off -- Idle workers expire even when no protocol request is active.
import { app } from "electron";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeUtil from "node:util";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { PODCAST_LANGUAGES } from "@t3tools/contracts";
import {
  DEFAULT_DESKTOP_PODCAST_VOICES,
  desktopVoiceSupportsLanguage,
} from "@t3tools/shared/desktopPodcastVoices";
import { podcastPythonNarrationWorker } from "./PodcastPythonNarrationWorker.ts";
import type { PythonPodcastNarrator as DesktopPodcastNarrator } from "./PodcastPythonModelAssets.ts";

const run = NodeUtil.promisify(NodeChildProcess.execFile);
const windows = HostProcess.Platform.defaultValue() === "win32";
const runtimeVersion = "1";
const supertonicPackages = ["supertonic==1.3.1", "onnxruntime==1.24.4"];
const kittenPackages = [
  "kittentts @ https://github.com/KittenML/KittenTTS/releases/download/0.8.1/kittentts-0.8.1-py3-none-any.whl",
  "onnxruntime==1.24.4",
];
const chatterboxPackage =
  "chatterbox-tts @ https://codeload.github.com/resemble-ai/chatterbox/tar.gz/ab55923c27757c90cfcc407baa57dc25a7d25217";
// The upstream package also declares a Gradio demo dependency.
const chatterboxInferencePackages = [
  "numpy==1.26.4",
  "librosa==0.11.0",
  "s3tokenizer==0.3.0",
  "transformers==5.2.0",
  "diffusers==0.29.0",
  "resemble-perth @ https://codeload.github.com/resemble-ai/Perth/tar.gz/ff1c8ac55a976971245cdd53c18d6131ca00d993",
  "conformer==0.3.2",
  "safetensors==0.5.3",
  "pykakasi==2.3.0",
  "pyloudnorm==0.2.0",
  "omegaconf==2.4.0",
];

function workerEnvironment() {
  const env: NodeJS.ProcessEnv = {
    PATH: HostProcess.Environment.defaultValue().PATH,
    PYTHONIOENCODING: "utf-8",
    PYTHONNOUSERSITE: "1",
    PIP_CONFIG_FILE: windows ? "NUL" : "/dev/null",
    HF_HUB_OFFLINE: "1",
  };
  for (const key of [
    "SYSTEMROOT",
    "WINDIR",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "TEMP",
    "TMP",
    "TMPDIR",
  ])
    if (HostProcess.Environment.defaultValue()[key])
      env[key] = HostProcess.Environment.defaultValue()[key];
  return env;
}

function runtimeFolder(model: DesktopPodcastNarrator) {
  const profile = app.getPath("userData");
  // Python packages can exceed Windows path limits inside a nested candidate profile.
  const root = windows
    ? NodePath.join(
        HostProcess.Environment.defaultValue().LOCALAPPDATA ?? app.getPath("appData"),
        "Scient",
        "tts",
        NodeCrypto.createHash("sha256").update(profile).digest("hex").slice(0, 16),
      )
    : NodePath.join(profile, "speech-models");
  return NodePath.join(root, model, "python-" + runtimeVersion);
}
const runtimePython = (model: DesktopPodcastNarrator) =>
  NodePath.join(runtimeFolder(model), ...(windows ? ["Scripts", "python.exe"] : ["bin", "python"]));
const readyFile = (model: DesktopPodcastNarrator) =>
  NodePath.join(runtimeFolder(model), "scient-ready");
const readyVersion = (model: DesktopPodcastNarrator) =>
  model === "chatterbox" ? "2" : runtimeVersion;

export function removePodcastPythonNarrator(model: DesktopPodcastNarrator) {
  return NodeFSP.rm(runtimeFolder(model), { recursive: true, force: true });
}

export async function hasPodcastPythonNarrator(model: DesktopPodcastNarrator) {
  return Promise.all([
    NodeFSP.access(runtimePython(model)),
    NodeFSP.readFile(readyFile(model), "utf8"),
  ]).then(
    ([, version]) => version === readyVersion(model),
    () => false,
  );
}

async function findPython(model: DesktopPodcastNarrator) {
  const minor = model === "chatterbox" ? 11 : 10;
  const candidates = windows
    ? ([["py", "-3.11"], ["python"], ["python3"]] as const)
    : ([["python3.11"], ["python3"], ["python"]] as const);
  for (const [binary, ...args] of candidates) {
    try {
      await run(
        binary,
        [
          ...args,
          "-c",
          `import sys, venv; assert (3, ${minor}) <= sys.version_info[:2] <= (3, 12)`,
        ],
        {
          windowsHide: true,
          timeout: 10_000,
          env: workerEnvironment(),
        },
      );
      return { binary, args };
    } catch {
      // A platform may provide only one of the standard Python launchers.
    }
  }
  throw new Error("Install Python 3.11 with pip and restart Scient to download this narrator.");
}

export async function installPodcastPythonNarrator(model: DesktopPodcastNarrator) {
  if (await hasPodcastPythonNarrator(model)) return;
  const python = runtimePython(model);
  const env = {
    ...workerEnvironment(),
    PATH:
      NodePath.join(runtimeFolder(model), windows ? "Scripts" : "bin") +
      NodePath.delimiter +
      (HostProcess.Environment.defaultValue().PATH ?? ""),
  };
  const options = { env, windowsHide: true, timeout: 25 * 60_000, maxBuffer: 4 * 1024 * 1024 };
  try {
    const upgradeChatterbox =
      model === "chatterbox" &&
      (await NodeFSP.readFile(readyFile(model), "utf8").catch(() => undefined)) === runtimeVersion;
    if (!upgradeChatterbox) {
      const { binary, args } = await findPython(model);
      await run(binary, [...args, "-m", "venv", runtimeFolder(model)], options);
    }
    const pip = [
      "-m",
      "pip",
      "--disable-pip-version-check",
      "install",
      "--progress-bar",
      "off",
      "--index-url",
      "https://pypi.org/simple",
    ];
    if (model === "chatterbox" && !upgradeChatterbox) {
      const torch =
        HostProcess.Platform.defaultValue() === "darwin"
          ? ["torch==2.6.0", "torchaudio==2.6.0"]
          : [
              "--extra-index-url",
              "https://download.pytorch.org/whl/cpu",
              "torch==2.6.0+cpu",
              "torchaudio==2.6.0+cpu",
            ];
      await run(python, [...pip, ...torch], options);
      await run(python, [...pip, ...chatterboxInferencePackages], options);
      await run(python, [...pip, "--no-deps", chatterboxPackage], options);
    } else if (model !== "chatterbox") {
      await run(
        python,
        [...pip, ...(model === "supertonic" ? supertonicPackages : kittenPackages)],
        options,
      );
    }
    if (model === "chatterbox") await run(python, [...pip, "dicta-onnx==1.0.9"], options);
    const runtimeImports = {
      supertonic: "from supertonic import TTS",
      chatterbox:
        "from chatterbox.mtl_tts import ChatterboxMultilingualTTS; from dicta_onnx import Dicta",
      kitten: "from kittentts.onnx_model import KittenTTS_1_Onnx",
    } satisfies Record<DesktopPodcastNarrator, string>;
    await run(python, ["-c", runtimeImports[model]], options);
    await NodeFSP.writeFile(readyFile(model), readyVersion(model));
  } catch (cause) {
    const stderr =
      typeof cause === "object" && cause && "stderr" in cause ? String(cause.stderr) : "";
    const detail = stderr
      .trim()
      .split(/\r?\n/)
      .findLast((line) => /error|failed/iu.test(line));
    throw new Error(
      detail
        ? `Narration runtime setup failed. ${detail.slice(0, 400)}`
        : "Narration runtime setup failed. Check Python and your internet connection.",
      { cause },
    );
  }
}

export function makePodcastPythonSessions(modelPath: (model: DesktopPodcastNarrator) => string) {
  const sessions = new Map<string, ReturnType<typeof open>>();
  const warmWorkers = new Map<DesktopPodcastNarrator, ReturnType<typeof open>>();
  const closeAll = () => {
    for (const worker of [...sessions.values(), ...warmWorkers.values()]) worker.close();
  };

  function open(model: DesktopPodcastNarrator) {
    const processors = NodeOS.availableParallelism();
    // On small Windows hosts, the fourth Chatterbox thread adds CPU use with little speedup.
    const threadLimit = windows && model === "chatterbox" && processors <= 8 ? 3 : 4;
    const child = NodeChildProcess.spawn(
      runtimePython(model),
      [
        "-u",
        "-c",
        podcastPythonNarrationWorker,
        model,
        modelPath(model),
        String(Math.min(threadLimit, processors)),
      ],
      {
        cwd: modelPath(model),
        windowsHide: true,
        env: workerEnvironment(),
      },
    );
    const lines = NodeReadline.createInterface({ input: child.stdout });
    const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
    const replies = lines[Symbol.asyncIterator]();
    let detail = "";
    let busy = false;
    let closed = false;
    let idle: ReturnType<typeof setTimeout>;

    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(idle);
      for (const [id, session] of sessions) {
        if (session === worker) sessions.delete(id);
      }
      if (warmWorkers.get(model) === worker) warmWorkers.delete(model);
      if (!sessions.size && !warmWorkers.size) app.off("before-quit", closeAll);
      lines.close();
      child.stdin.destroy();
      child.kill();
    }
    function resetTimeout(timeoutMs = 10 * 60_000) {
      clearTimeout(idle);
      idle = setTimeout(close, timeoutMs);
      idle.unref();
    }
    child.on("error", (error) => {
      detail = error.message;
      lines.close();
    });
    child.stdin.on("error", (error) => {
      detail = error.message;
      lines.close();
    });
    child.stderr.on("data", (data) => {
      detail = (detail + String(data)).slice(-1500);
    });
    child.once("exit", close);
    resetTimeout();

    async function reply() {
      const next = await replies.next();
      if (next.done) {
        close();
        const error = detail.trim().split(/\r?\n/).at(-1);
        throw new Error(error || "The local narrator stopped.");
      }
      const result: { ready?: boolean; wav?: string; error?: string } = JSON.parse(next.value);
      if (result.error) throw new Error(result.error);
      return result;
    }

    let ready = false;
    async function synthesize(
      passage: { text: string; language: string; voice: string },
      signal: AbortSignal,
    ) {
      if (busy) throw new Error("This narration session is already rendering a passage.");
      busy = true;
      resetTimeout();
      signal.addEventListener("abort", close, { once: true });
      try {
        signal.throwIfAborted();
        if (!ready) ready = Boolean((await reply()).ready);
        if (!ready) throw new Error("The local narrator did not start.");
        child.stdin.write(JSON.stringify(passage) + "\n");
        const response = await reply();
        if (!response.wav) throw new Error("The local narrator returned no audio.");
        return Uint8Array.from(Buffer.from(response.wav, "base64"));
      } finally {
        signal.removeEventListener("abort", close);
        busy = false;
      }
    }

    function keepWarm() {
      if (model !== "chatterbox" || !ready || closed || busy || NodeOS.freemem() < 2 * 1024 ** 3) {
        close();
        return;
      }
      warmWorkers.set(model, worker);
      resetTimeout(30_000);
    }

    const worker = { model, close, exited, resetTimeout, keepWarm, synthesize };
    return worker;
  }

  return {
    active: (model: DesktopPodcastNarrator) =>
      [...sessions.values()].some((session) => session.model === model),
    closeIdle: async (model: DesktopPodcastNarrator) => {
      const worker = warmWorkers.get(model);
      if (worker) {
        worker.close();
        await worker.exited;
      }
    },
    serve: async (
      request: Request,
      model: DesktopPodcastNarrator,
      id: string | undefined,
      ready: () => Promise<boolean>,
    ) => {
      if (request.headers.get("X-Scient-Podcast-Download") !== "1")
        return new Response(null, { status: 403 });
      if (request.method === "POST" && !id) {
        if (!(await ready()))
          return Response.json(
            { error: "Download this narrator in Settings first." },
            { status: 409 },
          );
        if ([...sessions.values()].some((session) => session.model === model))
          return Response.json({ error: "This narrator is already in use." }, { status: 409 });
        const id = NodeCrypto.randomUUID();
        if (!sessions.size && !warmWorkers.size) app.once("before-quit", closeAll);
        const worker = warmWorkers.get(model) ?? open(model);
        warmWorkers.delete(model);
        worker.resetTimeout();
        sessions.set(id, worker);
        return Response.json({ id });
      }
      const session = id ? sessions.get(id) : undefined;
      if (!id || !session || session.model !== model) return new Response(null, { status: 404 });
      if (request.method === "DELETE") {
        sessions.delete(id);
        if (request.headers.get("X-Scient-Podcast-Keep-Warm") === "1") session.keepWarm();
        else session.close();
        return new Response(null, { status: 204 });
      }
      if (request.method !== "POST") return new Response(null, { status: 405 });
      try {
        const { text, language, voice, speaker } = (await request.json()) as Record<
          string,
          unknown
        >;
        if (sessions.get(id) !== session) return new Response(null, { status: 404 });
        const spoken = PODCAST_LANGUAGES.find((code) => code === language);
        const selectedVoice =
          voice ??
          (speaker === "first" || speaker === "second"
            ? DEFAULT_DESKTOP_PODCAST_VOICES[model][speaker === "first" ? 0 : 1]
            : undefined);
        if (
          typeof text !== "string" ||
          !text.trim() ||
          text.length > 4000 ||
          !spoken ||
          typeof selectedVoice !== "string" ||
          !desktopVoiceSupportsLanguage(model, selectedVoice, spoken)
        )
          return Response.json({ error: "Invalid narration passage." }, { status: 400 });
        const audio = await session.synthesize(
          { text, language: spoken.split("-")[0]!, voice: selectedVoice },
          request.signal,
        );
        return new Response(audio, {
          headers: { "content-type": "audio/wav", "cache-control": "no-store" },
        });
      } catch (error) {
        return Response.json(
          { error: error instanceof Error ? error.message : "Narration failed." },
          { status: 500 },
        );
      }
    },
  };
}
