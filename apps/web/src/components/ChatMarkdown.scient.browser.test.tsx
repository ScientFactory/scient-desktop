import { EnvironmentFilePath } from "@t3tools/contracts/fileOpening";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AssetCreateUrlResult, AssetResource } from "@t3tools/contracts/assets";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { OpenPreviewMutation } from "../browser/openFileInPreview";
import { getBrowserDefaults, type BrowserDefaults } from "../browser/browserDefaults";
import { assetEnvironment } from "../state/assets";
import { previewEnvironment } from "../state/preview";
import { shellEnvironment } from "../state/shell";
import { clearThreadPreviewState } from "../previewStateStore";
import {
  readHtmlPdfRelation,
  useHtmlPdfSourceStore,
} from "../scient/documentExport/htmlPdfSourceStore";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";

import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import "../index.css";
import { readLocalApi } from "../localApi";
import { SharedTooltipProvider } from "./ui/shared-tooltip";
import { toastManager } from "./ui/toast";

import { filesystemEnvironment } from "../state/filesystem";
import { projectEnvironment } from "../state/projects";
import { environmentFileLinkResolution } from "../scient/fileOpening/environmentFileState";
import {
  hostRightPanel,
  selectSelectedRightPanelSurface,
  useRightPanelStore,
} from "../rightPanelStore";

const { workspaceSearch, filesystemMetadata, resolveFileLink } = vi.hoisted(() => ({
  workspaceSearch: vi.fn(),
  filesystemMetadata: vi.fn(),
  resolveFileLink: vi.fn(),
}));
const htmlOpening = vi.hoisted(() => ({
  enabled: false,
  mint: vi.fn<
    (target: {
      environmentId: EnvironmentId;
      input: { resource: AssetResource };
    }) => Promise<AtomCommandResult<AssetCreateUrlResult, unknown>>
  >(),
  open: vi.fn<OpenPreviewMutation>(),
  editor: vi.fn(),
  defaults: vi.fn<() => Promise<BrowserDefaults>>(),
}));
vi.mock(import("../state/use-atom-command"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAtomCommand: ((command: unknown, options: Parameters<typeof actual.useAtomCommand>[1]) =>
      htmlOpening.enabled && command === previewEnvironment.open
        ? htmlOpening.open
        : htmlOpening.enabled && command === shellEnvironment.openInEditor
          ? htmlOpening.editor
          : actual.useAtomCommand(
              command as Parameters<typeof actual.useAtomCommand>[0],
              options,
            )) as typeof actual.useAtomCommand,
  };
});
vi.mock(import("../browser/previewRuntime"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    isPreviewAvailableFor: (id) => htmlOpening.enabled || actual.isPreviewAvailableFor(id),
    previewRuntimeFor: (id) => (htmlOpening.enabled ? "server" : actual.previewRuntimeFor(id)),
  };
});
// File links read preview availability through the runtime check and the environment's
// server-browser capability together.
vi.mock(import("../previewStateStore"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    isPreviewSupportedInRuntime: () => htmlOpening.enabled || actual.isPreviewSupportedInRuntime(),
  };
});
vi.mock(import("../browser/browserDefaults"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    resolveBrowserDefaults: () =>
      htmlOpening.enabled ? htmlOpening.defaults() : actual.resolveBrowserDefaults(),
  };
});
vi.mock(import("../state/use-atom-query-runner"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAtomQueryRunner: ((family: unknown, options: never) =>
      family === filesystemEnvironment.getMetadata
        ? filesystemMetadata
        : family === projectEnvironment.searchEntries
          ? workspaceSearch
          : family === environmentFileLinkResolution
            ? resolveFileLink
            : htmlOpening.enabled && family === assetEnvironment.createUrl
              ? htmlOpening.mint
              : actual.useAtomQueryRunner(family as never, options)) as never,
  };
});

// Atoms derived from the server config run in the real registry over a missing config.
vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const noConfig = Atom.make(null);
  return {
    ...actual,
    serverEnvironment: { ...actual.serverEnvironment, configValueAtom: (() => noConfig) as never },
  };
});
// A standard client session, so environment-owned file links can open.
vi.mock(import("../state/session"), async (original) => {
  const actual = await original();
  const { AuthStandardClientScopes } = await import("@t3tools/contracts/auth");
  const granted = new Set<string>(AuthStandardClientScopes);
  const hasScope = (environmentId: unknown, scope: string) =>
    environmentId !== null && granted.has(scope);
  return {
    ...actual,
    useEnvironmentScope: hasScope as never,
    readEnvironmentScope: hasScope as never,
    readPreparedConnection: ((id) =>
      htmlOpening.enabled
        ? { httpBaseUrl: "https://file-host.test" }
        : actual.readPreparedConnection(id)) as typeof actual.readPreparedConnection,
    usePreparedConnection: ((id) =>
      htmlOpening.enabled
        ? { _tag: "Some", value: { httpBaseUrl: "https://file-host.test" } }
        : actual.usePreparedConnection(id)) as typeof actual.usePreparedConnection,
  };
});
const threadWorktrees = vi.hoisted(() => new Map<string, string>());
vi.mock(import("../state/entities"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    readThreadShell: ((ref: { threadId: string }) => {
      const worktreePath = threadWorktrees.get(ref.threadId);
      return worktreePath === undefined ? actual.readThreadShell(ref as never) : { worktreePath };
    }) as never,
  };
});
vi.mock(import("../remoteOpen"), async (original) => ({
  ...(await original()),
  useRemoteOpenResolution: () => ({ state: { mode: "local-exec" }, isResolved: true }) as never,
}));
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
function setMathRenderingEnabled(mathRenderingEnabled: boolean) {
  __setClientSettingsForTests({ ...getClientSettings(), mathRenderingEnabled });
}

import ChatMarkdown from "./ChatMarkdown";
import { MarkdownFindContext } from "./chat/markdownFindContext";
import { collectThreadFindRanges, useThreadFindHighlights } from "./chat/threadFindHighlights";
import { getLink } from "../scient/links/linkData";

function setup() {
  setMathRenderingEnabled(false);
  htmlOpening.enabled = false;
  htmlOpening.mint
    .mockReset()
    .mockResolvedValue(
      AsyncResult.success({ relativeUrl: "/api/assets/authorized.html", expiresAt: 1 }),
    );
  htmlOpening.open.mockReset().mockImplementation(async ({ input }) =>
    AsyncResult.success({
      threadId: input.threadId,
      tabId: "authorized-html",
      navStatus: { _tag: "Idle" },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-10-01T00:00:00.000Z",
    }),
  );
  htmlOpening.defaults.mockReset().mockResolvedValue(getBrowserDefaults());
  htmlOpening.editor.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  threadWorktrees.clear();
  workspaceSearch.mockReset().mockResolvedValue(AsyncResult.success({ entries: [] }));
  filesystemMetadata.mockReset().mockResolvedValue(AsyncResult.success({ entries: [null] }));
  resolveFileLink
    .mockReset()
    .mockImplementation((target: { input: { path: string } }) =>
      Promise.resolve(AsyncResult.success({ _tag: "literal", path: target.input.path })),
    );
}

function FindFormula({ container }: { container: HTMLElement }) {
  useThreadFindHighlights({
    container,
    query: "alpha",
    activeRowId: "reply",
    activeOccurrence: 1,
    navigationId: 1,
    onActiveRange: () => {},
  });
  return null;
}

it("tints each matched formula once and shows the selected formula's source", async () => {
  setup();
  const markdown = "The angle $\\alpha$ is repeated.\n\n$$\n\\alpha + x\n$$";
  const reply = (searching: boolean) => (
    <div data-thread-find-highlights="" data-timeline-row-id="reply">
      <div data-thread-find-text="">
        <MarkdownFindContext value={searching}>
          <ChatMarkdown cwd={undefined} text={markdown} />
        </MarkdownFindContext>
      </div>
    </div>
  );
  await using screen = await render(reply(true));
  await vi.waitFor(() =>
    expect(screen.container.querySelectorAll("span[data-markdown-math]")).toHaveLength(2),
  );
  expect(collectThreadFindRanges(screen.container, "alpha")).toHaveLength(2);
  await using highlights = await render(<FindFormula container={screen.container} />);
  const [inline, display] = screen.container.querySelectorAll<HTMLElement>("[data-markdown-math]");
  await vi.waitFor(() => expect(display?.dataset.threadFindMatch).toBe("active"));
  expect(inline?.dataset.threadFindMatch).toBe("match");
  expect(getComputedStyle(display!, "::after").content).toContain("alpha");
  expect(getComputedStyle(inline!, "::after").content).toBe("none");
  await highlights.unmount();
  await screen.rerender(reply(false));
  expect(screen.container.querySelector("[data-thread-find-math]")).toBeNull();
});

it("keeps the fade off on recent remounts but does not retain every previously shown stream", async () => {
  // Exercise the byte budget without mounting thousands of rows.
  const suffix = "x".repeat(40_000);
  const reply = (index: number, text = "Answer") => (
    <ChatMarkdown
      key={index}
      cwd={undefined}
      text={text}
      streamingId={`remount-${index}-${suffix}`}
      isStreaming
    />
  );
  await using screen = await render(reply(0));
  const fading = () =>
    screen.container.querySelector(".chat-markdown")?.hasAttribute("data-streaming");
  expect(fading()).toBe(true);
  for (let i = 1; i <= 4; i++) await screen.rerender(reply(i));
  await screen.rerender(reply(3));
  expect(fading()).toBe(false);
  await screen.rerender(reply(3, "Answer continues"));
  expect(fading()).toBe(true);
  await screen.rerender(reply(0));
  expect(fading()).toBe(true);
});

function renderText(text: string, props: Partial<Parameters<typeof ChatMarkdown>[0]> = {}) {
  return render(<ChatMarkdown cwd="/tmp/project" text={text} {...props} />);
}

const fileOpeningThread = {
  environmentId: EnvironmentId.make("file-opening-environment"),
  threadId: ThreadId.make("file-opening-thread"),
};

function setupFileOpening() {
  const settings = getClientSettings();
  const panel = useRightPanelStore.getState();
  const sources = useHtmlPdfSourceStore.getState();
  setup();
  htmlOpening.enabled = true;
  return {
    [Symbol.dispose]() {
      htmlOpening.enabled = false;
      clearThreadPreviewState(fileOpeningThread);
      useHtmlPdfSourceStore.setState(sources, true);
      useRightPanelStore.setState(panel, true);
      __setClientSettingsForTests(settings);
    },
  };
}

function fileOpeningLink(container: HTMLElement, index = 0) {
  const link = container.querySelectorAll<HTMLAnchorElement>("a")[index];
  expect(link).toBeDefined();
  return link!;
}

function selectedFileOpeningSurface() {
  return selectSelectedRightPanelSurface(
    useRightPanelStore.getState().byThreadKey,
    fileOpeningThread,
  );
}

describe("ChatMarkdown environment-owned file opening", () => {
  it("opens host HTML through its owning authorized Browser path", async () => {
    const scenario = {
      href: "/outside/report.html",
      asked: "/outside/report.html",
      path: "/outside/report.html",
    };
    using _environment = setupFileOpening();
    const api = readLocalApi();
    if (!api) throw new Error("Local API unavailable");
    using external = vi.spyOn(api.shell, "openExternal").mockResolvedValue(undefined);
    resolveFileLink.mockResolvedValue(
      AsyncResult.success({
        _tag: "literal",
        path: EnvironmentFilePath.make(scenario.path),
      }),
    );
    using opened = vi.spyOn(useRightPanelStore.getState(), "openFile");
    using toast = vi.spyOn(toastManager, "add").mockReturnValue("file-opening-toast");
    await using screen = await renderText(`[Open](${scenario.href})`, {
      cwd: "/repo",
      threadRef: fileOpeningThread,
    });
    await act(() => fileOpeningLink(screen.container).click());

    expect(resolveFileLink).toHaveBeenCalledExactlyOnceWith({
      environmentId: fileOpeningThread.environmentId,
      input: { workspaceRoot: "/repo", path: scenario.asked, changedPaths: [] },
    });
    expect(htmlOpening.mint).toHaveBeenCalledExactlyOnceWith({
      environmentId: fileOpeningThread.environmentId,
      input: {
        resource: { _tag: "environment-file", path: scenario.path, access: "html-document" },
      },
    });
    expect(htmlOpening.open).toHaveBeenCalledExactlyOnceWith({
      environmentId: fileOpeningThread.environmentId,
      input: {
        threadId: fileOpeningThread.threadId,
        url: "https://file-host.test/api/assets/authorized.html",
        viewport: getBrowserDefaults().viewport,
        profileId: getBrowserDefaults().profileId,
        runtime: "server",
        zoomFactor: getBrowserDefaults().zoomFactor,
        colorScheme: getBrowserDefaults().appearance,
      },
    });
    expect(selectedFileOpeningSurface()).toMatchObject({
      kind: "preview",
      resourceId: "authorized-html",
    });
    expect(readHtmlPdfRelation(fileOpeningThread, "authorized-html")).toMatchObject({
      threadRef: fileOpeningThread,
      authorizedUrl: "https://file-host.test/api/assets/authorized.html",
      source: {
        _tag: "environment-html",
        environmentId: fileOpeningThread.environmentId,
        canonicalPath: scenario.path,
      },
    });
    expect(opened).not.toHaveBeenCalled();
    expect(external).not.toHaveBeenCalled();
    expect(htmlOpening.editor).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });
});

describe("ChatMarkdown workspace file opens", () => {
  // regression: #59716, a side chat's panel is its parent's, which reads relative paths elsewhere
  it("opens a side chat's own file under the side chat's folder in the parent's panel", async () => {
    setup();
    const parentThread = { ...fileOpeningThread, threadId: ThreadId.make("parent-thread") };
    const sideThread = { ...fileOpeningThread, threadId: ThreadId.make("side-thread") };
    threadWorktrees.set(parentThread.threadId, "/repo-parent");
    threadWorktrees.set(sideThread.threadId, "/scratch/side");
    using _hosted = { [Symbol.dispose]: hostRightPanel(sideThread, parentThread) };
    using openFile = vi.spyOn(useRightPanelStore.getState(), "openFile");
    await using screen = await renderText("[example](/scratch/side/example.txt:10)", {
      cwd: "/scratch/side",
      threadRef: sideThread,
    });
    await act(async () => screen.container.querySelector("a")!.click());

    await vi.waitFor(() => expect(openFile).toHaveBeenCalledOnce());
    expect(openFile.mock.lastCall?.slice(1)).toEqual(["/scratch/side/example.txt", 10]);
  });

  // regression: #63956 a Windows host finds a file under any case, in a folder `git -C` named too
  it("opens the workspace's file under another case before one where git -C ran", async () => {
    setup();
    filesystemMetadata.mockImplementation(async ({ input }: { input: { paths: string[] } }) =>
      AsyncResult.success({
        entries: input.paths.map((path) =>
          path.startsWith("C:\\other") ? { kind: "file" } : null,
        ),
      }),
    );
    workspaceSearch.mockResolvedValue(
      AsyncResult.success({ entries: [{ path: "packages/app/SRC/utils.ts", kind: "file" }] }),
    );
    using openFile = vi.spyOn(useRightPanelStore.getState(), "openFile");
    await using screen = await renderText("`src/utils.ts`", {
      cwd: "C:\\chat",
      threadRef: fileOpeningThread,
      agentDirectories: () => ({ worked: [], git: () => ["C:\\other"] }),
    });
    await act(async () => screen.container.querySelector("a")!.click());

    await vi.waitFor(() => expect(openFile).toHaveBeenCalledOnce());
    expect(openFile.mock.lastCall?.slice(1)).toEqual(["packages/app/SRC/utils.ts", undefined]);
  });
});

describe("ChatMarkdown web link previews", () => {
  it("shows a page's card on hover, or only its address when link previews are off", async () => {
    setup();
    const url = "https://example.org/report";
    const { environmentId } = fileOpeningThread;
    await getLink(environmentId, url, false, async () => ({
      title: "Annual report",
      kind: "",
      description: "",
      details: [],
      doi: "",
      image: false,
      thumbnail: "",
      cacheMs: 60_000,
    }));
    const settings = getClientSettings();
    using _restored = { [Symbol.dispose]: () => __setClientSettingsForTests(settings) };
    const card = () => document.querySelector("[data-scient-link-preview]");
    const hoverLink = async (linkPreviewsEnabled: boolean) => {
      __setClientSettingsForTests({ ...settings, linkPreviewsEnabled });
      const screen = await render(
        <SharedTooltipProvider>
          <ChatMarkdown
            cwd="/tmp/project"
            text={`[report](${url}) and text`}
            threadRef={fileOpeningThread}
          />
        </SharedTooltipProvider>,
      );
      await userEvent.hover(screen.container.querySelector("a")!);
      return screen;
    };
    {
      await using _on = await hoverLink(true);
      await vi.waitFor(() => expect(card()?.textContent).toContain("Annual report"));
    }
    await using _off = await hoverLink(false);
    await vi.waitFor(
      () =>
        expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(url),
      { timeout: 2500 },
    );
    expect(card()).toBeNull();
  });
});
