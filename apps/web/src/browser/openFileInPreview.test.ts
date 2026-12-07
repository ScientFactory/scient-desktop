import { describe, expect, it } from "vite-plus/test";

import {
  isBrowserPreviewFile,
  isTrackableWorkspaceHtml,
  resolveWorkspaceFileLinkOpenTarget,
} from "./openFileInPreview";

describe("workspace file link routing", () => {
  it.each(["sources/PAPER.PDF", "paper.pdf?download=1"])(
    "routes PDF link %s to the Scient file surface",
    (path) => {
      // A workspace filename may hold `?` or `#`; link routing strips them, file checks do not.
      expect(isBrowserPreviewFile(path.split(/[?#]/u, 1)[0] ?? "")).toBe(true);
      expect(resolveWorkspaceFileLinkOpenTarget(path)).toBe("file");
    },
  );

  it("preserves T3 browser-first behavior for HTML links", () => {
    expect(resolveWorkspaceFileLinkOpenTarget("preview.HTM?mode=full")).toBe("browser");
  });

  it("tracks HTML source updates without treating Browser-opened PDFs as HTML", () => {
    expect(isTrackableWorkspaceHtml("reports/result.html")).toBe(true);
    expect(isTrackableWorkspaceHtml("papers/heavy.pdf")).toBe(false);
  });
});
