import { describe, expect, it } from "vite-plus/test";
import { projectLatexVisualDocument } from "./latexVisualDocument";
import { createVisualProjectionCache } from "./visualProjectionCache";

describe("projection reuse", () => {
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
