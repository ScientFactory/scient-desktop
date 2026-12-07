import { describe, expect, it } from "vite-plus/test";
import { collapseAbsoluteFilePath } from "./path.ts";

describe("collapseAbsoluteFilePath", () => {
  it.each([
    ["/Users/me/project/../reviews/notes.md", "/Users/me/reviews/notes.md"],
    ["/../../etc/hosts", "/etc/hosts"],
    ["C:\\repo\\..\\other\\a.ts", "C:\\other\\a.ts"],
    ["\\\\server\\share\\..\\..\\a.ts", "\\\\server\\share\\a.ts"],
    // Relative paths are left alone: only the host knows their base.
    ["../reviews/notes.md", "../reviews/notes.md"],
  ])("collapses %s to %s", (path, collapsed) => {
    expect(collapseAbsoluteFilePath(path)).toBe(collapsed);
  });
});
