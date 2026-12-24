import { describe, expect, it } from "vite-plus/test";
import { tracePathPresentation } from "./compactPathLabel";

describe("tracePathPresentation", () => {
  it.each([
    [
      "/work/project/apps/web/src/deep/view.tsx:42:9",
      "/work/project",
      "deep/view.tsx:42:9",
      "/work/project/apps/web/src/deep/view.tsx:42:9",
    ],
    ["src\\deep\\view.tsx", "C:\\project", "deep/view.tsx", "C:\\project\\src\\deep\\view.tsx"],
    ["C:\\other\\src\\view.tsx", "C:\\project", "src/view.tsx", "C:\\other\\src\\view.tsx"],
    [
      "\\\\host\\share\\deep\\view.tsx",
      "/work/project",
      "deep/view.tsx",
      "\\\\host\\share\\deep\\view.tsx",
    ],
    ["//host/share/deep/view.tsx", "/work/project", "deep/view.tsx", "//host/share/deep/view.tsx"],
    [
      "/work/project/notes/with\\backslash.tex",
      "/work/project",
      "notes/with\\backslash.tex",
      "/work/project/notes/with\\backslash.tex",
    ],
  ])("retains the full target of %s", (path, root, label, fullPath) => {
    expect(tracePathPresentation(path!, root)).toEqual({ label, fullPath });
  });
});
