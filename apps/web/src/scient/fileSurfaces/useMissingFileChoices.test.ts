import { EnvironmentFilePath } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { missingFileChoices, missingFileResolveInput } from "./useMissingFileChoices";

const path = EnvironmentFilePath.make;
const missingPath = path("/Users/me/project/dup.md");

describe("missingFileChoices", () => {
  it("says when the workspace could not be searched completely", () => {
    expect(
      missingFileChoices({ _tag: "incomplete", paths: [path("a/dup.md")], missingPath }),
    ).toEqual({ paths: ["a/dup.md"], incomplete: true });
  });

  it("offers nothing when nothing matches or the path exists", () => {
    expect(missingFileChoices({ _tag: "none", missingPath })).toEqual({
      paths: [],
      incomplete: false,
    });
    expect(missingFileChoices({ _tag: "literal", path: missingPath }).paths).toEqual([]);
    expect(missingFileChoices(null).paths).toEqual([]);
  });
});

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
