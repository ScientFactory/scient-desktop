// SCIENT-FORK:START — Scient's Files panel lists each folder lazily through a command and has no
// useDirectoryEntries hook, so upstream's harness cannot mock it; its cases run on this harness.
import "~/index.css";

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ProjectDirectoryEntry,
  ProjectEntry,
  ProjectListDirectoryInput,
} from "@t3tools/contracts/project";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { projectEnvironment } from "~/state/projects";
import { type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { COMPOSER_MENTION_DRAG_TYPE } from "~/components/chat/composerMentionDrag";
import { isMacPlatform } from "~/lib/utils";
import { act, render } from "../../../test/render";

import FileBrowserPanel from "./FileBrowserPanel";

const files = vi.hoisted(() => ({
  directories: {} as Record<string, ProjectDirectoryEntry[]>,
  searchEntries: [] as ProjectEntry[],
  searchPending: false,
  searchError: null as string | null,
  listDirectory: vi.fn(),
  refresh: vi.fn(),
  localApi: undefined as unknown,
}));

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: () => files.listDirectory,
}));
vi.mock("~/state/queries", () => ({
  useProjectPathSearch: ({ query }: { query: string }) => ({
    searchedQuery: query.trim(),
    entries: files.searchEntries,
    isPending: files.searchPending,
    error: files.searchError,
    truncated: false,
    refresh: files.refresh,
  }),
}));
vi.mock("~/hooks/useTheme", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/hooks/useTheme")>()),
  useTheme: () => ({ resolvedTheme: "dark" }),
}));
vi.mock("~/hooks/useWorkspaceMutationRefresh", () => ({ useWorkspaceMutationRefresh: vi.fn() }));
const composer = vi.hoisted(() => ({ current: null as { insertTextAtEnd: unknown } | null }));
vi.mock("~/composerHandleContext", () => ({ useComposerHandleContext: () => composer }));
vi.mock("~/fileContextMenu", () => ({
  useFileContextMenu: () => ({ buildItems: () => [], activate: () => Promise.resolve() }),
}));
vi.mock("~/localApi", () => ({ readLocalApi: () => files.localApi }));
vi.mock("~/components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));
const overleaf = vi.hoisted(() => ({ folders: [] as string[] }));
vi.mock("~/scient/overleaf/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/scient/overleaf/client")>()),
  listOverleafConnections: async () => ({
    connections: overleaf.folders.map((folder, index) => ({
      connectionId: `c${index}`,
      checkoutRoot: "/workspace",
      folder,
      projectId: "0123456789abcdef01234567",
      branch: "master",
      state: "active",
      completedSyncCount: 1,
      createdAt: "2026-10-24T10:00:00.000Z",
      updatedAt: "2026-10-24T10:00:00.000Z",
      linkedHere: true,
    })),
  }),
  readOverleafStatus: async () => {
    throw new Error("not needed");
  },
  readOverleafToken: async () => ({ saved: true }),
}));
vi.mock("~/components/ui/tooltip", () => ({
  TooltipProvider: ({ children }: { children: ReactNode }) => children,
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({ render }: { render: ReactNode }) => render,
  TooltipPopup: () => null,
}));
const downloadFile = vi.fn();
vi.mock("./useFileDownload", () => ({ useFileDownload: () => downloadFile }));
vi.mock("~/hooks/useWorkspaceMutationRefresh", () => ({ useWorkspaceMutationRefresh: () => {} }));

function entry(
  relativePath: string,
  kind: ProjectDirectoryEntry["kind"] = "file",
): ProjectDirectoryEntry {
  return { name: relativePath.split("/").at(-1)!, relativePath, kind, readOnly: false };
}

function openContextMenu(row: HTMLElement) {
  row.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: 10,
      clientY: 10,
    }),
  );
}

describe("FileBrowserPanel", () => {
  const props = {
    environmentId: EnvironmentId.make("test-environment"),
    cwd: "/workspace",
    projectName: "Test project",
    selectedPath: null,
    selectedPathRevealId: 0,
    onOpenFile: vi.fn(),
    onOpenFileSource: vi.fn(),
    workspaceMutationId: null,
  };

  async function renderPanel({
    cwd = props.cwd,
    onSelectedFilesChange,
  }: {
    readonly cwd?: string;
    readonly onSelectedFilesChange?: (paths: readonly string[]) => void;
  } = {}) {
    const selection = onSelectedFilesChange ? { onSelectedFilesChange } : {};
    const container = document.createElement("div");
    // The tree virtualizes its rows, so it needs a real viewport to render any.
    container.style.cssText = "display: flex; flex-direction: column; width: 320px; height: 480px;";
    await using stack = new AsyncDisposableStack();
    const screen = stack.use(
      await render(<FileBrowserPanel {...props} {...selection} cwd={cwd} />, { container }),
    );
    const rerender = (selectedPath: string | null = null) =>
      screen.rerender(
        <FileBrowserPanel {...props} selectedPath={selectedPath} {...selection} cwd={cwd} />,
      );
    function searchInput() {
      const input = container!.querySelector<HTMLInputElement>('input[role="searchbox"]');
      expect(input).not.toBeNull();
      return input!;
    }

    async function search(value: string) {
      const input = searchInput();
      // React tracks the last value it saw on the element, so set it through the native setter.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      await act(async () => {
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }

    function visiblePaths() {
      const tree = container!.querySelector("file-tree-container");
      if (!tree || getComputedStyle(tree).visibility === "hidden") return [];
      return [...tree.shadowRoot!.querySelectorAll("[data-item-path]")].map((row) =>
        row.getAttribute("data-item-path"),
      );
    }

    function hasMessage(message: string) {
      return [...container!.querySelectorAll("div")].some(
        (node) => node.childNodes.length === 1 && node.textContent === message,
      );
    }

    const environment = stack.move();
    return {
      container,
      searchInput,
      search,
      visiblePaths,
      hasMessage,
      rerender,
      [Symbol.asyncDispose]: () => environment.disposeAsync(),
    };
  }
  function setup() {
    files.directories = {
      "": [entry("src", "directory"), entry("package.json")],
      src: [entry("src/app.ts")],
    };
    files.listDirectory.mockReset();
    files.listDirectory.mockImplementation(
      async ({ input }: { input: ProjectListDirectoryInput }) =>
        AsyncResult.success({
          entries: files.directories[input.relativeDirectory] ?? [],
          complete: true,
        }),
    );
    files.searchEntries = [];
    files.searchPending = false;
    files.searchError = null;
    files.refresh.mockReset();
    props.onOpenFile.mockReset();
  }

  it("dragging a file row carries a composer mention without opening it, and dragend restores the selection", async () => {
    setup();
    files.directories = { "": [entry("README.md"), entry("LICENSE")] };
    await using screen = await renderPanel();
    await expect.poll(screen.visiblePaths).toContain("README.md");
    const row = screen.container
      .querySelector("file-tree-container")!
      .shadowRoot!.querySelector<HTMLElement>('[data-item-path="README.md"]')!;
    const selectedRow = treeRow(screen.container, "LICENSE")!;
    selectedRow.click();
    await expect.poll(() => selectedRow.getAttribute("aria-selected")).toBe("true");
    await screen.rerender("LICENSE");
    props.onOpenFile.mockClear();

    const dataTransfer = new DataTransfer();
    row.dispatchEvent(
      new DragEvent("dragstart", { bubbles: true, cancelable: true, composed: true, dataTransfer }),
    );
    // The tree selects the row the drag picked up; mid-drag that must not open it.
    await vi.waitFor(() => expect(row.getAttribute("aria-selected")).toBe("true"));

    expect(dataTransfer.getData(COMPOSER_MENTION_DRAG_TYPE)).toContain("README.md");
    expect(props.onOpenFile).not.toHaveBeenCalled();

    await screen.rerender("LICENSE");
    row.dispatchEvent(new DragEvent("dragend", { bubbles: true, composed: true, dataTransfer }));
    await vi.waitFor(() => expect(row.getAttribute("aria-selected")).not.toBe("true"));
    expect(selectedRow.getAttribute("aria-selected")).toBe("true");
    expect(props.onOpenFile).not.toHaveBeenCalled();

    row.click();
    await expect.poll(() => props.onOpenFile.mock.calls.length).toBe(1);

    // The selection stays put, so reopening the selected file must not depend on a selection change.
    row.click();
    await expect.poll(() => props.onOpenFile.mock.calls.length).toBe(2);
  });

  function treeRow(container: HTMLElement, path: string) {
    return (
      container
        .querySelector("file-tree-container")
        ?.shadowRoot?.querySelector<HTMLElement>(`[data-item-path="${path}"]`) ?? null
    );
  }

  it("opens and mentions a file under a folder literally named ~ as a workspace-relative path", async () => {
    setup();
    files.directories = { "": [entry("~", "directory")], "~": [entry("~/notes.txt")] };
    const insertTextAtEnd = vi.fn(() => true);
    composer.current = { insertTextAtEnd };
    files.localApi = { contextMenu: { show: async () => "add-to-chat" } };
    using _composer = {
      [Symbol.dispose]() {
        composer.current = null;
        files.localApi = undefined;
      },
    };
    await using screen = await renderPanel({ cwd: "/repo-tilde" });
    await expect.poll(screen.visiblePaths).toContain("~/");
    files.searchEntries = [{ path: "~/notes.txt", kind: "file" }];
    await screen.search("notes");
    await vi.waitFor(() => expect(treeRow(screen.container, "~/notes.txt")).not.toBeNull());
    const row = treeRow(screen.container, "~/notes.txt")!;
    row.click();
    await vi.waitFor(() =>
      expect(props.onOpenFile).toHaveBeenCalledWith("./~/notes.txt", "preview"),
    );

    openContextMenu(row);
    await vi.waitFor(() =>
      expect(insertTextAtEnd).toHaveBeenCalledWith("[notes.txt](./~/notes.txt) ", {
        ensureLeadingBoundary: true,
      }),
    );

    const dataTransfer = new DataTransfer();
    row.dispatchEvent(
      new DragEvent("dragstart", { bubbles: true, cancelable: true, composed: true, dataTransfer }),
    );
    expect(dataTransfer.getData(COMPOSER_MENTION_DRAG_TYPE)).toBe("[notes.txt](./~/notes.txt)");

    // The tree cancels drags during a search, so no dragend follows; clicks must still open files.
    props.onOpenFile.mockClear();
    row.click();
    await vi.waitFor(() =>
      expect(props.onOpenFile).toHaveBeenCalledWith("./~/notes.txt", "preview"),
    );
  });

  it("Cmd/Ctrl+F focuses the file search on a non-Latin keyboard layout", async () => {
    setup();
    await using screen = await renderPanel({ cwd: "/repo-find-shortcut-layout" });
    await expect.poll(screen.visiblePaths).toContain("package.json");
    const tree = screen.container.querySelector<HTMLElement>("file-tree-container")!;

    const isMac = isMacPlatform(navigator.platform);
    // A Russian layout's physical F key reports "а".
    tree.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "а",
        code: "KeyF",
        metaKey: isMac,
        ctrlKey: !isMac,
        bubbles: true,
        cancelable: true,
      }),
    );

    await expect.poll(() => document.activeElement).toBe(screen.searchInput());
  });

  it("downloads a file under a folder literally named ~ as a workspace-relative path", async () => {
    setup();
    files.directories = {
      "": [entry("~", "directory"), entry("README.md")],
      "~": [entry("~/notes.txt")],
    };
    downloadFile.mockClear();
    files.localApi = { contextMenu: { show: async () => "download" } };
    try {
      await using screen = await renderPanel({ cwd: "/repo-tilde" });
      await expect.poll(screen.visiblePaths).toContain("README.md");
      files.searchEntries = [{ path: "~/notes.txt", kind: "file" }];
      await screen.search("notes");
      await vi.waitFor(() => expect(treeRow(screen.container, "~/notes.txt")).not.toBeNull());
      openContextMenu(treeRow(screen.container, "~/notes.txt")!);
      await vi.waitFor(() =>
        expect(downloadFile).toHaveBeenCalledWith("/repo-tilde", ["./~/notes.txt"]),
      );

      files.searchEntries = [{ path: "README.md", kind: "file" }];
      await screen.search("README");
      await vi.waitFor(() => expect(treeRow(screen.container, "README.md")).not.toBeNull());
      openContextMenu(treeRow(screen.container, "README.md")!);
      await vi.waitFor(() =>
        expect(downloadFile).toHaveBeenCalledWith("/repo-tilde", ["README.md"]),
      );
    } finally {
      files.localApi = undefined;
    }
  });

  // SCIENT-FORK:START — exercise the upstream search case through Scient’s lazy workspace tree.
  it("lists a folder opened during search, with its unlisted ancestors and only child", async () => {
    setup();
    files.directories = {
      "": [entry("packages", "directory")],
      packages: [entry("packages/app", "directory")],
      "packages/app": [entry("packages/app/dist", "directory")],
      "packages/app/dist": [entry("packages/app/dist/assets", "directory")],
      "packages/app/dist/assets": [],
    };
    // Only directory listings carry Git status. The path index does not.
    using _list = vi.spyOn(projectEnvironment, "listEntries").mockImplementation(({ input }) => {
      const entries = (files.directories[input.directoryPath ?? ""] ?? []).map(
        ({ relativePath: path }) => ({
          path,
          kind: "directory" as const,
          ignored: path.startsWith("packages/app/dist"),
        }),
      );
      return Atom.make(AsyncResult.success({ entries, truncated: false }));
    });
    await using screen = await renderPanel({ cwd: "/repo-open-in-search" });
    files.searchEntries = [{ path: "packages/app/dist", kind: "directory" }];
    await screen.search("dist");
    const folder = "packages/app/dist/";
    const listed = () =>
      files.listDirectory.mock.calls.map(([{ input }]) => input.relativeDirectory);
    await vi.waitFor(() => expect(treeRow(screen.container, folder)?.ariaExpanded).toBe("true"));
    treeRow(screen.container, folder)!.click();
    await vi.waitFor(() => expect(treeRow(screen.container, folder)?.ariaExpanded).toBe("false"));
    expect(listed()).not.toContain("packages/app/dist");
    treeRow(screen.container, folder)!.click();
    await vi.waitFor(() =>
      expect(listed()).toEqual(
        expect.arrayContaining(["packages", "packages/app", "packages/app/dist"]),
      ),
    );
    await vi.waitFor(() => expect(listed()).toContain("packages/app/dist/assets"));
    expect(screen.searchInput().value).toBe("dist");
  });
  // SCIENT-FORK:END

  const LARGE_FOLDER_SIZE = 50_000;
  // Out of sort order, because inserting in order hides the cost of each insert.
  const largeFolder = () =>
    Array.from({ length: LARGE_FOLDER_SIZE }, (_, index) =>
      entry(`big/f${String((index * 7_919) % LARGE_FOLDER_SIZE).padStart(5, "0")}.txt`),
    );
  it("keeps an open search accurate when a very large folder listing arrives", async () => {
    setup();
    files.directories[""] = [entry("big", "directory"), ...files.directories[""]!];
    files.directories.big = largeFolder();
    await using screen = await renderPanel({ cwd: "/large-folder-search" });
    await expect.poll(screen.visiblePaths).toContain("big/");
    files.searchEntries = [{ path: "big/f49999.txt", kind: "file" }];
    await screen.search("f49999");
    await expect.poll(screen.visiblePaths).toEqual(["big/", "big/f49999.txt"]);
    expect(screen.searchInput().value).toBe("f49999");
    await screen.search("");
    await expect.poll(screen.visiblePaths).toEqual(["big/", "src/", "package.json"]);
  });

  it("reports and downloads all selected files while skipping directories", async () => {
    setup();
    files.directories = {
      "": [entry("src", "directory"), entry("a.txt"), entry("b.txt"), entry("c.txt")],
    };
    files.localApi = { contextMenu: { show: async () => "download" } };
    using _choice = {
      [Symbol.dispose]: () => {
        files.localApi = undefined;
      },
    };
    downloadFile.mockClear();
    const onSelectedFilesChange = vi.fn();
    {
      await using screen = await renderPanel({ cwd: "/repo-multi", onSelectedFilesChange });
      const findTreeRow = (path: string) => treeRow(screen.container, path);
      await vi.waitFor(() => expect(findTreeRow("c.txt")).not.toBeNull());
      const isMac = isMacPlatform(navigator.platform);
      const mod = isMac ? { metaKey: true } : { ctrlKey: true };
      const rowA = findTreeRow("a.txt")!;
      const rowB = findTreeRow("b.txt")!;
      const rowC = findTreeRow("c.txt")!;
      const rowSrc = findTreeRow("src/")!;

      rowA.click();
      rowB.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true, ...mod }));
      rowSrc.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true, ...mod }));
      await vi.waitFor(() =>
        expect(onSelectedFilesChange).toHaveBeenLastCalledWith(["a.txt", "b.txt"]),
      );

      openContextMenu(rowA);
      await vi.waitFor(() =>
        expect(downloadFile).toHaveBeenCalledWith("/repo-multi", ["a.txt", "b.txt"]),
      );

      // Right-clicking an unselected row downloads only that row.
      downloadFile.mockClear();
      openContextMenu(rowC);
      await vi.waitFor(() => expect(downloadFile).toHaveBeenCalledWith("/repo-multi", ["c.txt"]));
    }
    expect(onSelectedFilesChange).toHaveBeenLastCalledWith([]);
  });
});
// SCIENT-FORK:END
