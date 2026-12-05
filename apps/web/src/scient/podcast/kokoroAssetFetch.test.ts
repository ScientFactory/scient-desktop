import { KOKORO_RESOLVE_URL, KOKORO_REVISION } from "@t3tools/shared/kokoroAssets";
import { expect, it, vi } from "vitest";
import { fetchKokoroAsset, kokoroAssetName, openKokoroAssetCache } from "./kokoroAssetFetch";

const config = '{\n  "model_type": "style_text_to_speech_2"\n}';
const corrupt = config.replace("style", "other");

it("re-fetches a corrupt cached Kokoro asset at the pinned revision", async () => {
  const cache = {
    match: vi.fn(async () => new Response(corrupt)),
    delete: vi.fn(async () => true),
    put: vi.fn(async () => {}),
  };
  const fetchAsset = vi.fn(async (_request: Request) => new Response(config));
  const response = await fetchKokoroAsset(
    "config.json",
    fetchAsset,
    cache,
    new AbortController().signal,
  );
  const [request] = fetchAsset.mock.calls[0]!;
  expect(request.url).toBe(KOKORO_RESOLVE_URL + KOKORO_REVISION + "/config.json");
  expect(request.cache).toBe("no-store");
  expect(cache.delete).toHaveBeenCalledWith(request);
  expect(cache.put).toHaveBeenCalledOnce();
  expect(await response.text()).toBe(config);
});

it("rejects a same-size corrupt network response before caching or returning it", async () => {
  const cache = { match: vi.fn(async () => undefined), delete: vi.fn(), put: vi.fn() };
  await expect(
    fetchKokoroAsset(
      "config.json",
      async () => new Response(corrupt),
      cache,
      new AbortController().signal,
    ),
  ).rejects.toThrow("integrity check failed");
  expect(cache.put).not.toHaveBeenCalled();
});

it("routes the library's voice alias to pinned assets without reading its legacy voice cache", async () => {
  const storage = { open: vi.fn<CacheStorage["open"]>() };
  const open = storage.open;
  expect(openKokoroAssetCache(storage, true)).toBeUndefined();
  const legacy = new URL(KOKORO_RESOLVE_URL + "main/voices/af_heart.bin");
  expect(await (await storage.open("kokoro-voices")).match(legacy.href)).toBeUndefined();
  expect(open).not.toHaveBeenCalled();
  expect(kokoroAssetName(legacy)).toBe("voices/af_heart.bin");
  expect(() => kokoroAssetName(new URL(KOKORO_RESOLVE_URL + "main/config.json"))).toThrow(
    "unpinned",
  );
});
