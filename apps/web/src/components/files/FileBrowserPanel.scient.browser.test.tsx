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

vi.mock("~/scient/files/changeEntriesCommand", async () => {
  const { Atom } = await import("effect/reactivity");
  const granted = Atom.make(true);
  return { changeEntriesCommand: { permissionAtom: () => granted } };
});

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

describe("Files panel refresh", () => {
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

  it("offers candidates, marks a nested folder, then removes only its designation", async () => {
    setup();
    files.localApi = { contextMenu: { show: showContextMenuFallback } };
    using _menu = {
      [Symbol.dispose]: () => {
        dismissContextMenu();
        files.localApi = undefined;
      },
    };
    files.directories = {
      "": [entry("life", "directory")],
      life: [entry("life/_inbox", "directory")],
    };
    let path: string | null = null;
    const actions: string[] = [];
    files.listDirectory.mockImplementation(async ({ input }) => {
      const change = input.change;
      if (change) {
        actions.push(change.action);
        if (change.action === "assign") path = change.folder;
        if (change.action === "remove") path = null;
        return AsyncResult.success({
          entries: [],
          inbox: { path, count: 2, suggestions: ["life/_inbox"] },
        });
      }
      return AsyncResult.success({
        entries: files.directories[input.relativeDirectory] ?? [],
        complete: true,
        ...(input.relativeDirectory === "" ? { inbox: { path, count: 2 } } : {}),
      });
    });
    await using screen = await renderPanel();
    await expect.poll(screen.visiblePaths).toContain("life/");
    const tree = () => screen.container.querySelector("file-tree-container")!.shadowRoot!;
    const row = (folder: string) =>
      tree().querySelector<HTMLElement>(`[data-item-path="${folder}/"]`)!;
    await userEvent.click(page.getByRole("button", { name: "Files menu" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Add Inbox" }));
    const useFolder = page.getByRole("button", { name: "Use life/_inbox" });
    await expect.element(useFolder).toBeVisible();
    expect(actions).toEqual(["inspect"]);
    await userEvent.click(useFolder);
    await expect.poll(() => path).toBe("life/_inbox");
    await userEvent.click(row("life"));
    await expect.poll(screen.visiblePaths).toContain("life/_inbox/");
    const badge = () =>
      row("life/_inbox")?.querySelector('[data-item-section="decoration"]')?.textContent;
    await expect.poll(badge).toBe("_inbox2");
    const menu = () =>
      row("life/_inbox").dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 2,
          clientX: 85,
          clientY: 80,
        }),
      );
    menu();
    await userEvent.click(page.getByRole("menuitem", { name: "Remove Inbox designation" }));
    await expect.poll(() => actions.at(-1)).toBe("remove");
    await expect.poll(badge).not.toBe("_inbox2");
    menu();
    await userEvent.click(page.getByRole("menuitem", { name: "Use as Inbox" }));
    await expect.poll(badge).toBe("_inbox2");
    expect(actions).toEqual(["inspect", "assign", "remove", "assign"]);
  });

  it("keeps the real Inbox path and updates the badge without expanding the folder", async () => {
    setup();
    const inbox = entry("Inbox - Spring", "directory");
    files.directories[""] = [{ ...inbox, inboxCount: 3 }];
    await using screen = await renderPanel();
    await expect.poll(screen.visiblePaths).toEqual(["Inbox - Spring/"]);
    const decorationRow = () =>
      screen.container
        .querySelector("file-tree-container")!
        .shadowRoot!.querySelector(
          '[data-item-path="Inbox - Spring/"] [data-item-section="decoration"]',
        );
    const decoration = () => decorationRow()?.textContent;
    const labelLeft = () =>
      decorationRow()!.querySelector("span > span")!.getBoundingClientRect().left;
    await expect.poll(decoration).toBe("Inbox3");
    const initialLeft = labelLeft();
    files.directories[""] = [{ ...inbox, inboxCount: 0 }];
    await act(() => refreshProjectFiles(props.environmentId, props.cwd));
    await expect.poll(decoration).toBe("Inbox");
    expect(labelLeft()).toBeCloseTo(initialLeft, 0);
    // A current server also reports the designated folder in the root listing.
    files.listDirectory.mockResolvedValue(
      AsyncResult.success({
        entries: [{ ...inbox, inboxCount: 2 }],
        complete: true,
        inbox: { path: inbox.relativePath, count: 2 },
      }),
    );
    await act(() => refreshProjectFiles(props.environmentId, props.cwd));
    await expect.poll(decoration).toBe("Inbox2");
    expect(
      files.listDirectory.mock.calls.every(([request]) => request.input.relativeDirectory === ""),
    ).toBe(true);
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
});
