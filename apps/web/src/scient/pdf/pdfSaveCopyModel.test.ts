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
});
