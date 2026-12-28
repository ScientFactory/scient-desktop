import {
  BUILT_IN_BROWSER_PROFILES,
  DEFAULT_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import {
  DEFAULT_PREVIEW_APPEARANCE,
  DEFAULT_PREVIEW_ZOOM_FACTOR,
  FILL_PREVIEW_VIEWPORT,
} from "@t3tools/contracts/preview";
import { type DesktopPreviewAnnotationVoiceConfig } from "@t3tools/contracts/ipc";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const mocks = vi.hoisted(() => ({
  pickElement: vi.fn(),
  /** What the preview gave its annotation voice, each time it mounted. */
  mounted: [] as Array<{ readonly tabId: string; readonly sessionId: string }>,
}));

const STUB_BROWSER_DEFAULTS = {
  viewport: FILL_PREVIEW_VIEWPORT,
  zoomFactor: DEFAULT_PREVIEW_ZOOM_FACTOR,
  appearance: DEFAULT_PREVIEW_APPEARANCE,
  autoShowFloatingPreview: true,
  profiles: BUILT_IN_BROWSER_PROFILES,
  profileId: DEFAULT_BROWSER_PROFILE_ID,
};

// The desktop app: its preload installs the bridge before the web code runs.
vi.mock(import("~/env"), () => ({ isElectron: true }));
vi.mock(import("./previewBridge"), async (original) => ({
  ...(await original()),
  previewBridge: {
    navigate: vi.fn(async () => undefined),
    pickElement: mocks.pickElement,
    captureScreenshot: vi.fn(),
    readArtifact: vi.fn(async () => new Uint8Array()),
    revealArtifact: vi.fn(async () => undefined),
    annotationVoice: { onEvent: () => () => {}, update: async () => {} },
    setAnnotationSendEnabled: vi.fn(async () => undefined),
    cancelPickElement: vi.fn(async () => undefined),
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
    pictureInPicture: { open: vi.fn(async () => undefined), close: vi.fn(async () => undefined) },
    findInPage: vi.fn(async () => undefined),
    stopFindInPage: vi.fn(async () => undefined),
    onFindResult: vi.fn(() => () => undefined),
  } as never,
}));
// Recording and transcription are covered with the real component in dictationReoffer; here only
// whether the preview mounts it, and with what, matters.
vi.mock(import("./PreviewAnnotationSpeech"), () => ({
  PreviewAnnotationSpeech: ((props: {
    readonly tabId: string;
    readonly config: DesktopPreviewAnnotationVoiceConfig;
  }) => {
    mocks.mounted.push({ tabId: props.tabId, sessionId: props.config.sessionId });
    return <div data-testid="annotation-voice" />;
  }) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readPreparedConnection: (() => ({ httpBaseUrl: "http://127.0.0.1:3773" })) as never,
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
}));
vi.mock(import("~/browser/browserDefaults"), async (original) => ({
  ...(await original()),
  useBrowserDefaults: () => STUB_BROWSER_DEFAULTS,
  getBrowserDefaults: () => STUB_BROWSER_DEFAULTS,
}));
vi.mock(import("~/previewStateStore"), async (original) => ({
  ...(await original()),
  useThreadPreviewState: (() => ({
    activeTabId: "tab-1",
    closingTabIds: new Set<string>(),
    serverEpoch: null,
    desktopByTabId: {
      "tab-1": {
        hasWebContents: true,
        navStatus: { _tag: "Success", url: "http://example.com/", title: "Example" },
        canGoBack: false,
        canGoForward: false,
        loading: false,
        zoomFactor: 1,
        pictureInPicture: false,
        colorScheme: "system",
        audioMuted: false,
        audible: false,
      },
    },
    recentlySeenUrls: [],
    sessions: {
      "tab-1": {
        threadId: "thread-1",
        tabId: "tab-1",
        runtime: "desktop",
        navStatus: { _tag: "Success", url: "http://example.com/", title: "Example" },
        canGoBack: false,
        canGoForward: false,
        updatedAt: "2026-07-13T00:00:00.000Z",
      },
    },
  })) as never,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: (() => ({ label: "Local" })) as never,
  useEnvironmentHttpBaseUrl: () => "http://127.0.0.1:3773",
  usePrimaryEnvironmentId: () => null,
}));
vi.mock(import("./useDiscoveredLocalServers"), async (original) => ({
  ...(await original()),
  useDiscoveredLocalServers: () => [],
}));
vi.mock(import("./usePreviewSession"), async (original) => ({
  ...(await original()),
  usePreviewSession: () => {},
}));

import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { PreviewView } from "./PreviewView";

const THREAD_REF = {
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
} as const;

it("gives a desktop annotation its own voice input, with the dictation chords, as T3 does", async () => {
  // The pick stays open, so the annotation editor stays on screen.
  mocks.pickElement.mockReturnValue(new Promise(() => {}));
  await using _screen = await render(<PreviewView threadRef={THREAD_REF} tabId="tab-1" visible />);

  await page.getByRole("button", { name: "Annotate preview" }).click();

  const runtimeTabId = previewRuntimeTabId(THREAD_REF, null, "tab-1");
  await vi.waitFor(() => expect(mocks.pickElement).toHaveBeenCalledTimes(1));
  const [pickedTab, voice] = mocks.pickElement.mock.calls[0] as [
    string,
    DesktopPreviewAnnotationVoiceConfig | undefined,
  ];
  expect(pickedTab).toBe(runtimeTabId);
  expect(voice?.sessionId).toEqual(expect.any(String));
  expect(voice?.shortcuts.length).toBeGreaterThan(0);
  await expect.element(page.getByTestId("annotation-voice")).toBeInTheDocument();
  expect(mocks.mounted.at(-1)).toEqual({ tabId: runtimeTabId, sessionId: voice?.sessionId });
});
