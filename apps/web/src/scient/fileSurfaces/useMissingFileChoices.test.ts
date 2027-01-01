import { describe, expect, it } from "vite-plus/test";

import { missingFileResolveInput } from "./useMissingFileChoices";

describe("missingFileResolveInput", () => {
  it("asks about the tab's exact location, so a workspace ~ folder is never read as home", () => {
    expect(
      missingFileResolveInput({
        absolutePath: "/repo/~/notes.md",
        cwd: "/repo",
        failureReason: "not_found",
      }),
    ).toEqual({ workspaceRoot: "/repo", path: "/repo/~/notes.md", changedPaths: [] });
  });
});
