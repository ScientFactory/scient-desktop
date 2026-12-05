import { RegistryContext } from "@effect/atom-react";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  applyPreviewServerEvent,
  previewStateAtom,
  readThreadPreviewState,
} from "~/previewStateStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import "../../index.css";
import { page } from "vitest/browser";
import { render as _fixtureRender, type Screen, act } from "../../../test/render";
import {
  type DeviceServiceState,
  EnvironmentId,
  ThreadId,
  PreviewTabId,
  FILL_PREVIEW_VIEWPORT,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useState } from "react";

import { expect, it, vi } from "vite-plus/test";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type PreviewMiniPlayerSource,
  selectThreadPreviewMiniPlayer,
  usePreviewMiniPlayerStore,
} from "~/previewMiniPlayerStore";
import type { PreviewStaticImageSurfaceDescriptor } from "~/previewStaticImageSurface";
import { deviceEnvironment } from "../../state/device";
import { ChatCanvas } from "../chat/ChatCanvas";
import { ComposerCommandMenuLayer } from "../chat/ComposerCommandMenuLayer";
import { createChatCanvasStore } from "../chat/canvasStore";
import { ThreadPreviewMiniPlayer, useThreadPreviewCanvasSource } from "./ThreadPreviewMiniPlayer";

const mocks = vi.hoisted(() => ({
  openArtifact: vi.fn(),
  openBrowser: vi.fn(),
}));
vi.mock("~/browser/BrowserSurfaceSlot", () => ({
  BrowserSurfaceSlot: () => <div data-browser-surface />,
}));
vi.mock("./StaticAssetImageSurface", () => ({
  StaticAssetImageSurface: () => <div data-artifact-surface />,
}));
vi.mock("./StaticImageActionButtons", () => ({
  StaticImageCopyButton: () => null,
  StaticImageDownloadButton: () => null,
}));
vi.mock("~/assets/assetUrls", () => ({ useAssetUrlState: () => ({ _tag: "Pending" }) }));
vi.mock("./previewBridge", () => ({ previewBridge: null }));
vi.mock(import("../device/DeviceStreamView"), () => ({
  DeviceStreamView: (({ viewId }: { viewId: string }) => (
    <div data-testid="stream" data-view-id={viewId} />
  )) as never,
}));

const threadRef = scopeThreadRef(EnvironmentId.make("fixture"), ThreadId.make("thread"));
const artifact: PreviewStaticImageSurfaceDescriptor = {
  surfaceId: "figure",
  label: "Figure",
  fileName: "figure.png",
  mediaType: "image/png",
  sourcePath: "figure.png",
  resource: { _tag: "workspace-file", cwd: "/fixture", relativePath: "figure.png" },
};

const defaultThreadRef = threadRef;
const phone: PreviewMiniPlayerSource = {
  kind: "device",
  hostId: "local",
  deviceId: "phone",
  platform: "ios",
  name: "Phone",
};

function Harness({ threadRef = defaultThreadRef }: { readonly threadRef?: ScopedThreadRef }) {
  const [store] = useState(createChatCanvasStore);
  const miniPlayer = usePreviewMiniPlayerStore((state) =>
    selectThreadPreviewMiniPlayer(state.byThreadKey, threadRef),
  );
  const preview = useThreadPreviewCanvasSource(threadRef, miniPlayer);
  return (
    <ChatCanvas
      store={store}
      rightPanelOpen={false}
      threadRef={threadRef}
      preview={preview}
      composerOverlayElement={null}
    >
      {miniPlayer ? (
        <ThreadPreviewMiniPlayer threadRef={threadRef} miniPlayer={miniPlayer} />
      ) : null}
    </ChatCanvas>
  );
}

async function _setupFixture0(_fixture: _Fixture) {
  const previousViewport = { width: innerWidth, height: innerHeight };
  _fixture.stack.defer(() => page.viewport(previousViewport.width, previousViewport.height));
  await page.viewport(1000, 700);
  const previousPreview = readThreadPreviewState(threadRef);
  _fixture.stack.defer(() =>
    appAtomRegistry.set(previewStateAtom(scopedThreadKey(threadRef)), previousPreview),
  );
  const previousMiniPlayer = usePreviewMiniPlayerStore.getState();
  _fixture.stack.defer(() => usePreviewMiniPlayerStore.setState(previousMiniPlayer, true));
  _fixture.stack.use(
    vi
      .spyOn(useRightPanelStore.getState(), "openScientArtifact")
      .mockImplementation(mocks.openArtifact),
  );
  _fixture.stack.use(
    vi.spyOn(useRightPanelStore.getState(), "openBrowser").mockImplementation(mocks.openBrowser),
  );
  mocks.openArtifact.mockReset();
  mocks.openBrowser.mockReset();
  usePreviewMiniPlayerStore.setState({ byThreadKey: {} });
  _fixture.container = document.createElement("div");
  _fixture.container.style.cssText = "width:1000px;height:700px";
  document.body.append(_fixture.container);
  _fixture.root0 = _fixture.stack.use(
    await _fixtureRender(null, { container: _fixture.container, router: false }),
  );
}
async function _cleanupFixture1(_fixture: _Fixture) {
  await act(async () => await _fixture.root0.unmount());
  _fixture.container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
}
const render = async (_fixture: _Fixture) => {
  const miniPlayer = selectThreadPreviewMiniPlayer(
    usePreviewMiniPlayerStore.getState().byThreadKey,
    threadRef,
  );
  await act(async () => {
    await _fixture.root0.rerender(
      <RegistryContext.Provider value={appAtomRegistry}>
        {miniPlayer ? (
          <ThreadPreviewMiniPlayer
            key={
              Object.keys(readThreadPreviewState(threadRef).sessions).length ? "ready" : "pending"
            }
            threadRef={threadRef}
            miniPlayer={miniPlayer}
            composerOverlayElement={null}
          />
        ) : null}
      </RegistryContext.Provider>,
    );
    await Promise.resolve();
  });
};
const player = () => document.querySelector<HTMLElement>("[data-preview-mini-player]");
async function key(target: Element, key: string) {
  await act(() => target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
}

it("measures and mounts a browser surface when its session arrives after the first render", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  await _setupFixture0(_fixture);

  usePreviewMiniPlayerStore.getState().open(threadRef, { kind: "browser", tabId: "browser" });
  await render(_fixture);
  expect(player()).toBeNull();
  await act(() =>
    applyPreviewServerEvent(threadRef, {
      type: "opened",
      threadId: threadRef.threadId,
      tabId: PreviewTabId.make("browser"),
      snapshot: {
        threadId: threadRef.threadId,
        tabId: PreviewTabId.make("browser"),
        viewport: FILL_PREVIEW_VIEWPORT,
        navStatus: { _tag: "Success", url: "about:blank", title: "" },
        canGoBack: false,
        canGoForward: false,
        updatedAt: "2026-10-20T00:00:00.000Z",
      },
      serverEpoch: "fixture-epoch",
      revision: 1,
      createdAt: "2026-10-20T00:00:00.000Z",
    }),
  );
  await render(_fixture);
  expect(_fixture.container.querySelector("[data-browser-surface]")).not.toBeNull();
  expect(parseFloat(player()!.style.top) + parseFloat(player()!.style.height)).toBeLessThanOrEqual(
    500,
  );
  (page.getByRole("toolbar").element() as HTMLElement).focus();
  await page.getByRole("button", { name: "Close floating preview" }).click();
  await render(_fixture);
  expect(player()).toBeNull();
  expect(
    selectThreadPreviewMiniPlayer(usePreviewMiniPlayerStore.getState().byThreadKey, threadRef),
  ).toBeNull();
});

it("keeps artifact sizing independent and supports keyboard move, resize, and panel handoff", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  await _setupFixture0(_fixture);

  usePreviewMiniPlayerStore.getState().openArtifact(threadRef, artifact);
  await render(_fixture);
  expect(_fixture.container.querySelector("[data-artifact-surface]")).toBeNull();
  expect(document.querySelector("[data-artifact-surface]")).not.toBeNull();
  const originalX = parseFloat(player()!.style.left);
  const originalHeight = player()!.style.height;
  await key(document.querySelector('[role="toolbar"]')!, "ArrowRight");
  await render(_fixture);
  expect(parseFloat(player()!.style.left)).toBe(originalX + 8);
  await key(document.querySelector('[data-preview-mini-player-resize="east"]')!, "ArrowRight");
  await render(_fixture);
  expect(player()!.style.width).toBe("412px");
  expect(player()!.style.height).toBe(originalHeight);
  await act(() =>
    document
      .querySelector<HTMLButtonElement>('[aria-label="Open preview in right panel"]')!
      .click(),
  );
  await render(_fixture);
  expect(mocks.openArtifact).toHaveBeenCalledWith(threadRef, artifact);
  expect(mocks.openBrowser).not.toHaveBeenCalled();
  expect(player()).toBeNull();
});

it("closes the shared floating surface with Escape without leaving a portal behind", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  await _setupFixture0(_fixture);

  usePreviewMiniPlayerStore.getState().openArtifact(threadRef, artifact);
  await render(_fixture);
  await key(document.querySelector('[role="toolbar"]')!, "Escape");
  await render(_fixture);
  expect(player()).toBeNull();
});

it("ends a resize whose release never reached its handle", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  await _setupFixture0(_fixture);

  usePreviewMiniPlayerStore.getState().openArtifact(threadRef, artifact);
  await render(_fixture);
  const handle = document.querySelector<HTMLElement>('[data-preview-mini-player-resize="east"]')!;
  const point = (type: string, x: number, buttons: number) =>
    act(() =>
      handle.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          button: type === "pointermove" ? -1 : 0,
          buttons,
          clientX: x,
          clientY: 300,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
  const width = () => parseFloat(player()!.style.width);
  const start = width();

  await point("pointerdown", 500, 1);
  await point("pointermove", 540, 1);
  await render(_fixture);
  expect(width()).toBe(start + 40);
  // A buttonless move is all that is left of a release over a native view or another window.
  await point("pointermove", 560, 0);
  await point("pointermove", 620, 1);
  await render(_fixture);
  expect(width()).toBe(start + 40);

  await point("pointerdown", 540, 1);
  await act(() => window.dispatchEvent(new Event("blur")));
  await point("pointermove", 640, 1);
  await render(_fixture);
  expect(width()).toBe(start + 40);
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    container: undefined! as HTMLDivElement,
    stack,
    cleanup,
    root0: undefined! as Screen,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;

it("keeps one stream when switching between threads floating the same device", async () => {
  using _state = vi
    .spyOn(deviceEnvironment, "state")
    .mockReturnValue(Atom.make<AsyncResult.AsyncResult<DeviceServiceState>>(AsyncResult.initial()));
  const otherThreadRef = scopeThreadRef(threadRef.environmentId, ThreadId.make("thread-2"));
  using _store = {
    [Symbol.dispose]: () => {
      usePreviewMiniPlayerStore.getState().removeThread(threadRef);
      usePreviewMiniPlayerStore.getState().removeThread(otherThreadRef);
    },
  };
  usePreviewMiniPlayerStore.getState().open(threadRef, phone);
  usePreviewMiniPlayerStore.getState().open(otherThreadRef, phone);
  const harness = (ref: ScopedThreadRef) => (
    <RegistryContext.Provider value={appAtomRegistry}>
      <Harness threadRef={ref} />
    </RegistryContext.Provider>
  );
  const container = document.createElement("div");
  container.style.cssText = "display:flex;position:fixed;inset:0;width:1200px;height:800px";
  await using screen = await _fixtureRender(harness(threadRef), { container });
  const viewId = () => screen.getByTestId("stream").element().getAttribute("data-view-id");
  const first = viewId();

  // The stream session is keyed by view, so a new view id reconnects the device.
  await screen.rerender(harness(otherThreadRef));
  expect(viewId()).toBe(first);
});

it("paints the composer suggestion menu over the floating player", async () => {
  using _state = vi
    .spyOn(deviceEnvironment, "state")
    .mockReturnValue(Atom.make<AsyncResult.AsyncResult<DeviceServiceState>>(AsyncResult.initial()));
  using _store = {
    [Symbol.dispose]: () => usePreviewMiniPlayerStore.getState().removeThread(threadRef),
  };
  usePreviewMiniPlayerStore.getState().open(threadRef, phone);
  const container = document.createElement("div");
  container.style.cssText = "display:flex;height:100vh";
  const composer = document.createElement("div");
  composer.dataset.chatComposerForm = "true";
  composer.style.cssText =
    "position:fixed;left:0;right:0;bottom:0;height:80px;--chat-composer-drawer-inset:0rem";
  document.body.append(composer);
  using _composer = { [Symbol.dispose]: () => composer.remove() };
  await using screen = await _fixtureRender(
    <RegistryContext.Provider value={appAtomRegistry}>
      <Harness />
      <ComposerCommandMenuLayer anchor={composer}>
        <div data-testid="menu" style={{ height: 600 }} />
      </ComposerCommandMenuLayer>
    </RegistryContext.Provider>,
    { container },
  );
  const player = screen.container.querySelector<HTMLElement>("[data-preview-mini-player]")!;
  const menu = document.querySelector<HTMLElement>("[data-testid=menu]")!;
  const a = player.getBoundingClientRect();
  const b = menu.getBoundingClientRect();
  const x = (Math.max(a.left, b.left) + Math.min(a.right, b.right)) / 2;
  const y = (Math.max(a.top, b.top) + Math.min(a.bottom, b.bottom)) / 2;
  expect(x).toBeLessThan(Math.min(a.right, b.right));
  expect(menu.contains(document.elementFromPoint(x, y))).toBe(true);
});
