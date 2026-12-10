import { pickWorkspaceBasenameMatch } from "@t3tools/client-runtime/workspace-basename-lookup";
import { describe, expect, it } from "vite-plus/test";

describe("pickWorkspaceBasenameMatch", () => {
  // regression: 79d741c3512 open the file a link means, wherever it lives
  it("returns null rather than guessing between two files with the same name", () => {
    expect(
      pickWorkspaceBasenameMatch("notes.md", [
        { path: "reviews/a/notes.md", kind: "file" },
        { path: "reviews/b/notes.md", kind: "file" },
      ]),
    ).toBeNull();
  });
});
