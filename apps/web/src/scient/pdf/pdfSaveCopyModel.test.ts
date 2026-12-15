import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { presentPdfSaveCopyResult } from "./pdfSaveCopyModel";

describe("presentPdfSaveCopyResult", () => {
  it.each(["source-unavailable", "source-changed"] as const)(
    "refreshes an invalidated source after %s",
    (reason) => {
      expect(presentPdfSaveCopyResult({ _tag: "failed", reason }, mSource).refreshSource).toBe(
        true,
      );
    },
  );

  it("does not refresh a healthy source after a write failure", () => {
    const presentation = presentPdfSaveCopyResult(
      { _tag: "failed", reason: "write-failed" },
      mSource,
    );
    expect(presentation._tag).toBe("notice");
    expect(presentation.refreshSource).toBe(false);
  });
});
