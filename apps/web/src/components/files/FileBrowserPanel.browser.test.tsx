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
import { page, userEvent } from "vite-plus/test/browser";
import { COMPOSER_MENTION_DRAG_TYPE } from "~/components/chat/composerMentionDrag";
import { RightPanelSheet } from "~/components/RightPanelSheet";
import { dismissContextMenu, showContextMenuFallback } from "~/contextMenuFallback";
import { act, render } from "../../../test/render";

import FileBrowserPanel from "./FileBrowserPanel";
import { refreshProjectFiles } from "./projectFilesQueryState";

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
// SCIENT-FORK:START — the file actions reach modules that read the theme's other exports
vi.mock("~/hooks/useTheme", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/hooks/useTheme")>()),
  useTheme: () => ({ resolvedTheme: "dark" }),
}));
// SCIENT-FORK:END
vi.mock("~/hooks/useWorkspaceMutationRefresh", () => ({ useWorkspaceMutationRefresh: vi.fn() }));
vi.mock("~/composerHandleContext", () => ({ useComposerHandleContext: () => null }));
vi.mock("~/fileContextMenu", () => ({
  useFileContextMenu: () => ({ buildItems: () => [], activate: () => Promise.resolve() }),
}));
vi.mock("~/localApi", () => ({ readLocalApi: () => files.localApi }));
vi.mock("~/components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));
// SCIENT-FORK:START — Overleaf links of the workspace, for the Connect dialog and the marks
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
// SCIENT-FORK:END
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

describe("Files panel search", () => {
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

  it("catches up with changes made in other apps on coming back to the window", async () => {
    setup();
    await using screen = await renderPanel();
    await expect.poll(screen.visiblePaths).toEqual(["src/", "package.json"]);
    files.directories[""]!.push(entry("from-elsewhere.tex"));
    window.dispatchEvent(new Event("focus"));
    await act(async () => undefined);
    expect(screen.visiblePaths()).not.toContain("from-elsewhere.tex");
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    await expect.poll(screen.visiblePaths).toContain("from-elsewhere.tex");
  });

  it("shows no matching files instead of the full tree when a filename is absent", async () => {
    setup();
    await using screen = await renderPanel();
    const { searchInput, search, visiblePaths, hasMessage } = screen;
    expect(visiblePaths()).toEqual(["src/", "package.json"]);

    await search(".env.local");
    await expect.poll(visiblePaths).toEqual([]);
    expect(hasMessage(`No files or folders match “${searchInput().value.trim()}”.`)).toBe(true);

    await search("package");
    await expect.poll(visiblePaths).toEqual(["package.json"]);
    expect(hasMessage(`No files or folders match “${searchInput().value.trim()}”.`)).toBe(false);

    await search("");
    await expect.poll(visiblePaths).toEqual(["src/", "package.json"]);
  });

  it("waits for remote matches without showing unrelated files or a premature empty result", async () => {
    setup();
    files.directories[""]!.push(entry("config", "directory"));
    await using screen = await renderPanel();
    const { searchInput, search, visiblePaths, hasMessage } = screen;
    files.searchPending = true;
    await search("settings.ts");
    await expect.poll(visiblePaths).toEqual([]);
    expect(hasMessage("Searching…")).toBe(true);
    expect(hasMessage(`No files or folders match “${searchInput().value.trim()}”.`)).toBe(false);

    files.directories.config = [entry("config/settings.ts")];
    files.searchEntries = [{ path: "config/settings.ts", kind: "file" }];
    files.searchPending = false;
    await screen.rerender();
    await expect.poll(visiblePaths).toEqual(["config/", "config/settings.ts"]);
    expect(hasMessage(`No files or folders match “${searchInput().value.trim()}”.`)).toBe(false);
  });

  it("does not report an empty result when the search failed", async () => {
    setup();
    await using screen = await renderPanel();
    const { container, searchInput, search, visiblePaths, hasMessage } = screen;
    files.searchError = "Workspace search failed.";
    await search("missing-file");
    await expect.poll(visiblePaths).toEqual([]);
    expect(hasMessage(`No files or folders match “${searchInput().value.trim()}”.`)).toBe(false);
    expect(container!.textContent).toContain("Couldn’t search unopened folders.");
  });

  describe("a very large folder", () => {
    const LARGE_FOLDER_SIZE = 50_000;
    // Out of sort order, because inserting in order hides the cost of each insert.
    const largeFolder = () =>
      Array.from({ length: LARGE_FOLDER_SIZE }, (_, index) =>
        entry(`big/f${String((index * 7_919) % LARGE_FOLDER_SIZE).padStart(5, "0")}.txt`),
      );
    it("keeps an open search accurate when the folder's listing arrives", async () => {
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

  it.each(["a folder listing", "coming back to the window"] as const)(
    "keeps naming a new file while %s refreshes the tree",
    async (refresh) => {
      setup();
      files.localApi = { contextMenu: { show: showContextMenuFallback } };
      const cwd = `/naming-${refresh.replaceAll(" ", "-")}`;
      await using screen = await renderPanel({ cwd });
      using _menu = {
        [Symbol.dispose]: () => {
          dismissContextMenu();
          files.localApi = undefined;
        },
      };
      await expect.poll(screen.visiblePaths).toEqual(["src/", "package.json"]);
      const tree = () => screen.container.querySelector("file-tree-container")!.shadowRoot!;
      tree()
        .querySelector<HTMLElement>('[data-item-path="src/"]')!
        .dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            composed: true,
            button: 2,
          }),
        );
      const newFile = page.getByRole("menuitem", { name: "New File", exact: true });
      await expect.element(newFile).toBeVisible();
      await userEvent.click(newFile);
      const field = () => tree().querySelector("input");
      await expect.poll(() => field() !== null && tree().activeElement === field()).toBe(true);
      await userEvent.keyboard("draft");
      expect(field()!.value).toBe("draft");
      const listings = files.listDirectory.mock.calls.length;
      // Another app adds a file meanwhile, so the listing changes the tree.
      files.directories["src"]!.push(entry("src/from-elsewhere.tex"));
      if (refresh === "a folder listing") {
        await act(() => refreshProjectFiles(props.environmentId, cwd));
      } else {
        window.dispatchEvent(new Event("blur"));
        window.dispatchEvent(new Event("focus"));
      }
      await expect.poll(() => files.listDirectory.mock.calls.length).toBeGreaterThan(listings);
      await expect.poll(screen.visiblePaths).toContain("src/from-elsewhere.tex");
      const changes = () =>
        files.listDirectory.mock.calls.flatMap(([request]) =>
          "change" in request.input ? [request.input.change] : [],
        );
      expect(changes()).toEqual([]);
      expect(field()?.value).toBe("draft");
      expect(tree().activeElement).toBe(field());
      await userEvent.keyboard("{Enter}");
      await expect
        .poll(changes)
        .toEqual([expect.objectContaining({ _tag: "create-file", relativePath: "src/draft" })]);
    },
  );

  it("offers Open preview for markdown files and opens them rendered", async () => {
    // SCIENT-FORK:START — Scient's lazy tree lists each folder through the mocked command, its
    // menu shows through the mocked local API, and it files Copy mention under Copy.
    setup();
    files.directories = { "": [entry("src", "directory"), entry("README.md")], src: [] };
    files.localApi = { contextMenu: { show: showContextMenuFallback } };
    const onOpenFilePreview = vi.fn();
    const container = document.createElement("div");
    // The tree virtualizes its rows, so it needs a real viewport to render any.
    container.style.cssText = "display: flex; flex-direction: column; width: 320px; height: 480px;";
    await using screen = await render(
      <FileBrowserPanel {...props} cwd="/open-preview" onOpenFilePreview={onOpenFilePreview} />,
      { container },
    );
    const findTreeRow = (path: string) =>
      screen.container
        .querySelector("file-tree-container")
        ?.shadowRoot?.querySelector<HTMLElement>(`[data-item-path="${path}"]`) ?? null;
    using _menu = {
      [Symbol.dispose]: () => {
        dismissContextMenu();
        files.localApi = undefined;
      },
    };
    // SCIENT-FORK:END
    await vi.waitFor(() => expect(findTreeRow("README.md")).not.toBeNull());
    const action = page.getByRole("menuitem", { name: "Open preview", exact: true });

    findTreeRow("src/")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, composed: true, button: 2 }),
    );
    // SCIENT-FORK:START — Add to chat is on every row's menu.
    await expect
      .element(page.getByRole("menuitem", { name: "Add to chat", exact: true }))
      .toBeVisible();
    // SCIENT-FORK:END
    await expect.element(action).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    findTreeRow("README.md")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, composed: true, button: 2 }),
    );
    await userEvent.click(action);
    expect(onOpenFilePreview).toHaveBeenCalledWith("README.md");
  });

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

  it("Escape in the file search clears it without closing the panel sheet", async () => {
    setup();
    const onCloseSheet = vi.fn();
    await using _screen = await render(
      <RightPanelSheet animationDurationMs={0} open onClose={onCloseSheet}>
        <FileBrowserPanel {...props} />
      </RightPanelSheet>,
    );
    const search = page.getByRole("searchbox", { name: "Search Test project files" });
    await userEvent.fill(search, "read");
    for (const composition of [
      { key: "Escape", isComposing: true, keyCode: 27 },
      { key: "Escape", isComposing: false, keyCode: 229 },
    ]) {
      // Safari ends the composition just before the Escape keydown.
      await act(() => {
        search.element().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
        search
          .element()
          .dispatchEvent(new KeyboardEvent("keydown", { ...composition, bubbles: true }));
      });
      await expect.element(search).toHaveValue("read");
    }
    expect(search.element().getAttribute("type")).toBe("text");

    await userEvent.keyboard("{Escape}");
    await expect.element(search).toHaveValue("");
    await expect.element(search).toHaveFocus();
    await act(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", repeat: true, bubbles: true }),
      );
    });
    expect(onCloseSheet).not.toHaveBeenCalled();

    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(onCloseSheet).toHaveBeenCalledOnce());
  });
});
