import { describe, expect, it } from "@effect/vitest";
import {
  computeRunAttribution,
  failedExecutionFacts,
  pdfExportAttribution,
  programRunAttribution,
} from "./FailureAttribution.ts";

describe("failure attribution", () => {
  it("attributes a run Scient refused because its source changed to the input", () => {
    expect(
      computeRunAttribution(
        { kind: "runtime-reported", errorName: "Scient:SourceConflict" },
        false,
      ),
    ).toEqual({ failureOwner: "input", failureCategory: "source-conflict" });
  });

  it("says why a run file did not start", () => {
    expect(programRunAttribution("failed", null, "runtime-missing")).toEqual({
      failureOwner: "environment",
      failureCategory: "runtime-missing",
    });
    expect(programRunAttribution("failed", null)).toEqual({
      failureOwner: "unknown",
      failureCategory: "not-started",
    });
  });

  it("attributes a PDF export by its typed code only", () => {
    expect(pdfExportAttribution("renderer-unavailable")).toEqual({
      failureOwner: "scient",
      failureCategory: "renderer-unavailable",
    });
    expect(pdfExportAttribution("/private/path")).toBeUndefined();
    expect(pdfExportAttribution(undefined)).toBeUndefined();
  });

  it.each([
    [failedExecutionFacts({ startedAt: null, diagnostics: [] }), false, "scient", "dispatch"],
    [{ kind: "runtime-reported", errorName: "PrivateProjectError" }, false, "code", "code-error"],
    [
      { kind: "runtime-reported", errorName: "requests.exceptions.ConnectionError" },
      false,
      "external",
      "network",
    ],
    // Scient-managed Python promises its Toolkits, so a missing module there may be Scient's.
    [
      { kind: "runtime-reported", errorName: "ModuleNotFoundError" },
      true,
      "unknown",
      "missing-dependency",
    ],
    [{ kind: "lost", reason: "server-restart" }, false, "scient", "app-restart"],
  ] as const)("compute %j (managed %s) belongs to %s", (facts, managed, owner, category) => {
    expect(computeRunAttribution(facts, managed)).toEqual({
      failureOwner: owner,
      failureCategory: category,
    });
  });
});
