import { describe, expect, it } from "vite-plus/test";

import { latexDocumentBoundaryKey } from "./latexDocumentBoundary";

const key = (
  key: string,
  mods: Partial<Record<"altKey" | "ctrlKey" | "metaKey", boolean>> = {},
) => ({
  key,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  ...mods,
});

describe("latexDocumentBoundaryKey", () => {
  it("reads Control+Home/End off a Mac and leaves other chords native", () => {
    expect(latexDocumentBoundaryKey(key("Home", { ctrlKey: true }), "Win32")).toBe("start");
    expect(latexDocumentBoundaryKey(key("End", { ctrlKey: true }), "Linux x86_64")).toBe("end");
    expect(latexDocumentBoundaryKey(key("Home"), "Win32")).toBeNull();
    expect(latexDocumentBoundaryKey(key("ArrowUp", { ctrlKey: true }), "Win32")).toBeNull();
    expect(
      latexDocumentBoundaryKey(key("End", { ctrlKey: true, altKey: true }), "Win32"),
    ).toBeNull();
  });

  it("reads Command+Up/Down on a Mac and leaves Home/End to scroll", () => {
    expect(latexDocumentBoundaryKey(key("ArrowUp", { metaKey: true }), "MacIntel")).toBe("start");
    expect(latexDocumentBoundaryKey(key("ArrowDown", { metaKey: true }), "MacIntel")).toBe("end");
    expect(latexDocumentBoundaryKey(key("Home", { ctrlKey: true }), "MacIntel")).toBeNull();
    expect(latexDocumentBoundaryKey(key("End"), "MacIntel")).toBeNull();
  });
});
