import { describe, expect, it } from "vite-plus/test";

import { latexBoundaryCaretTop, latexDocumentBoundaryKey } from "./latexDocumentBoundary";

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

describe("latexBoundaryCaretTop", () => {
  const area = { top: 36, bottom: 762 };
  const line = (top: number) => ({ top, bottom: top + 18.7 });

  it("leaves a line the reading area shows whole where it is, even at an edge", () => {
    expect(latexBoundaryCaretTop(line(503), area)).toBe(503);
    expect(latexBoundaryCaretTop(line(36), area)).toBe(36);
    expect(latexBoundaryCaretTop(line(743.3), area)).toBe(743.3);
  });

  it("holds a line a short scroll range left cut off where it shows whole", () => {
    // CI: the end key during opening left the line 3.3 px outside the reading area.
    expect(latexBoundaryCaretTop(line(746.6), area)).toBeCloseTo(738.3);
    expect(latexBoundaryCaretTop(line(900), area)).toBeCloseTo(738.3);
    expect(latexBoundaryCaretTop(line(20), area)).toBe(41);
  });

  it("narrows the margin so a line that barely fits still shows whole", () => {
    const small = { top: 0, bottom: 100 };
    expect(latexBoundaryCaretTop({ top: 1, bottom: 99 }, small)).toBe(1);
    expect(latexBoundaryCaretTop({ top: 4, bottom: 102 }, small)).toBe(1);
    expect(latexBoundaryCaretTop({ top: -3, bottom: 95 }, small)).toBe(1);
  });

  it("shows the top of a line taller than the reading area", () => {
    expect(latexBoundaryCaretTop({ top: 600, bottom: 1600 }, area)).toBe(36);
  });
});
