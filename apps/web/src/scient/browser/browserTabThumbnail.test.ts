import { describe, expect, it, vi } from "vite-plus/test";
import { createTabThumbnailCache } from "./browserTabThumbnail";

const PICTURE = "data:image/jpeg;base64,QUJD";

describe("tab thumbnail cache", () => {
  it("does not cache failures, so a later hover retries", async () => {
    const cache = createTabThumbnailCache();
    const capture = vi
      .fn<() => Promise<string | null>>()
      .mockRejectedValueOnce(new Error("guest gone"))
      .mockResolvedValue(PICTURE);
    await expect(cache.request("tab_1", "https://example.com/", capture)).resolves.toBeNull();
    await expect(cache.request("tab_1", "https://example.com/", capture)).resolves.toBe(PICTURE);
    expect(capture).toHaveBeenCalledTimes(2);
  });

  it("does not cache a late completion for a page the tab has left", async () => {
    const cache = createTabThumbnailCache();
    const gate = Promise.withResolvers<string>();
    const slowCapture = vi.fn(() => gate.promise);
    const fastCapture = vi.fn(async () => "data:image/jpeg;base64,REVG");
    const stale = cache.request("tab_1", "page-a", slowCapture);
    await cache.request("tab_1", "page-b", fastCapture);
    gate.resolve(PICTURE);
    await expect(stale).resolves.toBe(PICTURE);
    expect(cache.get("tab_1", "page-b")).toBe("data:image/jpeg;base64,REVG");
    expect(cache.get("tab_1", "page-a")).toBeNull();
  });

  it("a request after invalidation does not join the retired capture", async () => {
    const cache = createTabThumbnailCache();
    const gate = Promise.withResolvers<string>();
    const first = vi.fn(() => gate.promise);
    const stale = cache.request("tab_1", "page-a", first);
    cache.invalidate("tab_1");
    const second = vi.fn(async () => "data:image/jpeg;base64,REVG");
    await expect(cache.request("tab_1", "page-a", second)).resolves.toBe(
      "data:image/jpeg;base64,REVG",
    );
    expect(second).toHaveBeenCalledTimes(1);
    gate.resolve(PICTURE);
    await expect(stale).resolves.toBe(PICTURE);
    expect(cache.get("tab_1", "page-a")).toBe("data:image/jpeg;base64,REVG");
  });
});
