import { describe, expect, it } from "vite-plus/test";

import { fileTabTitles, resolveFileTabPath, workspaceFileHostPath } from "./filePath";

describe("resolveFileTabPath", () => {
  it("turns a path that climbs out of the workspace into the host path it names", () => {
    expect(
      resolveFileTabPath("../reviews/document-editing/notes.md", "/Users/me/ScientFactory"),
    ).toBe("/Users/me/reviews/document-editing/notes.md");
    expect(resolveFileTabPath("docs/../../notes.md", "/Users/me/ScientFactory/")).toBe(
      "/Users/me/notes.md",
    );
    expect(resolveFileTabPath("..\\notes.md", "C:\\work\\project")).toBe("C:\\work\\notes.md");
  });

  it("leaves workspace paths, absolute paths, and attachment tabs unchanged", () => {
    expect(resolveFileTabPath("docs/notes.md", "/repo")).toBe("docs/notes.md");
    expect(resolveFileTabPath("docs/../notes.md", "/repo")).toBe("docs/../notes.md");
    expect(resolveFileTabPath("/tmp/report.md", "/repo")).toBe("/tmp/report.md");
    expect(resolveFileTabPath("../notes.md", "")).toBe("../notes.md");
    // On POSIX a workspace folder may be named with a trailing backslash.
    expect(resolveFileTabPath("notes.md", "/tmp/project\\")).toBe("notes.md");
    expect(resolveFileTabPath("../notes.md", "/tmp/project\\")).toBe("/tmp/notes.md");
  });
});

describe("workspaceFileHostPath", () => {
  it("joins a workspace locator to its root and leaves a host path alone", () => {
    expect(workspaceFileHostPath("docs/a.md", "/repo")).toBe("/repo/docs/a.md");
    expect(workspaceFileHostPath("docs/a.md", "/repo/")).toBe("/repo/docs/a.md");
    expect(workspaceFileHostPath("docs/a.md", "C:\\repo")).toBe("C:\\repo\\docs\\a.md");
    expect(workspaceFileHostPath("/tmp/a.md", "/repo")).toBe("/tmp/a.md");
    expect(workspaceFileHostPath("C:\\tmp\\a.md", "/repo")).toBe("C:\\tmp\\a.md");
  });

  it("keeps a workspace folder named ~ under the workspace, never the home folder", () => {
    expect(workspaceFileHostPath("~/notes.md", "/Users/ada/project")).toBe(
      "/Users/ada/project/~/notes.md",
    );
  });
});

describe("fileTabTitles", () => {
  it("tells a host file from a workspace file whose folders are spelled alike", () => {
    const titles = fileTabTitles(["tmp/report.md", "/tmp/report.md", "\\\\nas\\tmp\\report.md"]);
    expect(titles.get("tmp/report.md")).toBe("report.md (tmp)");
    expect(titles.get("/tmp/report.md")).toBe("report.md (/tmp)");
    expect(titles.get("\\\\nas\\tmp\\report.md")).toBe("report.md (\\\\nas/tmp)");
  });

  it("keeps POSIX backslashes in folder names and reads Windows separators", () => {
    const posix = fileTabTitles(["/tmp/a\\b/report.md", "/tmp/a/b/report.md"]);
    expect(posix.get("/tmp/a\\b/report.md")).toBe("report.md (a\\b)");
    expect(posix.get("/tmp/a/b/report.md")).toBe("report.md (b)");
    const windows = fileTabTitles(["C:\\work\\a\\plan.md", "b/plan.md", "b/plan.md"]);
    expect(windows.get("C:\\work\\a\\plan.md")).toBe("plan.md (a)");
    expect(windows.get("b/plan.md")).toBe("plan.md (b)");
  });
});
