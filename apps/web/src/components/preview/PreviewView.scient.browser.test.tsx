import {
  BUILT_IN_BROWSER_PROFILES,
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import {
  DEFAULT_PREVIEW_APPEARANCE,
  DEFAULT_PREVIEW_ZOOM_FACTOR,
  FILL_PREVIEW_VIEWPORT,
} from "@t3tools/contracts/preview";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";

import type { PreviewableServer } from "./useDiscoveredLocalServers";

const mocks = vi.hoisted(() => ({
  findInPage: vi.fn(async () => undefined),
  profileId: undefined as string | undefined,
  noTab: false,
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
    findInPage: mocks.findInPage,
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
    activeTabId: mocks.noTab ? null : "tab-1",
    serverEpoch: mocks.serverEpoch,
    desktopByTabId: {
      "tab-1": {
        hasWebContents: true,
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
              runtime: mocks.nativeServerTab || mocks.streamedServerTab ? "server" : "desktop",
              navStatus: { _tag: "Success", url: "http://example.com/", title: "Example" },
              ...(mocks.profileId ? { profileId: mocks.profileId } : {}),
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
vi.mock(import("./openPreviewSession"), { spy: true });
// The real surface opens a preview stream to the server; only its box matters here.
vi.mock(import("~/browser/ServerBrowserSurface"), async (original) => ({
  ...(await original()),
  ServerBrowserSurface: ((props: { className?: string }) => (
    <div data-testid="server-browser-surface" className={props.className} />
  )) as never,
}));

import { useBrowserQuoteFind } from "~/scient/chat/browserQuote";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useBrowserPointerStore } from "~/browser/browserPointerStore";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { usePreviewMiniPlayerStore } from "~/previewMiniPlayerStore";
import { useBrowserShortcuts } from "~/scient/browser/browserShortcuts";
import { openPreviewSession } from "./openPreviewSession";
import { PreviewEmptyState } from "./PreviewEmptyState";
import { PreviewView } from "./PreviewView";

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

async function submitAddress(text: string) {
  const input = page.getByPlaceholder("Search or enter URL");
  await userEvent.click(input);
  await userEvent.fill(input, text);
  await userEvent.keyboard("{Enter}");
}

// The mocked modules and stores are shared by the whole file, so every test starts by
// resetting them.
function setup() {
  vi.clearAllMocks();
  mocks.readEnvironmentScope.mockReset().mockReturnValue(true);
  mocks.setAnnotationSendEnabled.mockReset().mockResolvedValue(undefined);
  mocks.pickElement.mockReset();
  mocks.profileId = undefined;
  mocks.noTab = false;
  useBrowserShortcuts.setState({ profiles: {}, unclaimed: null });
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

// Scient Browser profiles: which profile a first tab opens in, and which visits are counted.
describe("Scient PreviewView profiles", () => {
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

  it("consumes a quote only in its owning preview and starts a fresh search", async () => {
    setup();
    try {
      useBrowserQuoteFind.setState({ request: { tabId: "another", query: "Unrelated" } });
      await using _screen = await render(view());
      expect(mocks.findInPage).not.toHaveBeenCalled();
      for (const query of ["First quote", "Second quote"]) {
        await act(() =>
          useBrowserQuoteFind.setState({ request: { tabId: TEST_RUNTIME_TAB_ID, query } }),
        );
        expect(mocks.findInPage).toHaveBeenLastCalledWith(TEST_RUNTIME_TAB_ID, query, {
          forward: true,
          newSession: true,
        });
        expect(useBrowserQuoteFind.getState().request).toBeNull();
      }
      expect(mocks.findInPage).toHaveBeenCalledTimes(2);
    } finally {
      useBrowserQuoteFind.setState({ request: null });
    }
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
});

it("shows a server owned by the current thread as a project preview", async () => {
  setup();
  const url = "http://localhost:5173";
  mocks.servers = [
    {
      host: "localhost",
      port: 5173,
      url,
      requestedUrl: url,
      processName: "node",
      pid: 1,
      terminal: { threadId: ThreadId.make("thread-current"), terminalId: "terminal-1" },
      source: "scanner",
    } as PreviewableServer,
  ];
  await using _screen = await render(
    <PreviewEmptyState
      openDisabled={false}
      threadRef={TEST_THREAD_REF}
      environmentId={TEST_THREAD_REF.environmentId}
      threadId="thread-current"
      environmentHttpBaseUrl="http://localhost:3773"
      recentEntries={[]}
      onRemoveRecent={() => undefined}
      onOpenUrl={() => undefined}
    />,
  );
  await expect.element(page.getByRole("heading", { name: "Local previews" })).toBeVisible();
  await expect.element(page.getByText("node", { exact: true })).toBeVisible();
  // Without a favicon the card draws a small browser window.
  const card = page.getByRole("button", { name: "node localhost:5173" }).element();
  expect(card.querySelector("[aria-hidden]")).not.toBeNull();
  await expect.element(page.getByText("Find another local server")).not.toBeInTheDocument();
});
