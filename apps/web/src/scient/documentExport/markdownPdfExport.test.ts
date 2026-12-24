import type {
  ScientDocumentPageRenderResult,
  ScientDocumentPdfPrepared,
  ScientDocumentPdfPublished,
} from "@t3tools/contracts/scientDocumentExport";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  MARKDOWN_PDF_TOO_LARGE_MESSAGE,
  MarkdownPdfExportError,
  runMarkdownPdfExport,
  type MarkdownPdfExportDependencies,
} from "./markdownPdfExport";

const revision = `sha256:${"a".repeat(64)}`;
const expected = {
  captureId: "0f8fad5b-d9cb-469f-a165-70867728950e",
  documentKind: "workspace-file",
  sourceDigest: revision,
} as const;
const prepared = {
  inputRelativeUrl: "/api/assets/token/document.json",
  expected,
  title: "Report",
  warnings: [],
} as unknown as ScientDocumentPdfPrepared;
const renderResult = { bytesBase64: "JVBERi0" } as unknown as ScientDocumentPageRenderResult;
const published = { title: "Report", warnings: [] } as unknown as ScientDocumentPdfPublished;
const target = { cwd: "/project", relativePath: "notes/report.md" };

function dependencies(
  overrides: Partial<MarkdownPdfExportDependencies> = {},
): MarkdownPdfExportDependencies {
  return {
    flush: vi.fn(async () => true),
    snapshot: vi.fn(() => ({ pending: false, hasProblem: false, baselineRevision: revision })),
    prepare: vi.fn(async () => prepared),
    render: vi.fn(async () => ({ _tag: "rendered" as const, result: renderResult })),
    publish: vi.fn(async () => published),
    release: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe("Markdown PDF export", () => {
  it("saves first, captures the saved revision, prints it, and publishes that capture", async () => {
    const steps: string[] = [];
    const deps = dependencies({
      flush: vi.fn(async () => {
        steps.push("flush");
        return true;
      }),
      prepare: vi.fn(async () => {
        steps.push("prepare");
        return prepared;
      }),
    });
    expect(await runMarkdownPdfExport(deps, target)).toBe(published);
    expect(steps).toEqual(["flush", "prepare"]);
    expect(deps.prepare).toHaveBeenCalledWith({ ...target, expectedRevision: revision });
    expect(deps.render).toHaveBeenCalledWith({
      inputRelativeUrl: prepared.inputRelativeUrl,
      expected,
    });
    expect(deps.publish).toHaveBeenCalledWith({
      captureId: expected.captureId,
      render: renderResult,
    });
  });

  it("exports nothing when edits could not be saved or conflict", async () => {
    for (const deps of [
      dependencies({ flush: vi.fn(async () => false) }),
      dependencies({
        snapshot: () => ({ pending: true, hasProblem: false, baselineRevision: revision }),
      }),
      dependencies({
        snapshot: () => ({ pending: false, hasProblem: true, baselineRevision: revision }),
      }),
      dependencies({
        snapshot: () => ({ pending: false, hasProblem: false, baselineRevision: "unavailable" }),
      }),
    ]) {
      await expect(runMarkdownPdfExport(deps, target)).rejects.toBeInstanceOf(
        MarkdownPdfExportError,
      );
      expect(deps.prepare).not.toHaveBeenCalled();
    }
  });

  it("reports a refused page or an over-limit PDF without publishing", async () => {
    const refused = dependencies({
      render: vi.fn(async () => ({
        _tag: "rejected" as const,
        reason: "page-rejected" as const,
        detail: "1 diagram did not finish rendering.",
      })),
    });
    await expect(runMarkdownPdfExport(refused, target)).rejects.toThrow(
      "1 diagram did not finish rendering.",
    );
    const tooLarge = dependencies({
      render: vi.fn(async () => ({
        _tag: "rejected" as const,
        reason: "too-large" as const,
        detail: "",
      })),
    });
    await expect(runMarkdownPdfExport(tooLarge, target)).rejects.toThrow(
      MARKDOWN_PDF_TOO_LARGE_MESSAGE,
    );
    expect(refused.publish).not.toHaveBeenCalled();
    expect(tooLarge.publish).not.toHaveBeenCalled();
    // Neither capture will be published, so neither waits out its expiry.
    expect(refused.release).toHaveBeenCalledWith(expected.captureId);
    expect(tooLarge.release).toHaveBeenCalledWith(expected.captureId);
  });
});
