// @effect-diagnostics nodeBuiltinImport:off - Hash large files incrementally and check ctime, which Effect stat omits.
import * as Effect from "effect/Effect";
import type { FileSystem } from "effect/FileSystem";
import type { Path } from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { app, net } from "electron";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import { DEFAULT_PODCAST_VOICES } from "@t3tools/shared/podcastDocument";
import {
  KOKORO_ASSETS,
  KOKORO_ASSET_PREFIX,
  KOKORO_CONFIG,
  KOKORO_RESOLVE_URL,
  KOKORO_REVISION,
  KOKORO_WEIGHTS,
} from "@t3tools/shared/kokoroAssets";

export const podcastAssetPrefix = KOKORO_ASSET_PREFIX;
class PodcastAssetStreamError extends Schema.TaggedError<PodcastAssetStreamError>()(
  "PodcastAssetStreamError",
  { cause: Schema.Defect() },
) {}
const noStore = { "cache-control": "no-store" };

export function makePodcastModelAssetHandler(fileSystem: FileSystem, path: Path) {
  const downloadByAsset = new Map<string, Promise<void>>();
  const installing = new Map<string, Promise<void>>();
  const validations = new Map<string, { stamp: string; valid: Promise<boolean> }>();

  const assetPath = (asset: string) =>
    path.join(app.getPath("userData"), "speech-models", "kokoro", KOKORO_REVISION, asset);

  async function fileStamp(file: string, bytes: number) {
    const info = await NodeFSP.lstat(file, { bigint: true }).catch(() => null);
    return info?.isFile() && info.size === BigInt(bytes)
      ? `${info.dev}:${info.ino}:${info.mtimeNs}:${info.ctimeNs}`
      : null;
  }

  async function isInstalled(asset: string): Promise<boolean> {
    const file = assetPath(asset);
    const expected = KOKORO_ASSETS.get(asset)!;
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

  async function downloadAsset(asset: string) {
    const file = assetPath(asset);
    const temporary = file + "." + NodeCrypto.randomUUID() + ".partial";
    const expected = KOKORO_ASSETS.get(asset)!;
    await Effect.runPromise(fileSystem.makeDirectory(path.dirname(file), { recursive: true }));
    try {
      const response = await net.fetch(KOKORO_RESOLVE_URL + KOKORO_REVISION + "/" + asset, {
        cache: "no-store",
        credentials: "omit",
        signal: AbortSignal.timeout(15 * 60_000),
      });
      if (!response.ok || !response.body)
        throw new Error(`Download failed for ${asset} (HTTP ${response.status}).`);
      const body = response.body;
      const hash = NodeCrypto.createHash("sha256");
      let bytes = 0;
      await Effect.runPromise(
        Stream.fromReadableStream({
          evaluate: () => body,
          onError: (cause) => new PodcastAssetStreamError({ cause }),
        }).pipe(
          Stream.tap((chunk) =>
            Effect.sync(() => {
              bytes += chunk.length;
              if (bytes > expected.bytes)
                throw new Error(`Download size does not match for ${asset}.`);
              hash.update(chunk);
            }),
          ),
          Stream.run(fileSystem.sink(temporary, { flag: "wx" })),
        ),
      );
      if (bytes !== expected.bytes || hash.digest("hex") !== expected.sha256) {
        throw new Error(`Download integrity check failed for ${asset}.`);
      }
      await Effect.runPromise(fileSystem.rename(temporary, file));
      validations.delete(file);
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
    const requested = url.pathname.slice(podcastAssetPrefix.length);
    const asset = requested.startsWith(KOKORO_REVISION + "/")
      ? requested.slice(KOKORO_REVISION.length + 1)
      : requested;
    if (url.search) return new Response(null, { status: 404 });
    const model = asset.startsWith("models/") ? asset.slice("models/".length) : null;
    if (model === "q8" || model === "q4" || model === "fp32") {
      const files = [
        ...KOKORO_CONFIG,
        ...DEFAULT_PODCAST_VOICES.map((voice) => `voices/${voice}.bin`),
        KOKORO_WEIGHTS[model],
      ];
      if (request.method === "GET") {
        const installed = (await Promise.all(files.map(isInstalled))).filter(Boolean).length;
        return Response.json(
          {
            ready: installed === files.length,
            installed,
            total: files.length,
            downloading: installing.has(model),
          },
          { headers: noStore },
        );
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
        return Response.json({ ready: true }, { headers: noStore });
      } catch (cause) {
        const detail =
          cause instanceof Error &&
          /^(?:Download failed|Download size|Download integrity)/u.test(cause.message)
            ? cause.message
            : "Scient could not download or save the speech model.";
        return Response.json({ error: detail }, { status: 502, headers: noStore });
      }
    }
    const expected = KOKORO_ASSETS.get(asset);
    if (!expected) return new Response(null, { status: 404, headers: noStore });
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
