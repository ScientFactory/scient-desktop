import { KOKORO_ASSETS, KOKORO_RESOLVE_URL, KOKORO_REVISION } from "@t3tools/shared/kokoroAssets";

const pinnedRoot = KOKORO_RESOLVE_URL + KOKORO_REVISION + "/";
const legacyVoiceRoot = KOKORO_RESOLVE_URL + "main/voices/";

export function openKokoroAssetCache(storage: Pick<CacheStorage, "open">, desktop: boolean) {
  // Kokoro 1.2.1 checks this unversioned voice cache before calling fetch.
  const open = storage.open.bind(storage);
  Object.defineProperty(storage, "open", {
    value: (name: string) =>
      name === "kokoro-voices"
        ? Promise.resolve({ match: async () => undefined, put: async () => {} })
        : open(name),
  });
  return desktop
    ? undefined
    : open("scient-kokoro-verified-" + KOKORO_REVISION).catch(() => undefined);
}

export function kokoroAssetName(url: URL): string | undefined {
  if (!url.href.startsWith(KOKORO_RESOLVE_URL)) return;
  const asset = url.href.startsWith(pinnedRoot)
    ? url.href.slice(pinnedRoot.length)
    : url.href.startsWith(legacyVoiceRoot)
      ? "voices/" + url.href.slice(legacyVoiceRoot.length)
      : "";
  if (!KOKORO_ASSETS.has(asset)) throw new Error("Unknown or unpinned Kokoro asset.");
  return asset;
}

async function verifiedBytes(response: Response, asset: string): Promise<ArrayBuffer> {
  if (!response.ok || !response.body)
    throw new Error(`Could not download Kokoro asset ${asset} (HTTP ${response.status}).`);
  const expected = KOKORO_ASSETS.get(asset)!;
  const bytes = new Uint8Array(expected.bytes);
  let offset = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (offset + chunk.value.length > bytes.length) {
        await reader.cancel();
        throw new Error(`Kokoro asset size does not match for ${asset}.`);
      }
      bytes.set(chunk.value, offset);
      offset += chunk.value.length;
    }
  } finally {
    reader.releaseLock();
  }
  if (offset !== bytes.length) throw new Error(`Kokoro asset size does not match for ${asset}.`);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
  if (hex !== expected.sha256) throw new Error(`Kokoro asset integrity check failed for ${asset}.`);
  return bytes.buffer;
}

export async function fetchKokoroAsset(
  asset: string,
  fetchAsset: (request: Request) => Promise<Response>,
  cache: Pick<Cache, "match" | "delete" | "put"> | undefined,
  signal: AbortSignal,
): Promise<Response> {
  const request = new Request(pinnedRoot + asset, {
    cache: "no-store",
    credentials: "omit",
    signal,
  });
  const responseFor = (bytes: ArrayBuffer) =>
    new Response(bytes, {
      headers: {
        "content-type": asset.endsWith(".json") ? "application/json" : "application/octet-stream",
        "content-length": String(bytes.byteLength),
      },
    });
  const cached = await cache?.match(request).catch(() => undefined);
  if (cached) {
    const bytes = await verifiedBytes(cached, asset).catch(() => undefined);
    signal.throwIfAborted();
    if (bytes) return responseFor(bytes);
    await cache?.delete(request).catch(() => undefined);
  }
  signal.throwIfAborted();
  const verified = responseFor(await verifiedBytes(await fetchAsset(request), asset));
  signal.throwIfAborted();
  await cache?.put(request, verified.clone()).catch(() => undefined);
  return verified;
}
