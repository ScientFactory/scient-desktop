import { describe, expect, it, vi } from "vite-plus/test";
import { projectLatexVisualDocument } from "./latexVisualDocument";
import { createVisualProjectionCache } from "./visualProjectionCache";
import { createVisualProcessingState } from "./visualProcessingState";

describe("projection reuse", () => {
  it("keeps the last usable entry if a new projection cannot be measured", () => {
    const source = "Original";
    const original = projectLatexVisualDocument(source);
    const cache = createVisualProjectionCache();
    cache.put(source, source, original);
    const next = { ...original, metadata: 1n };
    const worker = createVisualProcessingState();
    const bytes = worker.sizeOf(next);
    expect(worker.retain(1, next, bytes)).toBe(false);
    cache.put(source, source, next, bytes);
    cache.put(source, source, next);
    expect(cache.get(source, source)).toBe(original);
  });

  it("uses the worker measurement even if only the renderer can retain the projection", () => {
    const source = "Text $x$.";
    const projection = projectLatexVisualDocument(source);
    const worker = createVisualProcessingState(1, 1);
    const size = worker.sizeOf(projection);
    expect(worker.retain(1, projection, size)).toBe(false);
    const bytes = JSON.stringify(projection).length * 2;
    expect(size).toBe(bytes);
    const total = bytes + 4 * source.length;
    const cache = createVisualProjectionCache(1, total);
    const small = createVisualProjectionCache(1, total - 1);
    const serialize = vi.spyOn(JSON, "stringify");
    try {
      cache.put(source, source, projection, size);
      small.put(source, source, projection, size);
      expect(serialize).not.toHaveBeenCalled();
    } finally {
      serialize.mockRestore();
    }
    expect(cache.get(source, source)).toBe(projection);
    expect(small.get(source, source)).toBeNull();
  });

  it("requires both exact source and exact document setup", () => {
    const cache = createVisualProjectionCache(),
      source = "Text $x$.";
    const projection = projectLatexVisualDocument(source);
    cache.put(source, "first setup", projection);
    expect(cache.get(source, "first setup")).toBe(projection);
    expect(cache.get("Outside edit", "first setup")).toBeNull();
    expect(cache.get(source, "changed macros")).toBeNull();
    cache.put("Outside edit", "first setup", projection);
    expect(cache.get("Outside edit", "first setup")).toBeNull();
  });
});
