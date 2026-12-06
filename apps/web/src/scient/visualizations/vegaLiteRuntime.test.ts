import { describe, expect, it, vi } from "vite-plus/test";

import {
  createVegaResourceLoader,
  fetchVegaRemoteResource,
  MAX_VEGA_REMOTE_RESOURCE_BYTES,
  restoreVegaLiteViewState,
  validateVegaResourceUri,
} from "./vegaLiteRuntime";

describe("Vega-Lite runtime policy", () => {
  it("allows portable and remote resources but rejects ambiguous or local resources", () => {
    expect(validateVegaResourceUri("data:text/csv,a%2Cb")).toBe("data");
    expect(validateVegaResourceUri("https://example.test/data.csv")).toBe("remote");
    expect(validateVegaResourceUri("http://127.0.0.1:8000/data.json")).toBe("remote");
    expect(() => validateVegaResourceUri("data/results.csv")).toThrow("no stable base in chat");
    expect(() => validateVegaResourceUri("file:///tmp/results.csv")).toThrow("not supported");
  });

  it("loads bounded remote text without credentials and reports HTTP failures", async () => {
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("a,b\n1,2", { status: 200 }))
      .mockResolvedValueOnce(new Response("missing", { status: 404, statusText: "Not Found" }));

    await expect(
      fetchVegaRemoteResource("https://example.test/data.csv", {}, fetchImplementation),
    ).resolves.toBe("a,b\n1,2");
    expect(fetchImplementation.mock.calls[0]?.[1]).toMatchObject({ credentials: "omit" });
    await expect(
      fetchVegaRemoteResource("https://example.test/missing.csv", {}, fetchImplementation),
    ).rejects.toThrow("404 Not Found");
  });

  it("rejects resources whose declared size exceeds the runtime bound", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("tiny", {
        headers: { "content-length": String(MAX_VEGA_REMOTE_RESOURCE_BYTES + 1) },
      }),
    );
    await expect(
      fetchVegaRemoteResource("https://example.test/large.csv", {}, fetchImplementation),
    ).rejects.toThrow("too large");
  });

  it("finishes restoring transferred interaction state before exposing the view", async () => {
    const calls: string[] = [];
    const view = {
      setState: vi.fn(() => {
        calls.push("setState");
        return view;
      }),
      runAsync: vi.fn(async () => {
        calls.push("runAsync");
        await Promise.resolve();
        calls.push("settled");
        return view;
      }),
    };

    await restoreVegaLiteViewState(view as never, { signals: { focus: "A" } } as never);

    expect(calls).toEqual(["setState", "runAsync", "settled"]);
  });

  it("retains loader failures that Vega may otherwise downgrade to warnings", async () => {
    const defaultLoader = {
      file: vi.fn(),
      http: vi.fn(),
      load: vi.fn().mockResolvedValue("portable"),
      sanitize: vi.fn().mockResolvedValue({ href: "data:text/plain,portable" }),
    };
    const runtime = createVegaResourceLoader({
      loader: vi.fn(() => defaultLoader),
    } as unknown as typeof import("vega"));

    await expect(runtime.loader.load("./missing.csv")).rejects.toThrow("no stable base in chat");
    expect(runtime.failures).toHaveLength(1);
    expect(runtime.failures[0]?.message).toContain("no stable base in chat");
    await expect(runtime.loader.load("data:text/plain,portable")).resolves.toBe("portable");
  });

  it("loads each resource once when a chart is drawn again", async () => {
    const defaultLoader = {
      file: vi.fn(),
      http: vi.fn(),
      load: vi.fn().mockResolvedValue("portable"),
      sanitize: vi.fn(),
    };
    const runtime = createVegaResourceLoader({
      loader: vi.fn(() => defaultLoader),
    } as unknown as typeof import("vega"));

    await runtime.loader.load("data:text/plain,portable");
    await runtime.loader.load("data:text/plain,portable");
    await runtime.loader.load("data:text/plain,other");
    expect(defaultLoader.load).toHaveBeenCalledTimes(2);
  });
});
