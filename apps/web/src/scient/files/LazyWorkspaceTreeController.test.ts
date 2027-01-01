import { FileTree } from "@pierre/trees";
import type {
  ProjectDirectoryEntry,
  ProjectDirectoryView,
  ProjectListDirectoryResult,
} from "@t3tools/contracts/project";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  refreshProjectFiles,
  subscribeProjectFilesRefresh,
} from "~/components/files/projectFilesQueryState";

import {
  LazyWorkspaceTreeController,
  type LazyWorkspaceTreeSnapshot,
} from "./LazyWorkspaceTreeController.ts";

function directory(relativePath: string, readOnly = false): ProjectDirectoryEntry {
  return {
    name: relativePath.split("/").at(-1)!,
    relativePath,
    kind: "directory",
    readOnly,
  };
}

function file(relativePath: string, readOnly = false): ProjectDirectoryEntry {
  return {
    name: relativePath.split("/").at(-1)!,
    relativePath,
    kind: "file",
    readOnly,
  };
}

function complete(...entries: ProjectDirectoryEntry[]): ProjectListDirectoryResult {
  return { entries, complete: true };
}

function makeController(
  loadDirectory: (
    relativeDirectory: string,
    view: ProjectDirectoryView,
  ) => Promise<ProjectListDirectoryResult>,
) {
  const model = new FileTree({
    paths: [],
    fileTreeSearchMode: "hide-non-matches",
    flattenEmptyDirectories: false,
    initialExpansion: "closed",
  });
  let snapshot: LazyWorkspaceTreeSnapshot | null = null;
  const controller = new LazyWorkspaceTreeController({
    model,
    loadDirectory,
    onSnapshot: (next) => {
      snapshot = next;
    },
  });
  return {
    controller,
    model,
    snapshot: () => snapshot,
    destroy: () => {
      controller.destroy();
      model.cleanUp();
    },
  };
}

describe("LazyWorkspaceTreeController", () => {
  it("reveals generated files when a known workspace write requests refresh", async () => {
    const environmentId = EnvironmentId.make("compute-workspace-refresh-test");
    let generated = false;
    const harness = makeController(async () =>
      generated ? complete(file("analysis.py"), file("result.csv")) : complete(file("analysis.py")),
    );
    let refreshed: Promise<void> | null = null;
    await harness.controller.start();
    const unsubscribe = subscribeProjectFilesRefresh(environmentId, "/compute-refresh-test", () => {
      refreshed = harness.controller.refresh();
    });
    try {
      expect(harness.model.getItem("result.csv")).toBeNull();
      generated = true;
      refreshProjectFiles(environmentId, "/compute-refresh-test");
      expect(refreshed).not.toBeNull();
      await refreshed;
      expect(harness.model.getItem("result.csv")).not.toBeNull();
    } finally {
      unsubscribe();
      harness.destroy();
    }
  });

  it("redraws a collapsed Inbox on a count-only refresh without relying on other renders", async () => {
    let count = 3;
    const harness = makeController(async () =>
      complete({ ...directory("Inbox - Spring"), inboxCount: count }),
    );
    try {
      await harness.controller.start();
      const redraw = vi.spyOn(harness.model, "setComposition");
      count = 0;
      await harness.controller.refresh();
      expect(harness.snapshot()?.entries.get("Inbox - Spring")?.inboxCount).toBe(0);
      expect(redraw).toHaveBeenCalledTimes(1);
      await harness.controller.refresh();
      expect(redraw).toHaveBeenCalledTimes(1);
    } finally {
      harness.destroy();
    }
  });

  it("loads only the root and branches the user expands", async () => {
    const loadDirectory = vi.fn(
      async (relativeDirectory: string): Promise<ProjectListDirectoryResult> =>
        relativeDirectory === ""
          ? complete(directory("src"), file("README.md"))
          : complete(file("src/index.ts")),
    );
    const harness = makeController(loadDirectory);

    await harness.controller.start();
    expect(loadDirectory).toHaveBeenCalledTimes(1);
    expect(harness.model.getItem("src")?.isDirectory()).toBe(true);
    expect(harness.model.getItem("src/index.ts")).toBeNull();

    const src = harness.model.getItem("src");
    if (!src || !("expand" in src)) throw new Error("Expected src directory");
    src.expand();
    await harness.controller.load("src");

    expect(loadDirectory).toHaveBeenNthCalledWith(2, "src", "ordinary");
    expect(harness.model.getItem("src/index.ts")).not.toBeNull();
    harness.destroy();
  });

  it("refreshes loaded branches incrementally without resetting expansion", async () => {
    let revision = 0;
    const loadDirectory = vi.fn(
      async (relativeDirectory: string): Promise<ProjectListDirectoryResult> => {
        if (relativeDirectory === "") {
          return revision === 0
            ? complete(directory("src"), file("README.md"))
            : complete(directory("src"), file(".env"));
        }
        return revision === 0 ? complete(file("src/old.ts")) : complete(file("src/current.ts"));
      },
    );
    const harness = makeController(loadDirectory);
    const resetSpy = vi.spyOn(harness.model, "resetPaths");

    await harness.controller.start();
    const src = harness.model.getItem("src");
    if (!src || !("expand" in src)) throw new Error("Expected src directory");
    src.expand();
    await harness.controller.load("src");

    revision = 1;
    await harness.controller.refresh();

    expect(resetSpy).not.toHaveBeenCalled();
    expect("isExpanded" in src && src.isExpanded()).toBe(true);
    expect(harness.model.getItem("README.md")).toBeNull();
    expect(harness.model.getItem(".env")).not.toBeNull();
    expect(harness.model.getItem("src/old.ts")).toBeNull();
    expect(harness.model.getItem("src/current.ts")).not.toBeNull();
    harness.destroy();
  });

  it("loads ancestors on demand for files opened outside the tree", async () => {
    const loadDirectory = vi.fn(
      async (relativeDirectory: string): Promise<ProjectListDirectoryResult> => {
        switch (relativeDirectory) {
          case "":
            return complete(directory("src"));
          case "src":
            return complete(directory("src/components"));
          default:
            return complete(file("src/components/Composer.tsx"));
        }
      },
    );
    const harness = makeController(loadDirectory);

    expect(await harness.controller.ensurePath("src/components/Composer.tsx")).toBe(true);
    expect(loadDirectory.mock.calls.map(([relativeDirectory]) => relativeDirectory)).toEqual([
      "",
      "src",
      "src/components",
    ]);
    expect(harness.model.getItem("src/components/Composer.tsx")).not.toBeNull();
    harness.destroy();
  });

  it("leaves an ignored only child for the user to open during search", async () => {
    const child = "src/node_modules";
    const listEntries = async (path: string) => [
      { path: path === "" ? "src" : child, kind: "directory" as const, ignored: path === "src" },
    ];
    const listed: string[] = [];
    const harness = makeController(async (path) => {
      listed.push(path);
      if (!path) return complete(directory("src"));
      return path === "src" ? complete(directory(child)) : complete();
    });
    try {
      await harness.controller.start();
      harness.model.setSearch("src");
      await harness.controller.openSearchDirectory("src", listEntries);
      expect(listed).toEqual(["", "src"]);
      await harness.controller.openSearchDirectory(child, listEntries);
      expect(listed).toContain(child);
    } finally {
      harness.destroy();
    }
  });

  it("filters primed paths in the same model and restores expansion and selection", async () => {
    const loadDirectory = vi.fn(
      async (relativeDirectory: string): Promise<ProjectListDirectoryResult> => {
        switch (relativeDirectory) {
          case "":
            return complete(directory("src"), directory("docs"), file("README.md"));
          case "src":
            return complete(directory("src/components"));
          case "src/components":
            return complete(file("src/components/Composer.tsx"));
          default:
            return complete(file("docs/notes.md"));
        }
      },
    );
    const harness = makeController(loadDirectory);

    await harness.controller.start();
    const src = harness.model.getItem("src");
    const docs = harness.model.getItem("docs");
    if (!src || !("isExpanded" in src)) throw new Error("Expected src directory");
    if (!docs || !("isExpanded" in docs)) throw new Error("Expected docs directory");
    docs.expand();
    await harness.controller.load("docs");
    harness.model.getItem("docs/notes.md")?.select();

    harness.model.setSearch("Composer");
    await harness.controller.primePaths(["src/components/Composer.tsx"]);

    expect(harness.model.getSearchMatchingPaths()).toEqual(["src/components/Composer.tsx"]);
    expect(src.isExpanded()).toBe(true);
    expect(docs.isExpanded()).toBe(false);

    harness.model.closeSearch();

    expect(src.isExpanded()).toBe(false);
    expect(docs.isExpanded()).toBe(true);
    expect(harness.model.getSelectedPaths()).toEqual(["docs/notes.md"]);
    harness.destroy();
  });

  it("keeps durable sources visible while switching workspace internals", async () => {
    const loadDirectory = vi.fn(
      async (
        relativeDirectory: string,
        view: ProjectDirectoryView,
      ): Promise<ProjectListDirectoryResult> => {
        if (relativeDirectory === ".scient") {
          return complete(directory(".scient/skills"), directory(".scient/sources", true));
        }
        switch (view) {
          case "ordinary":
            return complete(file("project.txt"), directory(".scient", true));
          case "with-internals":
            return complete(
              file("project.txt"),
              directory(".scient", true),
              directory(".git", true),
            );
        }
      },
    );
    const harness = makeController(loadDirectory);

    await harness.controller.start();
    expect(harness.model.getItem("project.txt")).not.toBeNull();
    expect(harness.model.getItem(".scient")).not.toBeNull();
    await harness.controller.load(".scient");
    expect(harness.model.getItem(".scient/skills")).not.toBeNull();
    expect(harness.model.getItem(".scient/sources")).not.toBeNull();

    await harness.controller.setView("with-internals");
    expect(harness.model.getItem(".scient/sources")).not.toBeNull();
    expect(harness.model.getItem(".git")).not.toBeNull();

    await harness.controller.setView("ordinary");
    expect(harness.model.getItem(".scient/skills")).not.toBeNull();
    expect(harness.model.getItem(".scient/sources")).not.toBeNull();
    expect(harness.model.getItem(".git")).toBeNull();
    expect(loadDirectory.mock.calls.map(([, view]) => view)).toEqual([
      "ordinary",
      "ordinary",
      "with-internals",
      "with-internals",
      "ordinary",
      "ordinary",
    ]);
    harness.destroy();
  });

  it("does not restore a branch removed while its request is pending", async () => {
    let rootRevision = 0;
    let resolveBranch!: (result: ProjectListDirectoryResult) => void;
    const loadDirectory = vi.fn(
      (relativeDirectory: string): Promise<ProjectListDirectoryResult> => {
        if (relativeDirectory === "") {
          return Promise.resolve(
            rootRevision === 0 ? complete(directory("src")) : complete(file("README.md")),
          );
        }
        return new Promise<ProjectListDirectoryResult>((resolve) => {
          resolveBranch = resolve;
        });
      },
    );
    const harness = makeController(loadDirectory);

    await harness.controller.start();
    const staleBranch = harness.controller.load("src");
    rootRevision = 1;
    await harness.controller.refresh();
    resolveBranch(complete(file("src/stale.ts")));
    await staleBranch;

    expect(harness.model.getItem("src")).toBeNull();
    expect(harness.model.getItem("src/stale.ts")).toBeNull();
    expect(harness.model.getItem("README.md")).not.toBeNull();
    harness.destroy();
  });

  it("does not leave stale branch requests pending after a view refresh fails", async () => {
    let resolveOrdinaryBranch!: (result: ProjectListDirectoryResult) => void;
    const loadDirectory = vi.fn(
      (
        relativeDirectory: string,
        view: ProjectDirectoryView,
      ): Promise<ProjectListDirectoryResult> => {
        if (relativeDirectory === "") {
          return view === "ordinary"
            ? Promise.resolve(complete(directory("src")))
            : Promise.reject(new Error("Could not load internals."));
        }
        if (view === "ordinary") {
          return new Promise<ProjectListDirectoryResult>((resolve) => {
            resolveOrdinaryBranch = resolve;
          });
        }
        return Promise.resolve(complete(file("src/current.ts")));
      },
    );
    const harness = makeController(loadDirectory);

    await harness.controller.start();
    const staleBranch = harness.controller.load("src");
    await harness.controller.setView("with-internals");

    expect(harness.snapshot()?.isPending).toBe(false);
    expect(harness.snapshot()?.rootError).toBe("Could not load internals.");
    resolveOrdinaryBranch(complete(file("src/stale.ts")));
    await staleBranch;
    expect(harness.snapshot()?.isPending).toBe(false);

    expect(await harness.controller.retry("src")).toBe(true);
    expect(harness.model.getItem("src/stale.ts")).toBeNull();
    expect(harness.model.getItem("src/current.ts")).not.toBeNull();
    harness.destroy();
  });

  describe("very large folders", () => {
    const bigFolder = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        file(`big/f${String(index).padStart(5, "0")}.txt`),
      );
    const expandedPaths = (model: FileTree, paths: readonly string[]) =>
      paths.filter((path) => {
        const item = model.getItem(path);
        return item !== null && "isExpanded" in item && item.isExpanded();
      });
    const expand = (model: FileTree, path: string) => {
      const item = model.getItem(path);
      if (item && "expand" in item) item.expand();
    };

    it("rebuilds the tree for a large listing, keeping what it shows open, selected and new", async () => {
      let bigEntries = bigFolder(3_000);
      const harness = makeController(async (relativeDirectory) => {
        switch (relativeDirectory) {
          case "":
            return complete(
              directory("big"),
              directory("docs"),
              directory("src"),
              file("README.md"),
            );
          case "src":
            return complete(directory("src/lib"), file("src/a.ts"));
          case "docs":
            return complete(file("docs/guide.md"));
          default:
            return complete(...bigEntries);
        }
      });
      await harness.controller.start();
      for (const path of ["src", "docs"]) {
        expand(harness.model, path);
        await harness.controller.load(path);
      }
      harness.model.getItem("src/a.ts")?.select();
      // New rows the disk does not have yet, one of them hidden in a closed folder.
      harness.controller.addProvisional("src/untitled.md");
      harness.controller.addProvisional("docs/untitled folder/");
      const docs = harness.model.getItem("docs/");
      if (docs && "collapse" in docs) docs.collapse();
      const resetPaths = vi.spyOn(harness.model, "resetPaths");
      const batch = vi.spyOn(harness.model, "batch");

      expand(harness.model, "big");
      await harness.controller.load("big");

      expect(resetPaths).toHaveBeenCalledTimes(1);
      // One real change follows the rebuild, so the tree updates what depends on changes.
      expect(batch).toHaveBeenCalledTimes(1);
      expect(batch.mock.calls[0]?.[0]).toHaveLength(1);
      expect(harness.model.getItem("big/f02999.txt")).not.toBeNull();
      expect(harness.model.getItem("src/untitled.md")).not.toBeNull();
      expect(harness.model.getItem("docs/untitled folder/")).not.toBeNull();
      expect(harness.model.getItem("src/lib/")).not.toBeNull();
      expect(expandedPaths(harness.model, ["big/", "docs/", "src/", "src/lib/"])).toEqual([
        "big/",
        "src/",
      ]);
      expect(harness.model.getSelectedPaths()).toEqual(["src/a.ts"]);
      // big, its files, docs, src with its three rows, and the README.
      expect(harness.model.getVisibleCount()).toBe(1 + 3_000 + 1 + 4 + 1);
      expect(harness.snapshot()?.entries.size).toBe(4 + 2 + 1 + 3_000);

      // Most of the folder is deleted: the refresh rebuilds again and drops the rows.
      bigEntries = bigEntries.slice(0, 10);
      await harness.controller.refresh();
      expect(resetPaths).toHaveBeenCalledTimes(2);
      expect(harness.model.getItem("big/f00009.txt")).not.toBeNull();
      expect(harness.model.getItem("big/f00010.txt")).toBeNull();
      expect(harness.model.getItem("src/untitled.md")).not.toBeNull();
      expect(harness.model.getVisibleCount()).toBe(1 + 10 + 1 + 4 + 1);
      expect(harness.snapshot()?.entries.size).toBe(4 + 2 + 1 + 10);
      harness.destroy();
    });
  });
});
