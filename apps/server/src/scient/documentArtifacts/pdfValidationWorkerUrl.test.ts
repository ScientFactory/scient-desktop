import { describe, expect, it, vi } from "vite-plus/test";
import { pdfValidationWorkerUrl } from "./pdfValidationWorkerUrl.ts";

const executable = vi.hoisted(() => ({ active: false }));
vi.mock("node:sea", () => ({ isSea: () => executable.active }));

describe("PDF validation worker location", () => {
  it.each([
    ["file:///opt/scient/bin/scient", "file:///opt/scient/bin/pdf-validation-worker.mjs"],
    [
      "file:///C:/Program%20Files/Scient/scient.exe",
      "file:///C:/Program%20Files/Scient/pdf-validation-worker.mjs",
    ],
  ])("resolves a sibling worker for executable %s", (moduleUrl, expected) => {
    executable.active = true;
    try {
      expect(pdfValidationWorkerUrl(moduleUrl).href).toBe(expected);
    } finally {
      executable.active = false;
    }
  });
  it.each([
    [
      "file:///opt/scient/backend/dist/bin.mjs",
      "file:///opt/scient/backend/dist/pdf-validation-worker.mjs",
    ],
    [
      "file:///C:/Program%20Files/Scient/resources/backend/dist/binCli-hashed.mjs",
      "file:///C:/Program%20Files/Scient/resources/backend/dist/pdf-validation-worker.mjs",
    ],
    [
      "file:///opt/scient/backend/src/scient/documentArtifacts/GeneratedDocumentStore.ts",
      "file:///opt/scient/backend/src/pdf-validation-worker.ts",
    ],
  ])("resolves the production worker from %s", (moduleUrl, expected) => {
    expect(pdfValidationWorkerUrl(moduleUrl).href).toBe(expected);
    expect(pdfValidationWorkerUrl(new URL(moduleUrl)).href).toBe(expected);
  });
});
