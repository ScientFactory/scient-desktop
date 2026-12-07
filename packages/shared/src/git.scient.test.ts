import { describe, expect, it } from "vite-plus/test";

import { flattenTemporaryWorktreeBranchName, isTemporaryWorktreeBranch } from "./git.ts";

describe("isTemporaryWorktreeBranch", () => {
  it("matches temporary refs created under the earlier t3 prefix", () => {
    expect(isTemporaryWorktreeBranch("t3/deadbeef")).toBe(true);
    expect(isTemporaryWorktreeBranch("t3-deadbeef")).toBe(true);
    expect(isTemporaryWorktreeBranch("t3/deadbeef-extra")).toBe(false);
    expect(isTemporaryWorktreeBranch("t3/feature/demo")).toBe(false);
    expect(flattenTemporaryWorktreeBranchName("t3/deadbeef")).toBe("scient-deadbeef");
  });
});
