import { describe, expect, it } from "vite-plus/test";

import { fileSurfacePath, resolveFilePathCopyValue } from "./filePathClipboard";

const workspace = (relativePath: string) => ({ kind: "workspace", relativePath }) as const;

describe("file path clipboard", () => {
  it("selects the relative or workspace-resolved value requested by the menu", () => {
    expect(
      resolveFilePathCopyValue({
        path: workspace("src/main.ts"),
        workspaceRoot: "C:\\repo",
        format: "relative",
      }),
    ).toBe("src/main.ts");
    expect(
      resolveFilePathCopyValue({
        path: workspace("src/main.ts"),
        workspaceRoot: "C:\\repo",
        format: "full",
      }),
    ).toBe("C:\\repo\\src\\main.ts");
    expect(
      resolveFilePathCopyValue({
        path: workspace("src/main.ts"),
        workspaceRoot: null,
        format: "full",
      }),
    ).toBeNull();
  });

  it("treats workspace-relative names as paths rather than terminal-link syntax", () => {
    expect(
      resolveFilePathCopyValue({
        path: workspace("~/notes.md"),
        workspaceRoot: "/Users/alice/project",
        format: "full",
      }),
    ).toBe("/Users/alice/project/~/notes.md");
    expect(
      resolveFilePathCopyValue({
        path: workspace("C:/notes.md"),
        workspaceRoot: "/Users/alice/project",
        format: "full",
      }),
    ).toBe("/Users/alice/project/C:/notes.md");
    expect(
      resolveFilePathCopyValue({
        path: workspace("docs/notes.md"),
        workspaceRoot: "C:\\repo\\",
        format: "full",
      }),
    ).toBe("C:\\repo\\docs\\notes.md");
  });

  it("classifies file surfaces like the files panel", () => {
    expect(fileSurfacePath({ relativePath: "docs/report.md" })).toEqual(
      workspace("docs/report.md"),
    );
    expect(fileSurfacePath({ relativePath: "/tmp/report.md" })).toEqual({
      kind: "host",
      absolutePath: "/tmp/report.md",
    });
    expect(fileSurfacePath({ relativePath: "C:\\Users\\alice\\report.md" })).toEqual({
      kind: "host",
      absolutePath: "C:\\Users\\alice\\report.md",
    });
    expect(fileSurfacePath({ relativePath: "report.pdf", attachment: {} })).toBeNull();
  });

  it("copies a host file's absolute path unchanged instead of joining it to the workspace", () => {
    for (const workspaceRoot of ["/workspace/project", "C:\\repo", null]) {
      expect(
        resolveFilePathCopyValue({
          path: { kind: "host", absolutePath: "/tmp/report.md" },
          workspaceRoot,
          format: "full",
        }),
      ).toBe("/tmp/report.md");
    }
    expect(
      resolveFilePathCopyValue({
        path: { kind: "host", absolutePath: "D:\\data\\run 1\\report.md" },
        workspaceRoot: "C:\\repo",
        format: "full",
      }),
    ).toBe("D:\\data\\run 1\\report.md");
    expect(
      resolveFilePathCopyValue({
        path: { kind: "host", absolutePath: "/tmp/report.md" },
        workspaceRoot: "/workspace/project",
        format: "relative",
      }),
    ).toBeNull();
  });
});
