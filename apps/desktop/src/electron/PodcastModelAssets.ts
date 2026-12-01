import * as Effect from "effect/Effect";
import type { FileSystem } from "effect/FileSystem";
import type { Path } from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { app, net } from "electron";

export const podcastAssetPrefix = "/_scient/podcast-assets/";
class PodcastAssetStreamError extends Schema.TaggedError<PodcastAssetStreamError>()(
  "PodcastAssetStreamError",
  { cause: Schema.Defect() },
) {}
const revision = "1939ad2a8e416c0acfeecc08a694d14ef25f2231";
const sharedAssets = {
  "config.json": 44,
  "tokenizer.json": 3497,
  "tokenizer_config.json": 113,
  "voices/af_bella.bin": 522240,
  "voices/af_heart.bin": 522240,
  "voices/am_adam.bin": 522240,
  "voices/am_michael.bin": 522240,
  "voices/bf_emma.bin": 522240,
  "voices/bm_george.bin": 522240,
};
const weights = { q8: "onnx/model_quantized.onnx", fp32: "onnx/model.onnx" } as const;
const sizes: ReadonlyMap<string, number> = new Map(
  Object.entries({
    ...sharedAssets,
    [weights.q8]: 92361116,
    [weights.fp32]: 325532232,
  }),
);
export function makePodcastModelAssetHandler(fileSystem: FileSystem, path: Path) {
  const downloadByAsset = new Map<string, Promise<void>>();
  const installing = new Map<string, Promise<void>>();

  const assetPath = (asset: string) =>
    path.join(app.getPath("userData"), "speech-models", "kokoro", revision, asset);

  async function isInstalled(asset: string) {
    const info = await Effect.runPromise(
      fileSystem.stat(assetPath(asset)).pipe(Effect.orElseSucceed(() => null)),
    );
    return info?.type === "File" && Number(info.size) === sizes.get(asset);
  }

  async function downloadAsset(asset: string) {
    const file = assetPath(asset);
    const temporary = file + ".partial";
    await Effect.runPromise(fileSystem.makeDirectory(path.dirname(file), { recursive: true }));
    try {
      const response = await net.fetch(
        `https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/${revision}/${asset}`,
        { credentials: "omit", signal: AbortSignal.timeout(15 * 60_000) },
      );
      if (!response.ok || !response.body)
        throw new Error(`Download failed for ${asset} (HTTP ${response.status}).`);
      const body = response.body;
      await Effect.runPromise(
        Stream.fromReadableStream({
          evaluate: () => body,
          onError: (cause) => new PodcastAssetStreamError({ cause }),
        }).pipe(Stream.run(fileSystem.sink(temporary))),
      );
      if (Number((await Effect.runPromise(fileSystem.stat(temporary))).size) !== sizes.get(asset)) {
        throw new Error(`Download size does not match for ${asset}.`);
      }
      await Effect.runPromise(fileSystem.rename(temporary, file));
    } finally {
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
    const asset = url.pathname.slice(podcastAssetPrefix.length);
    if (url.search) return new Response(null, { status: 404 });
    if (asset === "models/q8" || asset === "models/fp32") {
      const model = asset === "models/q8" ? "q8" : "fp32";
      const files = [...Object.keys(sharedAssets), weights[model]];
      if (request.method === "GET") {
        const installed = (await Promise.all(files.map(isInstalled))).filter(Boolean).length;
        return Response.json({
          ready: installed === files.length,
          installed,
          total: files.length,
          downloading: installing.has(model),
        });
      }
      if (request.method !== "POST") return new Response(null, { status: 405 });
      if (request.headers.get("X-Scient-Podcast-Download") !== "1") {
        return new Response(null, { status: 403 });
      }
      let download = installing.get(model);
      if (!download) {
        download = (async () => {
          for (const file of files) await installAsset(file);
        })().finally(() => installing.delete(model));
        installing.set(model, download);
      }
      try {
        await download;
        return Response.json({ ready: true });
      } catch (cause) {
        const detail =
          cause instanceof Error && /^(?:Download failed|Download size)/u.test(cause.message)
            ? cause.message
            : "Scient could not download or save the speech model.";
        return Response.json({ error: detail }, { status: 502 });
      }
    }
    if (!sizes.has(asset)) return new Response(null, { status: 404 });
    if (request.method !== "GET" && request.method !== "HEAD")
      return new Response(null, { status: 405 });
    if (!(await isInstalled(asset))) return new Response(null, { status: 404 });
    const body =
      request.method === "HEAD"
        ? null
        : Stream.toReadableStream(
            fileSystem.stream(assetPath(asset)).pipe(Stream.map((chunk) => new Uint8Array(chunk))),
          );
    return new Response(body, {
      headers: {
        "content-type": asset.endsWith(".json") ? "application/json" : "application/octet-stream",
        "content-length": String(sizes.get(asset)),
      },
    });
  };
}
