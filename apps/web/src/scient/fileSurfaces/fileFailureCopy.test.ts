import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { fileReadFailureCopy, readFailureBlocksPreview } from "./fileFailureCopy";

describe("fileReadFailureCopy", () => {
  it("says only what the operating system reported for a denied read", () => {
    const denied = (osErrorCode: string | null, hostOs: string | null) =>
      fileReadFailureCopy({
        failure: "operation_failed",
        reason: "permission_denied",
        osErrorCode,
        hostOs,
        message: null,
        resolve: mSource,
      }).description;

    // A plain permission problem is not a privacy setting, on any system.
    expect(denied("EACCES", "darwin")).toContain("permissions of the file and its folders");
    expect(denied("EACCES", "darwin")).not.toContain("Privacy");
    // Only the code macOS uses when the system itself declines mentions it,
    // conditionally, and as a setting on the computer that holds the file.
    expect(denied("EPERM", "darwin")).toContain("If it is in a protected folder");
    expect(denied("EPERM", "darwin")).toContain("Privacy & Security there");
    expect(denied("EPERM", "linux")).toBe("The operating system denied access to this file.");
    // An older server reports no code: nothing more specific is claimed.
    expect(denied(null, "darwin")).toBe("The operating system denied access to this file.");
  });
});

describe("readFailureBlocksPreview", () => {
  const failed = { hasData: false, failure: "operation_failed" as const, isHostFile: false };

  it("shows the explained failure instead of a media viewer that would fail again", () => {
    expect(readFailureBlocksPreview({ ...failed, reason: "not_found" })).toBe(true);
    expect(readFailureBlocksPreview({ ...failed, reason: "permission_denied" })).toBe(true);
    expect(
      readFailureBlocksPreview({
        hasData: false,
        failure: "path_not_file",
        reason: null,
        isHostFile: true,
      }),
    ).toBe(true);
  });

  it("lets viewers handle binary media, workspace folders, and readable files", () => {
    expect(readFailureBlocksPreview({ ...failed, failure: "binary_file", reason: null })).toBe(
      false,
    );
    expect(
      readFailureBlocksPreview({
        hasData: false,
        failure: "path_not_file",
        reason: null,
        isHostFile: false,
      }),
    ).toBe(false);
    expect(readFailureBlocksPreview({ ...failed, hasData: true, reason: "not_found" })).toBe(false);
  });
});
