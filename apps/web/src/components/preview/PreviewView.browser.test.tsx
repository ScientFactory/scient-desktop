import {
  BUILT_IN_BROWSER_PROFILES,
  DEFAULT_BROWSER_PROFILE_ID,
  DEFAULT_PREVIEW_APPEARANCE,
  DEFAULT_PREVIEW_ZOOM_FACTOR,
  EnvironmentId,
  FILL_PREVIEW_VIEWPORT,
  // SCIENT-FORK:START
  INCOGNITO_BROWSER_PROFILE_ID,
  // SCIENT-FORK:END
  ThreadId,
} from "@t3tools/contracts";
// SCIENT-FORK:START
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
// SCIENT-FORK:END
import { type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";

import type { PreviewableServer } from "./useDiscoveredLocalServers";

const mocks = vi.hoisted(() => ({
  // SCIENT-FORK:START
  pdfOwner: "desktop" as "desktop" | "server" | null,
  exportDisabled: null as boolean | null,
  runtime: undefined as "server" | undefined,
  sourceUrl: "http://example.com/",
  controller: "none" as "human" | "agent" | "none",
  profileId: undefined as string | undefined,
  noTab: false,
  // SCIENT-FORK:END
  navigate: vi.fn(async (_tabId: string, _url: string): Promise<void> => undefined),
  rememberPreviewUrl: vi.fn(),
  readPreparedConnection: vi.fn(() => ({ httpBaseUrl: "http://172.25.85.75:3773" })),
  readEnvironmentScope: vi.fn((_environmentId?: unknown, _scope?: unknown) => true),
  setAnnotationSendEnabled: vi.fn(async (_tabId: string, _enabled: boolean): Promise<void> => {}),
  cancelPickElement: vi.fn(async (_tabId: string) => undefined),
  openPictureInPicture: vi.fn(async (_tabId: string): Promise<void> => undefined),
  closePictureInPicture: vi.fn(async (_tabId: string): Promise<void> => undefined),
  pickElement: vi.fn(),
  addPreviewAnnotation: vi.fn(),
  addImage: vi.fn(),
  pictureInPicture: false,
  showEmptyState: false,
  idleServerTab: false,
  idleDesktopTab: false,
  idleDesktopOverlay: false,
  loading: false,
  nativeServerTab: false,
  streamedServerTab: false,
  serverEpoch: null as string | null,
  servers: [] as PreviewableServer[],
  recordingTabIds: new Set<string>(),
  recordingRuntimeTabId: null as string | null,
  recordVisitForThread: vi.fn(),
  captureScreenshot: vi.fn(),
  stopBrowserRecording: vi.fn(),
  readArtifact: vi.fn(async (_path: string) => new Uint8Array([1, 2, 3])),
}));

const STUB_BROWSER_DEFAULTS = {
  viewport: FILL_PREVIEW_VIEWPORT,
  zoomFactor: DEFAULT_PREVIEW_ZOOM_FACTOR,
  appearance: DEFAULT_PREVIEW_APPEARANCE,
  autoShowFloatingPreview: true,
  profiles: BUILT_IN_BROWSER_PROFILES,
  profileId: DEFAULT_BROWSER_PROFILE_ID,
};

// The desktop bridge only exists inside Electron; the view reads it once at import.
vi.mock(import("./previewBridge"), async (original) => ({
  ...(await original()),
  previewBridge: {
    navigate: mocks.navigate,
    pickElement: mocks.pickElement,
    captureScreenshot: mocks.captureScreenshot,
    readArtifact: mocks.readArtifact,
    revealArtifact: vi.fn(async () => undefined),
    annotationVoice: { onEvent: () => () => {}, update: async () => {} },
    setAnnotationSendEnabled: mocks.setAnnotationSendEnabled,
    cancelPickElement: mocks.cancelPickElement,
    refresh: vi.fn(async () => undefined),
    goBack: vi.fn(async () => undefined),
    goForward: vi.fn(async () => undefined),
    hardReload: vi.fn(async () => undefined),
    openDevTools: vi.fn(async () => undefined),
    setColorScheme: vi.fn(async () => undefined),
    zoomIn: vi.fn(async () => undefined),
    zoomOut: vi.fn(async () => undefined),
    resetZoom: vi.fn(async () => undefined),
    clearCookies: vi.fn(async () => undefined),
    clearCache: vi.fn(async () => undefined),
    pictureInPicture: {
      open: mocks.openPictureInPicture,
      close: mocks.closePictureInPicture,
    },
    findInPage: vi.fn(async () => undefined),
    stopFindInPage: vi.fn(async () => undefined),
    onFindResult: vi.fn(() => () => undefined),
  } as never,
}));
vi.mock(import("~/browserHistoryStore"), async (original) => ({
  ...(await original()),
  recordVisitForThread: mocks.recordVisitForThread,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readPreparedConnection: mocks.readPreparedConnection as never,
  readEnvironmentScope: mocks.readEnvironmentScope,
  useEnvironmentScope: mocks.readEnvironmentScope,
}));
vi.mock(import("~/browser/browserDefaults"), async (original) => ({
  ...(await original()),
  useBrowserDefaults: () => STUB_BROWSER_DEFAULTS,
  getBrowserDefaults: () => STUB_BROWSER_DEFAULTS,
}));
vi.mock(import("~/previewStateStore"), async (original) => ({
  ...(await original()),
  rememberPreviewUrl: mocks.rememberPreviewUrl,
  useThreadPreviewState: (() => ({
    // SCIENT-FORK:START — the panel can be open before its first tab exists.
    activeTabId: mocks.noTab ? null : "tab-1",
    // SCIENT-FORK:END
    serverEpoch: mocks.serverEpoch,
    desktopByTabId: {
      "tab-1": {
        hasWebContents: true,
        // SCIENT-FORK: an empty tab's desktop view is idle too, for Scient's start page tests.
        navStatus:
          mocks.idleDesktopOverlay || mocks.showEmptyState
            ? { _tag: "Idle" }
            : { _tag: "Success", url: "http://example.com/", title: "Example" },
        canGoBack: false,
        canGoForward: false,
        loading: mocks.loading,
        zoomFactor: 1,
        pictureInPicture: mocks.pictureInPicture,
        colorScheme: "system",
        audioMuted: false,
        audible: false,
        // SCIENT-FORK:START
        controller: mocks.controller,
        // SCIENT-FORK:END
      },
    },
    recentlySeenUrls: [],
    sessions: mocks.showEmptyState
      ? {}
      : mocks.idleServerTab || mocks.idleDesktopTab
        ? {
            "tab-1": {
              threadId: "thread-1",
              tabId: "tab-1",
              runtime: mocks.idleDesktopTab ? "desktop" : "server",
              navStatus: { _tag: "Idle" },
              canGoBack: false,
              canGoForward: false,
              updatedAt: "2026-07-13T00:00:00.000Z",
            },
          }
        : {
            "tab-1": {
              threadId: "thread-1",
              tabId: "tab-1",
              // SCIENT-FORK:START — PDF export cases choose the tab runtime and source URL.
              runtime:
                mocks.nativeServerTab || mocks.streamedServerTab
                  ? "server"
                  : (mocks.runtime ?? "desktop"),
              navStatus: { _tag: "Success", url: mocks.sourceUrl, title: "Example" },
              ...(mocks.profileId ? { profileId: mocks.profileId } : {}),
              // SCIENT-FORK:END
              canGoBack: false,
              canGoForward: false,
              updatedAt: "2026-07-13T00:00:00.000Z",
            },
          },
  })) as never,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: (() => ({ label: "WSL" })) as never,
  useEnvironmentHttpBaseUrl: () => "http://172.25.85.75:3773",
  usePrimaryEnvironmentId: () => null,
}));
vi.mock(import("~/browser/browserRecording"), async (original) => ({
  ...(await original()),
  findActiveBrowserRecordingRuntimeTabId: () => mocks.recordingRuntimeTabId,
  useActiveBrowserRecordingTabIds: () => mocks.recordingTabIds,
  stopBrowserRecording: mocks.stopBrowserRecording,
}));
vi.mock(import("./useDiscoveredLocalServers"), async (original) => ({
  ...(await original()),
  useDiscoveredLocalServers: () => mocks.servers,
}));
vi.mock(import("./usePreviewSession"), async (original) => ({
  ...(await original()),
  usePreviewSession: () => {},
}));

// Capture toasts belong to the capture's thread and only render while it is open.
vi.mock(import("~/hooks/useThreadRouteTarget"), async (original) => ({
  ...(await original()),
  useThreadRouteTarget: () => ({
    kind: "server" as const,
    threadRef: { environmentId: "environment-1", threadId: "thread-1" } as never,
  }),
}));

vi.mock(import("~/browser/previewRuntime"), async (original) => ({
  ...(await original()),
  useRendersServerTabNatively: () => mocks.nativeServerTab,
}));

vi.mock(import("~/browser/browserViewportActions"), { spy: true });
// SCIENT-FORK:START — the empty page's links name the profile they open in.
vi.mock(import("./openPreviewSession"), { spy: true });
// SCIENT-FORK:END
// The real surface opens a preview stream to the server; only its box matters here.
vi.mock(import("~/browser/ServerBrowserSurface"), async (original) => ({
  ...(await original()),
  ServerBrowserSurface: ((props: { className?: string }) => (
    <div data-testid="server-browser-surface" className={props.className} />
  )) as never,
}));

import { useBrowserHistoryStore } from "~/browserHistoryStore";
import { useComposerDraftStore } from "~/composerDraftStore";
import { commitBrowserViewportChange } from "~/browser/browserViewportActions";
import { resolveResponsiveBrowserViewportSize } from "~/browser/browserViewportLayout";
import { useBrowserPointerStore } from "~/browser/browserPointerStore";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import {
  browserMiniPlayerSource,
  selectThreadPreviewMiniPlayer,
  usePreviewMiniPlayerStore,
} from "~/previewMiniPlayerStore";
import { dispatchPreviewAction } from "./previewActionBus";
// SCIENT-FORK:START
import { useRightPanelStore } from "~/rightPanelStore";
import { useBrowserShortcuts } from "~/scient/browser/browserShortcuts";
import { openPreviewSession } from "./openPreviewSession";
// SCIENT-FORK:END
import { PreviewView } from "./PreviewView";
import { ToastProvider } from "~/components/ui/toast";
import { ComposerHandleContext } from "~/composerHandleContext";
import type { ChatComposerHandle } from "../chat/ChatComposer";

const visits = () =>
  useBrowserShortcuts.getState().profiles[DEFAULT_BROWSER_PROFILE_ID]?.visits ?? {};

const TEST_THREAD_REF = {
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
} as const;
const TEST_RUNTIME_TAB_ID = previewRuntimeTabId(TEST_THREAD_REF, null, "tab-1");

function view(onSendAnnotation?: ComponentProps<typeof PreviewView>["onSendAnnotation"]) {
  return (
    <PreviewView
      threadRef={TEST_THREAD_REF}
      tabId="tab-1"
      visible
      {...(onSendAnnotation ? { onSendAnnotation } : {})}
    />
  );
}

function annotation(id: string, screenshot: unknown = null) {
  return {
    id,
    pageUrl: "https://example.com/dashboard",
    pageTitle: "Dashboard",
    comment: "Tighten this spacing",
    elements: [],
    regions: [],
    strokes: [],
    styleChanges: [],
    screenshot,
    createdAt: "2026-07-27T00:00:00.000Z",
  };
}

// SCIENT-FORK:START — fixtures for restored behavior guards.
async function submitAddress(text: string) {
  const input = page.getByPlaceholder("Search or enter URL");
  await userEvent.click(input);
  await userEvent.fill(input, text);
  await userEvent.keyboard("{Enter}");
}
// SCIENT-FORK:END

// The mocked modules and stores are shared by the whole file, so every test starts by
// resetting them.
function setup() {
  vi.clearAllMocks();
  mocks.readEnvironmentScope.mockReset().mockReturnValue(true);
  mocks.setAnnotationSendEnabled.mockReset().mockResolvedValue(undefined);
  mocks.pickElement.mockReset();
  mocks.pdfOwner = "desktop";
  mocks.controller = "none";
  mocks.profileId = undefined;
  mocks.noTab = false;
  useBrowserShortcuts.setState({ profiles: {}, unclaimed: null });
  mocks.exportDisabled = null;
  mocks.runtime = undefined;
  mocks.sourceUrl = "http://example.com/";
  mocks.pictureInPicture = false;
  mocks.showEmptyState = false;
  mocks.idleServerTab = false;
  mocks.idleDesktopTab = false;
  mocks.idleDesktopOverlay = false;
  mocks.loading = false;
  mocks.nativeServerTab = false;
  mocks.streamedServerTab = false;
  mocks.serverEpoch = null;
  mocks.servers = [];
  mocks.recordingTabIds = new Set();
  mocks.recordingRuntimeTabId = null;
  useComposerDraftStore.setState({
    addPreviewAnnotation: mocks.addPreviewAnnotation,
    addImage: mocks.addImage,
  });
  usePreviewMiniPlayerStore.setState({ byThreadKey: {} });
  useBrowserPointerStore.setState({ byTabId: {} });
}

describe("PreviewView", () => {
  // SCIENT-FORK:START — the empty page's Gmail link, and what shortcuts count.
  it("opens Gmail in the empty tab itself, keeping its profile", async () => {
    setup();
    mocks.showEmptyState = true;
    await using _screen = await render(view());
    await page.getByRole("button", { name: "Gmail" }).click();
    await vi.waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith(
        TEST_RUNTIME_TAB_ID,
        "https://mail.google.com/mail/",
      ),
    );
    expect(mocks.recordVisitForThread).toHaveBeenCalled();
    expect(visits()["mail.google.com"]?.count).toBe(1);
  });

  it("opens Gmail in the profile the toolbar shows when there is no tab yet", async () => {
    setup();
    mocks.showEmptyState = true;
    mocks.noTab = true;
    vi.mocked(openPreviewSession).mockResolvedValueOnce({
      _tag: "Success",
      value: { tabId: "tab-1" },
    } as never);
    await using _screen = await render(
      <PreviewView threadRef={TEST_THREAD_REF} tabId={null} visible />,
    );
    await page.getByRole("button", { name: "Gmail" }).click();
    await vi.waitFor(() =>
      expect(openPreviewSession).toHaveBeenCalledWith(
        expect.objectContaining({
          url: "https://mail.google.com/mail/",
          profileId: DEFAULT_BROWSER_PROFILE_ID,
        }),
      ),
    );
  });

  it("shows and opens the default profile from Settings when there is no tab yet", async () => {
    setup();
    mocks.showEmptyState = true;
    mocks.noTab = true;
    const stub = STUB_BROWSER_DEFAULTS as { profileId: string };
    stub.profileId = INCOGNITO_BROWSER_PROFILE_ID;
    vi.mocked(openPreviewSession).mockResolvedValueOnce({
      _tag: "Success",
      value: { tabId: "tab-1" },
    } as never);
    try {
      await using _screen = await render(
        <PreviewView threadRef={TEST_THREAD_REF} tabId={null} visible />,
      );
      await page.getByRole("button", { name: "Gmail" }).click();
      await vi.waitFor(() =>
        expect(openPreviewSession).toHaveBeenCalledWith(
          expect.objectContaining({ profileId: INCOGNITO_BROWSER_PROFILE_ID }),
        ),
      );
    } finally {
      stub.profileId = DEFAULT_BROWSER_PROFILE_ID;
    }
  });

  it("searches from the empty page in the profile the toolbar shows", async () => {
    setup();
    mocks.showEmptyState = true;
    mocks.noTab = true;
    vi.mocked(openPreviewSession).mockResolvedValueOnce({
      _tag: "Success",
      value: { tabId: "tab-1" },
    } as never);
    await using _screen = await render(
      <PreviewView threadRef={TEST_THREAD_REF} tabId={null} visible />,
    );
    await userEvent.fill(
      page.getByRole("combobox", { name: "Search or enter an address" }),
      "protein folding",
    );
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(openPreviewSession).toHaveBeenCalledWith(
        expect.objectContaining({
          url: expect.stringMatching(/\/search\?q=protein(%20|\+)folding/),
          profileId: DEFAULT_BROWSER_PROFILE_ID,
        }),
      ),
    );
  });

  it("opens an address typed in the empty page's search box directly", async () => {
    setup();
    mocks.showEmptyState = true;
    await using _screen = await render(view());
    await userEvent.fill(
      page.getByRole("combobox", { name: "Search or enter an address" }),
      "example.org",
    );
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith(TEST_RUNTIME_TAB_ID, "https://example.org/"),
    );
  });

  it("leaves Recently used to choose its own profile when there is no tab yet", async () => {
    setup();
    mocks.showEmptyState = true;
    mocks.noTab = true;
    vi.mocked(openPreviewSession).mockResolvedValueOnce({
      _tag: "Success",
      value: { tabId: "tab-1" },
    } as never);
    useBrowserHistoryStore.setState({
      byProjectKey: { project: [{ url: "https://example.org/a", lastVisitedAt: 1 }] },
      projectKeyByThreadKey: { [scopedThreadKey(TEST_THREAD_REF)]: "project" },
    });
    await using _screen = await render(
      <PreviewView threadRef={TEST_THREAD_REF} tabId={null} visible />,
    );
    await page.getByText("example.org/a").click();
    await vi.waitFor(() => expect(openPreviewSession).toHaveBeenCalled());
    expect(vi.mocked(openPreviewSession).mock.calls[0]?.[0]).not.toHaveProperty("profileId");
    useBrowserHistoryStore.setState({ byProjectKey: {}, projectKeyByThreadKey: {} });
  });

  it("counts a site opened from the address bar, but not in an incognito tab", async () => {
    setup();
    await using _first = await render(view());
    await submitAddress("nature.com");
    await vi.waitFor(() => expect(visits()["nature.com"]?.count).toBe(1));
    expect(mocks.recordVisitForThread).toHaveBeenCalledOnce();
    await _first[Symbol.asyncDispose]();
    mocks.profileId = INCOGNITO_BROWSER_PROFILE_ID;
    await using _second = await render(view());
    await submitAddress("science.org");
    await vi.waitFor(() =>
      expect(mocks.navigate).toHaveBeenLastCalledWith(TEST_RUNTIME_TAB_ID, "https://science.org/"),
    );
    await mocks.navigate.mock.results.at(-1)?.value;
    await act(async () => {});
    expect(useBrowserShortcuts.getState().profiles[INCOGNITO_BROWSER_PROFILE_ID]).toBeUndefined();
    expect(visits()["science.org"]).toBeUndefined();
    expect(mocks.recordVisitForThread).toHaveBeenCalledOnce();
  });

  it("counts a first address under the profile the new tab took, not the toolbar's", async () => {
    setup();
    mocks.showEmptyState = true;
    mocks.noTab = true;
    vi.mocked(openPreviewSession).mockResolvedValueOnce({
      _tag: "Success",
      value: { tabId: "tab-1", profileId: "work" },
    } as never);
    await using _screen = await render(
      <PreviewView threadRef={TEST_THREAD_REF} tabId={null} visible />,
    );
    await submitAddress("nature.com");
    await vi.waitFor(() =>
      expect(useBrowserShortcuts.getState().profiles.work?.visits["nature.com"]?.count).toBe(1),
    );
    expect(visits()["nature.com"]).toBeUndefined();
  });
  // SCIENT-FORK:END

  // SCIENT-FORK:START — restore the original behavior guard.

  // regression: 72d673a855 feat(desktop): remember recently used sites in the Browser panel (#5270)
  it("records a history visit with the normalized requested url on submit", async () => {
    setup();
    await using _screen = await render(view());
    await submitAddress("localhost:3000/admin");
    await vi.waitFor(() =>
      expect(mocks.recordVisitForThread).toHaveBeenCalledWith(
        expect.objectContaining({ threadId: expect.anything() }),
        "http://localhost:3000/admin",
      ),
    );
  });
  // SCIENT-FORK:END

  // SCIENT-FORK:START
  it("enables the PDF control for a remote server owner and disables it when no renderer owns export", async () => {
    setup();
    mocks.pdfOwner = "server";
    await using screen = await render(<PreviewView threadRef={TEST_THREAD_REF} visible />);
    expect(mocks.exportDisabled).toBe(false);
    mocks.pdfOwner = null;
    await screen.rerender(<PreviewView threadRef={TEST_THREAD_REF} visible />);
    expect(mocks.exportDisabled).toBe(true);
  });
  it("disables HTML export while a remote server tab embeds an existing PDF", async () => {
    setup();
    mocks.pdfOwner = "server";
    mocks.runtime = "server";
    mocks.sourceUrl = "http://localhost/api/assets/synthetic-token/paper.PDF";
    await using screen = await render(<PreviewView threadRef={TEST_THREAD_REF} visible />);
    expect(mocks.exportDisabled).toBe(true);
    mocks.sourceUrl = "https://example.com/document.html";
    await screen.rerender(<PreviewView threadRef={TEST_THREAD_REF} visible />);
    expect(mocks.exportDisabled).toBe(false);
  });
  it("only shows control status while the agent is controlling the browser", async () => {
    setup();
    mocks.controller = "human";
    await using screen = await render(view());
    expect(document.body.textContent).not.toContain("Human control");
    expect(document.body.textContent).not.toContain("Agent controlling browser");
    mocks.controller = "agent";
    await screen.rerender(view());
    expect(document.body.textContent).toContain("Agent controlling browser");
  });
  it("opens the active browser in its thread and closes the panel", async () => {
    setup();
    const open = vi.spyOn(usePreviewMiniPlayerStore.getState(), "open");
    const closePanel = vi.spyOn(useRightPanelStore.getState(), "close");
    try {
      await using _screen = await render(view());
      await expect
        .element(page.getByRole("button", { name: "Float preview over chat" }))
        .toBeEnabled();
      await userEvent.click(page.getByRole("button", { name: "Float preview over chat" }));
      expect(open).toHaveBeenCalledWith(TEST_THREAD_REF, { kind: "browser", tabId: "tab-1" });
      expect(closePanel).toHaveBeenCalledWith(TEST_THREAD_REF);
    } finally {
      open.mockRestore();
      closePanel.mockRestore();
    }
  });
  // SCIENT-FORK:END

  // SCIENT-FORK:START — Scient Browser: incognito has no history to show.
  it("offers History in a normal tab but not in incognito", async () => {
    setup();
    await using first = await render(view());
    await page.getByRole("button", { name: "Preview menu" }).click();
    await expect.element(page.getByRole("menuitem", { name: "History" })).toBeInTheDocument();
    await first[Symbol.asyncDispose]();

    mocks.profileId = INCOGNITO_BROWSER_PROFILE_ID;
    await using _second = await render(view());
    await page.getByRole("button", { name: "Preview menu" }).click();
    await expect.element(page.getByRole("menuitem", { name: "Hard reload" })).toBeInTheDocument();
    await expect.element(page.getByRole("menuitem", { name: "History" })).not.toBeInTheDocument();
  });
  // SCIENT-FORK:END

  it.each(["mailto:alice@example.com", "http://"])(
    "reports rejected address %s without navigating or recording it",
    async (address) => {
      setup();
      await using _screen = await render(<ToastProvider timeout={0}>{view()}</ToastProvider>);
      const input = page.getByPlaceholder("Search or enter URL");
      await input.fill(address);
      await userEvent.keyboard("{Enter}");

      await expect.element(page.getByText("Could not open this address")).toBeVisible();
      await expect.element(page.getByText("Enter an http or https URL.")).toBeVisible();
      expect(mocks.navigate).not.toHaveBeenCalled();
      expect(mocks.recordVisitForThread).not.toHaveBeenCalled();
      await userEvent.click(page.getByRole("button", { name: "Dismiss notification" }));
    },
  );

  // SCIENT-FORK:START — Scient Browser: the tab's own page explains a site that didn't load.
  it("leaves a site that didn't load to the tab's own page, and reports what it can't show", async () => {
    setup();
    mocks.navigate
      .mockRejectedValueOnce(
        new Error(
          "Error invoking remote method 'desktop:preview-navigate': PreviewOperationError: Desktop preview operation failed: navigate.loadURL",
        ),
      )
      .mockRejectedValueOnce(new Error("The tab is gone."));
    await using _screen = await render(<ToastProvider timeout={0}>{view()}</ToastProvider>);
    const input = page.getByPlaceholder("Search or enter URL");

    await input.fill("https://down.example/");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(mocks.navigate).toHaveBeenCalledOnce());
    await input.fill("https://example.org/");
    await userEvent.keyboard("{Enter}");

    await expect.element(page.getByText("The tab is gone.")).toBeVisible();
    expect(page.getByText("Could not open this address").all()).toHaveLength(1);
    expect(mocks.recordVisitForThread).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: "Dismiss notification" }));
  });
  // SCIENT-FORK:END
  const savedCapture = (kind: "screenshot" | "recording", sizeBytes = 3) => {
    const artifact =
      kind === "screenshot"
        ? { id: "shot", path: "/artifacts/shot.png", mimeType: "image/png", sizeBytes }
        : { id: "clip", path: "/artifacts/clip.webm", mimeType: "video/webm", sizeBytes };
    if (kind === "recording") {
      mocks.recordingRuntimeTabId = TEST_RUNTIME_TAB_ID;
      mocks.stopBrowserRecording.mockResolvedValue(artifact);
    } else {
      mocks.captureScreenshot.mockResolvedValue(artifact);
    }
    return artifact;
  };

  const renderWithComposer = (handle: Partial<ChatComposerHandle>) =>
    render(
      <ComposerHandleContext value={{ current: handle as ChatComposerHandle }}>
        <ToastProvider timeout={0}>{view()}</ToastProvider>
      </ComposerHandleContext>,
    );

  it.each([
    { kind: "screenshot", capture: "Capture screenshot", saved: "Screenshot saved" },
    { kind: "recording", capture: "Stop recording", saved: "Recording saved" },
  ] as const)("stages a saved $kind in its chat from Attach to chat", async (capture) => {
    setup();
    const artifact = savedCapture(capture.kind);
    const attachFilesToThread = vi.fn(async (_threadRef: unknown, _files: File[]) => true);
    const attachmentLimitFor = vi.fn(() => ({ maxBytes: 1024 }));
    await using _screen = await renderWithComposer({ attachFilesToThread, attachmentLimitFor });
    await userEvent.click(page.getByRole("button", { name: capture.capture }));
    await expect.element(page.getByText(capture.saved)).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Copy path" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Copy image" })).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Attach to chat" }));

    await vi.waitFor(() => expect(attachFilesToThread).toHaveBeenCalledOnce());
    expect(attachmentLimitFor).toHaveBeenCalledWith(TEST_THREAD_REF, {
      name: artifact.path.slice(11),
      type: artifact.mimeType,
    });
    expect(mocks.readArtifact).toHaveBeenCalledWith(artifact.id, 1024);
    const [threadRef, [file]] = attachFilesToThread.mock.calls[0]!;
    expect(threadRef).toBe(TEST_THREAD_REF);
    expect(file).toMatchObject({ name: artifact.path.slice(11), type: artifact.mimeType, size: 3 });

    attachmentLimitFor.mockReturnValue(null as never);
    await userEvent.click(page.getByRole("button", { name: "Attach to chat" }));
    await expect
      .element(page.getByText("Open the chat this capture came from and try again."))
      .toBeVisible();
    expect(mocks.readArtifact).toHaveBeenCalledOnce();
  });

  it("reports a capture the chat's intake declines, and keeps that result past Copy path", async () => {
    setup();
    savedCapture("recording");
    await using _screen = await renderWithComposer({
      attachFilesToThread: async () => false,
      attachmentLimitFor: () => ({ maxBytes: 1024 }),
    });
    using writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValueOnce(new Error("Clipboard write denied."))
      .mockResolvedValue(undefined);
    await userEvent.click(page.getByRole("button", { name: "Stop recording" }));
    await userEvent.click(page.getByRole("button", { name: "Attach to chat" }));

    await expect
      .element(page.getByText("The chat isn't ready to accept input right now."))
      .toBeVisible();
    await expect
      .element(page.getByText("Open the chat this capture came from and try again."))
      .not.toBeInTheDocument();
    // A failed copy is reported on its own; the attach result stays.
    await userEvent.click(page.getByRole("button", { name: "Copy path" }));
    await expect.element(page.getByText("Unable to copy recording path")).toBeVisible();
    await expect.element(page.getByText("Clipboard write denied.")).toBeVisible();
    await expect
      .element(page.getByText("The chat isn't ready to accept input right now."))
      .toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Copy path" }));
    await expect.element(page.getByRole("button", { name: "Copied!" })).toBeVisible();
    await expect
      .element(page.getByText("The chat isn't ready to accept input right now."))
      .toBeVisible();
    expect(writeText).toHaveBeenCalledWith("/artifacts/clip.webm");
  });

  it("rejects a recording over the chat's file limit without reading it", async () => {
    setup();
    savedCapture("recording", 2 * 1024 * 1024);
    const attachFilesToThread = vi.fn(async () => true);
    await using _screen = await renderWithComposer({
      attachFilesToThread,
      attachmentLimitFor: () => ({ maxBytes: 1024 * 1024 }),
    });
    await userEvent.click(page.getByRole("button", { name: "Stop recording" }));
    await userEvent.click(page.getByRole("button", { name: "Attach to chat" }));

    await expect.element(page.getByText("Unable to add to chat")).toBeVisible();
    await expect.element(page.getByText(/clip\.webm.*1 MB/)).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Copy path" })).toBeEnabled();
    // The label names the platform's file manager ("Reveal in Finder", "Reveal in Files", ...).
    await expect.element(page.getByRole("button", { name: /^Reveal in / })).toBeEnabled();
    expect(mocks.readArtifact).not.toHaveBeenCalled();
    expect(attachFilesToThread).not.toHaveBeenCalled();
  });

  it("floats in one click while the panel shows a tab that was floated before", async () => {
    setup();
    usePreviewMiniPlayerStore.getState().open(TEST_THREAD_REF, browserMiniPlayerSource("tab-1"));
    await using _screen = await render(view());
    const float = page.getByRole("button", { name: "Float preview over chat" });
    await expect.element(float).toBeEnabled();
    await userEvent.click(float);

    expect(
      selectThreadPreviewMiniPlayer(
        usePreviewMiniPlayerStore.getState().byThreadKey,
        TEST_THREAD_REF,
        // SCIENT-FORK:START — the Scient player holds keyed content, not the bare source.
      )?.content,
    ).toMatchObject(browserMiniPlayerSource("tab-1"));
    // SCIENT-FORK:END
  });

  it("shows a desktop navigation before its backend status echo arrives", async () => {
    setup();
    mocks.idleDesktopTab = true;
    await using _screen = await render(view());
    await expect
      .element(page.getByPlaceholder("Search or enter URL"))
      .toHaveValue("http://example.com/");
    await expect.element(page.getByText("No preview yet")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Annotate preview" })).toBeVisible();
  });

  it("keeps the server navigation while the new desktop tab is still idle", async () => {
    setup();
    mocks.idleDesktopOverlay = true;
    await using _screen = await render(view());
    await expect
      .element(page.getByPlaceholder("Search or enter URL"))
      .toHaveValue("http://example.com/");
    await expect.element(page.getByText("No preview yet")).not.toBeInTheDocument();
  });

  it("keeps the address in the bar when Enter commits an IME composition", async () => {
    setup();
    await using _screen = await render(view());
    const input = page.getByPlaceholder("Search or enter URL");
    await input.fill("https://example.com/pinyin");

    const enter = new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(enter, "keyCode", { value: 229 });
    act(() => {
      input.element().dispatchEvent(enter);
    });

    await expect.element(input).toHaveFocus();
    await expect.element(input).toHaveValue("https://example.com/pinyin");
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(enter.defaultPrevented).toBe(true);
  });

  it("retains the annotation locally when its own environment loses access during capture", async () => {
    setup();
    const picked = annotation("annotation-revoked");
    const onSendAnnotation = vi.fn();
    let submitPick: (() => void) | undefined;
    mocks.pickElement.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          submitPick = () => resolve({ annotation: picked, submission: "send" });
        }),
    );
    await using screen = await render(view(onSendAnnotation));
    await userEvent.click(page.getByRole("button", { name: "Annotate preview" }));
    await vi.waitFor(() => expect(submitPick).toBeDefined());
    expect(mocks.setAnnotationSendEnabled).toHaveBeenLastCalledWith(TEST_RUNTIME_TAB_ID, true);

    mocks.readEnvironmentScope.mockImplementation(
      (environmentId?: unknown) => environmentId !== TEST_THREAD_REF.environmentId,
    );
    await screen.rerender(view(onSendAnnotation));
    expect(mocks.setAnnotationSendEnabled).toHaveBeenLastCalledWith(TEST_RUNTIME_TAB_ID, false);
    await act(async () => submitPick!());
    await vi.waitFor(() =>
      expect(mocks.addPreviewAnnotation).toHaveBeenCalledWith(TEST_THREAD_REF, picked),
    );
    expect(onSendAnnotation).not.toHaveBeenCalled();

    mocks.readEnvironmentScope.mockReturnValue(true);
    mocks.pickElement.mockResolvedValue({ annotation: picked, submission: "send" });
    await screen.rerender(view(onSendAnnotation));
    await userEvent.click(page.getByRole("button", { name: "Annotate preview" }));
    await vi.waitFor(() => expect(onSendAnnotation).toHaveBeenCalledWith(picked, null));
    expect(mocks.setAnnotationSendEnabled).toHaveBeenLastCalledWith(TEST_RUNTIME_TAB_ID, true);
  });

  it("still sends annotation text when the picked element's crop is malformed", async () => {
    setup();
    const picked = annotation("annotation-2", {
      dataUrl: "data:image/png;base64,%%%",
      width: 10,
      height: 10,
      cropRect: { x: 0, y: 0, width: 10, height: 10 },
    });
    const onSendAnnotation = vi.fn();
    mocks.pickElement.mockResolvedValue({ annotation: picked, submission: "send" });
    await using _screen = await render(view(onSendAnnotation));
    await userEvent.click(page.getByRole("button", { name: "Annotate preview" }));

    const sent = { ...picked, screenshot: null };
    await vi.waitFor(() => expect(onSendAnnotation).toHaveBeenCalledWith(sent, null));
    expect(mocks.addPreviewAnnotation).toHaveBeenCalledWith(TEST_THREAD_REF, sent);
    expect(mocks.addImage).not.toHaveBeenCalled();
  });

  it("lets the pointer reach a local server card above an idle server-rendered tab", async () => {
    setup();
    mocks.idleServerTab = true;
    mocks.servers = [
      {
        host: "localhost",
        port: 8081,
        url: "http://localhost:8081/",
        requestedUrl: "http://localhost:8081/",
        processName: "python3",
        pid: 4242,
        terminal: null,
        source: "scanner",
      },
    ];
    await using _screen = await render(<ToastProvider timeout={0}>{view()}</ToastProvider>);
    // SCIENT-FORK: a server outside this thread waits under "Find another local server".
    await page.getByRole("button", { name: /Find another local server/ }).click();
    const card = page.getByRole("button", { name: /localhost:8081/ });
    await expect.element(card).toBeVisible();

    const rect = card.element().getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    expect(card.element().contains(hit)).toBe(true);
  });

  it("sizes the first device viewport of a streamed tab to its panel", async () => {
    setup();
    mocks.streamedServerTab = true;
    await using _screen = await render(<ToastProvider timeout={0}>{view()}</ToastProvider>);
    const surface = page.getByTestId("server-browser-surface");
    await expect.element(surface).toBeInTheDocument();
    const rect = surface.element().getBoundingClientRect();

    await userEvent.click(page.getByRole("button", { name: "Preview menu" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Show device toolbar" }));

    expect(commitBrowserViewportChange).toHaveBeenCalledWith(expect.anything(), {
      _tag: "freeform",
      ...resolveResponsiveBrowserViewportSize(rect, 1),
    });
  });

  it("focuses and selects the address from forwarded desktop actions only while visible", async () => {
    setup();
    using stack = new DisposableStack();
    const previousBridge = window.desktopBridge;
    stack.defer(() => {
      if (previousBridge) window.desktopBridge = previousBridge;
      else delete window.desktopBridge;
    });
    const listeners = new Set<(action: string) => void>();
    window.desktopBridge = {
      getWindowZoomFactor: () => 1,
      onMenuAction: (listener: (action: string) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    } as NonNullable<typeof window.desktopBridge>;
    await using screen = await render(view());
    const address = page.getByRole("combobox", { name: "Search or enter URL" });
    const input = address.element() as HTMLInputElement;
    const forward = () =>
      act(() => {
        listeners.forEach((listener) => listener("preview.focusUrl"));
      });

    await forward();
    await expect.element(address).toHaveFocus();
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
    await act(() => input.blur());
    await forward();
    await expect.element(address).toHaveFocus();

    await act(() => input.blur());
    await screen.rerender(
      <PreviewView threadRef={TEST_THREAD_REF} tabId="tab-1" visible={false} />,
    );
    await forward();
    await expect.element(address).not.toHaveFocus();
    expect(listeners.size).toBe(0);
  });

  it("focuses the address bar each time the focus-url shortcut fires", async () => {
    setup();
    await using _screen = await render(view());
    const address = page.getByRole("combobox", { name: "Search or enter URL" });

    act(() => dispatchPreviewAction("focus-url"));
    await expect.element(address).toHaveFocus();

    (address.element() as HTMLInputElement).blur();
    await expect.element(address).not.toHaveFocus();
    act(() => dispatchPreviewAction("focus-url"));
    await expect.element(address).toHaveFocus();
  });

  it("does not reopen find when the user returns to a tab they left with find open", async () => {
    setup();
    const tabView = (tabId: string) => (
      <PreviewView threadRef={TEST_THREAD_REF} tabId={tabId} visible />
    );
    await using screen = await render(tabView("tab-1"));
    const findBar = page.getByRole("search", { name: "Find in page" });

    act(() => dispatchPreviewAction("find"));
    await expect.element(findBar).toBeInTheDocument();

    await screen.rerender(tabView("tab-2"));
    await expect.element(findBar).not.toBeInTheDocument();
    await screen.rerender(tabView("tab-1"));
    await expect.element(findBar).not.toBeInTheDocument();
  });
});

// SCIENT-FORK:START
vi.mock(import("~/scient/documentExport/browserPdfExportOwner"), async (original) => ({
  ...(await original()),
  useBrowserPdfExportOwner: () => mocks.pdfOwner,
}));
vi.mock(import("~/scient/pdf/ScientPreviewExportActions"), () => ({
  ScientPreviewExportActions: (props: { disabled: boolean }) => {
    mocks.exportDisabled = props.disabled;
    return <span data-export-actions-mock />;
  },
}));
// SCIENT-FORK:END
