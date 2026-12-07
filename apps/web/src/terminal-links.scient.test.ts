import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { describe, expect, it } from "vite-plus/test";

describe("resolvePathLinkTarget", () => {
  // regression: e210e19f5e0 keep POSIX folder names when joining paths
  it("keeps a POSIX directory name that ends in a backslash", () => {
    expect(resolvePathLinkTarget("notes.txt", "/tmp/project\\")).toBe("/tmp/project\\/notes.txt");
    expect(resolvePathLinkTarget("notes.txt", "/tmp/project/")).toBe("/tmp/project/notes.txt");
    expect(resolvePathLinkTarget("notes.txt", "C:\\repo\\")).toBe("C:\\repo\\notes.txt");
  });
});
