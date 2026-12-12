import { describe, expect, it } from "vite-plus/test";
import { resolvePathLinkTarget } from "./fileLinks.ts";

describe("resolvePathLinkTarget", () => {
  it.each([
    ["/tmp/project\\", "/tmp/project\\/notes.txt:12:3"],
    ["C:/repo/", "C:/repo\\notes.txt:12:3"],
    ["\\\\server\\share\\", "\\\\server\\share\\notes.txt:12:3"],
  ])("preserves filesystem separator semantics when joining %s", (cwd, expected) => {
    expect(resolvePathLinkTarget("notes.txt:12:3", cwd)).toBe(expected);
  });
});
