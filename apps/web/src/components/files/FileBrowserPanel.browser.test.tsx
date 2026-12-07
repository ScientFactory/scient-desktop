// SCIENT-FORK:START — Scient's Files panel lists each folder lazily through a command and has no
// useDirectoryEntries hook, so upstream's harness cannot mock it; its two cases run on this harness.
import "~/index.css";

import {
  EnvironmentId,
  type ProjectDirectoryEntry,
  type ProjectEntry,
  type ProjectListDirectoryInput,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { COMPOSER_MENTION_DRAG_TYPE } from "~/components/chat/composerMentionDrag";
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
vi.mock("~/composerHandleContext", () => ({ useComposerHandleContext: () => null }));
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

  async function renderPanel({ cwd = props.cwd }: { readonly cwd?: string } = {}) {
    const container = document.createElement("div");
    // The tree virtualizes its rows, so it needs a real viewport to render any.
    container.style.cssText = "display: flex; flex-direction: column; width: 320px; height: 480px;";
    await using stack = new AsyncDisposableStack();
    const screen = stack.use(
      await render(<FileBrowserPanel {...props} cwd={cwd} />, { container }),
    );
    const rerender = () => screen.rerender(<FileBrowserPanel {...props} cwd={cwd} />);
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

  it("dragging a file row carries a composer mention without opening it, and dragend releases it", async () => {
    setup();
    files.directories = { "": [entry("README.md")] };
    await using screen = await renderPanel();
    await expect.poll(screen.visiblePaths).toEqual(["README.md"]);
    const row = screen.container
      .querySelector("file-tree-container")!
      .shadowRoot!.querySelector<HTMLElement>('[data-item-path="README.md"]')!;

    const dataTransfer = new DataTransfer();
    row.dispatchEvent(
      new DragEvent("dragstart", { bubbles: true, cancelable: true, composed: true, dataTransfer }),
    );
    // The tree selects the row the drag picked up; mid-drag that must not open it.
    row.click();
    await expect.poll(() => row.getAttribute("aria-selected")).toBe("true");

    expect(dataTransfer.getData(COMPOSER_MENTION_DRAG_TYPE)).toContain("README.md");
    expect(props.onOpenFile).not.toHaveBeenCalled();

    row.dispatchEvent(new DragEvent("dragend", { bubbles: true, composed: true, dataTransfer }));
    await expect.poll(() => row.getAttribute("aria-selected")).not.toBe("true");

    row.click();
    await expect.poll(() => props.onOpenFile.mock.calls.length).toBe(1);

    // The selection stays put, so reopening the selected file must not depend on a selection change.
    row.click();
    await expect.poll(() => props.onOpenFile.mock.calls.length).toBe(2);
  });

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
});
// SCIENT-FORK:END
