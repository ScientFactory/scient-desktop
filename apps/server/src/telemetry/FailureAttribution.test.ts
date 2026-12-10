import { describe, expect, it } from "@effect/vitest";
import {
  computeRunAttribution,
  pdfExportAttribution,
  programRunAttribution,
  toolFailureAttribution,
} from "./FailureAttribution.ts";

describe("failure attribution", () => {
  it.each([
    ["admission-timeout", "scient", "admission-timeout"],
    // A kernel can die of the user's code, memory or an extension.
    ["kernel-exited", "unknown", "kernel-exited"],
    ["exited", "unknown", "runtime-exited"],
  ] as const)("attributes a run lost for %s", (reason, owner, category) => {
    expect(computeRunAttribution({ kind: "lost", reason }, false)).toEqual({
      failureOwner: owner,
      failureCategory: category,
    });
  });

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

  it.each([
    ["invalid_selector", "input"],
    // A skill save that could not write is Scient's; a name already used is the agent's.
    ["storage_failed", "scient"],
    ["name_taken", "input"],
  ] as const)("a tool error %s belongs to %s", (errorCode, owner) => {
    expect(toolFailureAttribution(errorCode).failureOwner).toBe(owner);
  });
});
