import type * as Path from "effect/Path";
import type * as FileSystem from "effect/FileSystem";
// oxlint-disable effecttsgo/node-builtin-import -- Hash large files incrementally and check ctime, which Effect stat omits.
import * as Effect from "effect/Effect";

import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { app, net } from "electron";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import {
  DEFAULT_PHONON_PODCAST_VOICES,
  DesktopPodcastNarrator,
} from "@t3tools/contracts/scient/chatGptDictation";
import { PHONON_VOICE_CATALOGUE } from "@t3tools/contracts/scient/phononVoiceCatalogue";
import {
  podcastPythonAssets,
  podcastPythonModelFiles,
  type PythonPodcastNarrator,
} from "./PodcastPythonModelAssets.ts";
import {
  supportsPodcastPythonRuntime,
  hasPodcastPythonNarrator,
  installPodcastPythonNarrator,
  makePodcastPythonSessions,
  removePodcastPythonNarrator,
} from "./PodcastPythonNarration.ts";
import {
  PHONON_ASSETS,
  PHONON_CHECKPOINT_REVISION,
  PHONON_MODEL_FILES,
} from "./PhononAssetManifest.ts";
import { DEFAULT_PODCAST_VOICES } from "@t3tools/shared/podcastDocument";
import {
  KOKORO_ASSETS,
  KOKORO_ASSET_PREFIX,
  KOKORO_CONFIG,
  KOKORO_RESOLVE_URL,
  KOKORO_REVISION,
  KOKORO_WEIGHTS,
} from "@t3tools/shared/kokoroAssets";

class PodcastAssetStreamError extends Schema.TaggedError<PodcastAssetStreamError>()(
  "PodcastAssetStreamError",
  { cause: Schema.Defect() },
) {}
const noStore = { "cache-control": "no-store" };
const phononVoiceAssets = new Map<string, string>(
  PHONON_VOICE_CATALOGUE.map(([id, , file]) => [id, `phonon/voices/${file}.safetensors`]),
);
const phononFiles = [
  ...PHONON_MODEL_FILES,
  ...DEFAULT_PHONON_PODCAST_VOICES.map((voice) => phononVoiceAssets.get(voice)!),
];
const pocketUrl =
  "https://huggingface.co/thewh1teagle/pocket-tts-onnx/resolve/110f5251188e9407b4f724acdd8b0dfd0b20692a/he/";
// Kyutai Pocket TTS and the Hebrew ONNX adapter by thewh1teagle, CC BY 4.0.
const pocketAssets = new Map(
  (
    [
      ["manifest.json", 584, "c274819e9bd562d5669d23828635f5573ceb3191c7e6f8d98f40af3a909b2931"],
      ["assets.json", 1654421, "82db670c52c35d0dd9440339af0a02269b8e19f9531c97673b0f2244d37a9b23"],
      ["model.onnx", 176992315, "010c6701d007277e6b37440b909de098200802fddbe70f74e890763b5dd43745"],
      [
        "renikud.onnx",
        20620594,
        "8b881a3a8f00283d86c6d1feea44d37e09c1ea6609a4de7d820d937e7f3dbbca",
      ],
    ] as const
  ).map(
    ([file, bytes, sha256]) =>
      ["pocket/" + file, { bytes, sha256, url: pocketUrl + file }] as const,
  ),
);
const getAsset = (asset: string) =>
  PHONON_ASSETS.get(asset) ??
  podcastPythonAssets.get(asset) ??
  pocketAssets.get(asset) ??
  KOKORO_ASSETS.get(asset);

async function* downloadModelChunks(source: string, asset: string, bytes: number) {
  const blockSize = 32 * 1024 * 1024;
  for (let start = 0; start < bytes; start += blockSize) {
    const end = Math.min(bytes, start + blockSize) - 1;
    const url = new URL(source);
    url.searchParams.set("scient_range", String(start));
    const response = await net.fetch(url.toString(), {
      cache: "no-store",
      credentials: "omit",
      headers: { Range: `bytes=${start}-${end}` },
      signal: AbortSignal.timeout(120_000),
    });
    const range = response.headers.get("content-range");
    if (response.status !== 206 || range !== `bytes ${start}-${end}/${bytes}` || !response.body) {
      await response.body?.cancel();
      throw new Error(`Download failed for ${asset} (HTTP ${response.status}).`);
    }
    const reader = response.body.getReader();
    let loaded = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        loaded += value.length;
        if (loaded > end - start + 1) throw new Error(`Download size does not match for ${asset}.`);
        yield value;
      }
      if (loaded !== end - start + 1) throw new Error(`Download size does not match for ${asset}.`);
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }
}

export function makePodcastModelAssetHandler(fileSystem: FileSystem.FileSystem, path: Path.Path) {
  const downloadByAsset = new Map<string, Promise<void>>();
  const bytesByAsset = new Map<string, number>();
  const installing = new Map<string, Promise<void>>();
  const removing = new Set<string>();
  const validations = new Map<string, { stamp: string; valid: Promise<boolean> }>();

  const desktopModelPath = (model: DesktopPodcastNarrator) =>
    path.join(app.getPath("userData"), "speech-models", model, "models-v1");
  const pythonSessions = makePodcastPythonSessions(desktopModelPath);
  const pythonReady = async (model: PythonPodcastNarrator) =>
    (await hasPodcastPythonNarrator(model)) &&
    (await Promise.all(podcastPythonModelFiles[model].map(isInstalled))).every(Boolean);

  const assetPath = (asset: string) => {
    if (asset.startsWith("phonon/"))
      return path.join(
        app.getPath("userData"),
        "speech-models",
        "phonon",
        PHONON_CHECKPOINT_REVISION,
        asset.slice("phonon/".length),
      );
    const narrator = DesktopPodcastNarrator.literals.find((model) => asset.startsWith(model + "/"));
    return narrator
      ? path.join(desktopModelPath(narrator), asset.slice(narrator.length + 1))
      : path.join(app.getPath("userData"), "speech-models", "kokoro", KOKORO_REVISION, asset);
  };

  async function fileStamp(file: string, bytes: number) {
    const info = await NodeFSP.lstat(file, { bigint: true }).catch(() => null);
    return info?.isFile() && info.size === BigInt(bytes)
      ? `${info.dev}:${info.ino}:${info.mtimeNs}:${info.ctimeNs}`
      : null;
  }

  async function isInstalled(asset: string): Promise<boolean> {
    const file = assetPath(asset);
    const expected = getAsset(asset)!;
    const stamp = await fileStamp(file, expected.bytes);
    if (!stamp) {
      validations.delete(file);
      return false;
    }
    const existing = validations.get(file);
    if (existing?.stamp === stamp) return existing.valid;

    const valid = (async () => {
      const hash = NodeCrypto.createHash("sha256");
      const result = await Effect.runPromise(
        fileSystem
          .stream(file, { bytesToRead: expected.bytes })
          .pipe(Stream.runForEach((chunk) => Effect.sync(() => void hash.update(chunk)))),
      ).then(
        () => hash.digest("hex"),
        () => undefined,
      );
      if (result === undefined && validations.get(file)?.stamp === stamp) validations.delete(file);
      return result === expected.sha256 && stamp === (await fileStamp(file, expected.bytes));
    })();
    validations.set(file, { stamp, valid });
    return valid;
  }

  // Only the owning asset's download or removal can reach this point. A
  // crash bypasses the download's finally block and can leave gigabytes behind.
  async function clearPartials(file: string) {
    const directory = path.dirname(file);
    const prefix = path.basename(file) + ".";
    const names = await NodeFSP.readdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const name of names) {
      if (
        name.startsWith(prefix) &&
        /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.partial$/iu.test(name.slice(prefix.length))
      )
        await NodeFSP.rm(path.join(directory, name), { force: true });
    }
  }

  async function downloadAsset(asset: string) {
    const file = assetPath(asset);
    await clearPartials(file);
    const temporary = file + "." + NodeCrypto.randomUUID() + ".partial";
    const expected = getAsset(asset)!;
    await Effect.runPromise(fileSystem.makeDirectory(path.dirname(file), { recursive: true }));
    try {
      const source =
        PHONON_ASSETS.get(asset)?.url ??
        podcastPythonAssets.get(asset)?.url ??
        pocketAssets.get(asset)?.url ??
        KOKORO_RESOLVE_URL + KOKORO_REVISION + "/" + asset;
      const fromResponse = async () => {
        const response = await net.fetch(source, {
          cache: "no-store",
          credentials: "omit",
          signal: AbortSignal.timeout(15 * 60_000),
        });
        if (!response.ok || !response.body)
          throw new Error(`Download failed for ${asset} (HTTP ${response.status}).`);
        const body = response.body;
        return Stream.fromReadableStream({
          evaluate: () => body,
          onError: (cause) => new PodcastAssetStreamError({ cause }),
        });
      };
      const stream =
        (podcastPythonAssets.has(asset) || pocketAssets.has(asset)) &&
        new URL(source).hostname === "huggingface.co" &&
        expected.bytes >= 128 * 1024 * 1024
          ? Stream.fromAsyncIterable(downloadModelChunks(source, asset, expected.bytes), (cause) =>
              cause instanceof Error ? cause : new PodcastAssetStreamError({ cause }),
            )
          : await fromResponse();
      const hash = NodeCrypto.createHash("sha256");
      let bytes = 0;
      await Effect.runPromise(
        stream.pipe(
          Stream.tap((chunk) =>
            Effect.sync(() => {
              bytes += chunk.length;
              if (bytes > expected.bytes)
                throw new Error(`Download size does not match for ${asset}.`);
              hash.update(chunk);
              bytesByAsset.set(asset, bytes);
            }),
          ),
          Stream.run(fileSystem.sink(temporary, { flag: "wx" })),
        ),
      );
      if (bytes !== expected.bytes || hash.digest("hex") !== expected.sha256) {
        throw new Error(`Download integrity check failed for ${asset}.`);
      }
      await Effect.runPromise(fileSystem.rename(temporary, file));
      const stamp = await fileStamp(file, expected.bytes);
      if (stamp) validations.set(file, { stamp, valid: Promise.resolve(true) });
    } finally {
      bytesByAsset.delete(asset);
      await Effect.runPromise(fileSystem.remove(temporary, { force: true }));
    }
  }

  async function installAsset(asset: string) {
    if (await isInstalled(asset)) return;
    let download = downloadByAsset.get(asset);
    if (!download) {
      download = downloadAsset(asset).finally(() => downloadByAsset.delete(asset));
      downloadByAsset.set(asset, download);
    }
    await download;
  }

  return async function servePodcastModelRequest(request: Request, url: URL) {
    const requested = url.pathname.slice(KOKORO_ASSET_PREFIX.length);
    const asset = requested.startsWith(KOKORO_REVISION + "/")
      ? requested.slice(KOKORO_REVISION.length + 1)
      : requested;
    if (url.search) return new Response(null, { status: 404 });
    if (asset.startsWith("narrate/")) {
      const [, requestedModel, id, extra] = asset.split("/");
      const model = DesktopPodcastNarrator.literals.find((value) => value === requestedModel);
      if (!model || model === "pocket" || extra !== undefined)
        return new Response(null, { status: 404 });
      const idle = () => !installing.has(model) && !removing.has(model);
      return pythonSessions.serve(
        request,
        model,
        id,
        async () => idle() && (await pythonReady(model)) && idle(),
      );
    }
    const model = asset.startsWith("models/") ? asset.slice("models/".length) : null;
    const desktop = DesktopPodcastNarrator.literals.find((value) => value === model);
    const python = desktop === "pocket" ? undefined : desktop;
    const pocket = model === "pocket";
    const kokoro = model === "q8" || model === "q4" || model === "fp32" ? model : undefined;
    const phononVoice = model?.startsWith("phonon/")
      ? phononVoiceAssets.get(model.slice("phonon/".length))
      : undefined;
    const phonon = model === "phonon" || Boolean(phononVoice);
    if (model && (kokoro || phonon || python || pocket)) {
      const unsupported = python && !supportsPodcastPythonRuntime(python);
      const files = python
        ? podcastPythonModelFiles[python]
        : pocket
          ? [...pocketAssets.keys()]
          : kokoro
            ? [
                ...KOKORO_CONFIG,
                ...DEFAULT_PODCAST_VOICES.map((voice) => `voices/${voice}.bin`),
                KOKORO_WEIGHTS[kokoro],
              ]
            : phononVoice
              ? [...new Set([...phononFiles, phononVoice])]
              : phononFiles;
      const group = phonon ? "phonon" : model;
      const downloading = phonon
        ? [...installing.keys()].some((key) => key === "phonon" || key.startsWith("phonon/"))
        : installing.has(model);
      if (request.method === "GET") {
        const runtimeReady = python ? await hasPodcastPythonNarrator(python) : false;
        const checked = await Promise.all(files.map(isInstalled));
        const installed = checked.filter(Boolean).length + Number(runtimeReady);
        const totalBytes = files.reduce((sum, file) => sum + getAsset(file)!.bytes, 0);
        const downloadedBytes = files.reduce(
          (sum, file, index) =>
            sum + (checked[index] ? getAsset(file)!.bytes : (bytesByAsset.get(file) ?? 0)),
          0,
        );
        const total = files.length + Number(Boolean(python));
        const ready = installed === total;
        const voices =
          model === "phonon" && ready
            ? (
                await Promise.all(
                  [...phononVoiceAssets].map(async ([id, asset]) =>
                    (await isInstalled(asset)) ? id : null,
                  ),
                )
              ).filter((id) => id !== null)
            : undefined;
        return Response.json(
          {
            ready,
            installed,
            total,
            downloading,
            ...(python ? { runtimeReady, unsupported } : {}),
            ...(python || pocket ? { downloadedBytes, totalBytes } : {}),
            ...(voices ? { voices } : {}),
          },
          { headers: noStore },
        );
      }
      if (request.method !== "POST" && request.method !== "DELETE")
        return new Response(null, { status: 405 });
      if (request.headers.get("X-Scient-Podcast-Download") !== "1")
        return new Response(null, { status: 403 });
      if (request.method === "DELETE" && phononVoice) return new Response(null, { status: 405 });
      if (
        removing.has(group) ||
        (request.method === "DELETE" && (downloading || (python && pythonSessions.active(python))))
      ) {
        return Response.json(
          { error: "The speech model is busy." },
          { status: 409, headers: noStore },
        );
      }
      if (request.method === "DELETE") {
        const assets =
          python || pocket ? files : kokoro ? [KOKORO_WEIGHTS[kokoro]] : [...PHONON_ASSETS.keys()];
        removing.add(group);
        try {
          if (python) await pythonSessions.closeIdle(python);
          for (const asset of assets) {
            const file = assetPath(asset);
            await Effect.runPromise(fileSystem.remove(file, { force: true }));
            await clearPartials(file);
            validations.delete(file);
          }
          if (python) await removePodcastPythonNarrator(python);
          return new Response(null, { status: 204, headers: noStore });
        } catch {
          return Response.json(
            { error: "Scient could not remove the speech model." },
            { status: 500, headers: noStore },
          );
        } finally {
          removing.delete(group);
        }
      }
      if (unsupported)
        return Response.json(
          { error: "This narrator is unavailable on this computer." },
          { status: 409, headers: noStore },
        );
      let download = installing.get(model);
      if (!download) {
        download = (async () => {
          if (python) await installPodcastPythonNarrator(python);
          for (const file of files) await installAsset(file);
        })().finally(() => installing.delete(model));
        installing.set(model, download);
      }
      try {
        await download;
        return Response.json({ ready: true }, { headers: noStore });
      } catch (cause) {
        const detail =
          cause instanceof Error &&
          /^(?:Download failed|Download size|Download integrity|Install Python|Narration runtime)/u.test(
            cause.message,
          )
            ? cause.message
            : "Scient could not download or save the speech model.";
        return Response.json({ error: detail }, { status: 502, headers: noStore });
      }
    }
    const expected = getAsset(asset);
    if (!expected || podcastPythonAssets.has(asset))
      return new Response(null, { status: 404, headers: noStore });
    if (request.method !== "GET" && request.method !== "HEAD")
      return new Response(null, { status: 405 });
    if (
      request.method === "GET" &&
      asset.startsWith("voices/") &&
      request.headers.get("X-Scient-Podcast-Download") === "1"
    ) {
      try {
        await installAsset(asset);
      } catch {
        return new Response("The voice download failed.", { status: 502, headers: noStore });
      }
    }
    if (!(await isInstalled(asset))) return new Response(null, { status: 404, headers: noStore });
    const body =
      request.method === "HEAD"
        ? null
        : Stream.toReadableStream(
            fileSystem.stream(assetPath(asset)).pipe(Stream.map((chunk) => new Uint8Array(chunk))),
          );
    return new Response(body, {
      headers: {
        "content-type": asset.endsWith(".json") ? "application/json" : "application/octet-stream",
        "content-length": String(expected.bytes),
        ...noStore,
      },
    });
  };
}
