import { describe, expect, it } from "vite-plus/test";
import { compileScientTeX, projectLatexVisualDocument } from "./latexVisualDocument";
import { createVisualProjectionCache } from "./visualProjectionCache";

describe("projection reuse", () => {
  it("charges the transferred package grammar to the cache budget", () => {
    const source = String.raw`\usepackage{physics}\begin{document}$\dv{x}{t}$\end{document}`;
    const projection = compileScientTeX(source);
    const withoutCollections = 4 * source.length + 2 * JSON.stringify(projection).length;
    const cache = createVisualProjectionCache(1, withoutCollections + 100);
    cache.put(source, source, projection);
    expect(cache.get(source, source)).toBeNull();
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
