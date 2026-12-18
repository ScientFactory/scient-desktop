import { RegistryContext } from "@effect/atom-react";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, type PreviewSessionSnapshot, ThreadId } from "@t3tools/contracts";
import { page } from "vitest/browser";
import { expect, it, vi } from "vite-plus/test";

import "../../index.css";
import { render } from "../../../test/render";
import {
  browserMiniPlayerSource,
  selectThreadPreviewMiniPlayer,
  usePreviewMiniPlayerStore,
} from "~/previewMiniPlayerStore";
import { previewStateAtom, readThreadPreviewState } from "~/previewStateStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { ThreadPreviewMiniPlayer } from "./ThreadPreviewMiniPlayer";

vi.mock("~/browser/BrowserSurfaceSlot", () => ({
  BrowserSurfaceSlot: ({ className }: { className?: string }) => (
    <div data-browser-surface className={className} />
  ),
}));
vi.mock("./previewBridge", () => ({ previewBridge: null }));

const threadRef = scopeThreadRef(EnvironmentId.make("fixture"), ThreadId.make("thread"));
const bridge = window as { desktopBridge?: unknown };

async function renderBrowserMiniPlayer(
  stack: AsyncDisposableStack,
  desktopBridge: unknown,
  position?: { readonly x: number; readonly y: number },
  size?: { readonly width: number; readonly height: number },
  width = 1000,
) {
  const previousBridge = bridge.desktopBridge;
  stack.defer(() => {
    bridge.desktopBridge = previousBridge;
  });
  bridge.desktopBridge = desktopBridge;
  const previousViewport = { width: innerWidth, height: innerHeight };
  stack.defer(() => page.viewport(previousViewport.width, previousViewport.height));
  await page.viewport(width, 700);
  const key = scopedThreadKey(threadRef);
  const previousPreview = readThreadPreviewState(threadRef);
  stack.defer(() => appAtomRegistry.set(previewStateAtom(key), previousPreview));
  appAtomRegistry.set(previewStateAtom(key), {
    ...previousPreview,
    sessions: {
      tab: {
        threadId: "thread",
        tabId: "tab",
        navStatus: { _tag: "Success", url: "https://example.org/" },
        canGoBack: false,
        canGoForward: false,
        runtime: "desktop",
        updatedAt: "2026-12-18T00:00:00.000Z",
      } as unknown as PreviewSessionSnapshot,
    },
    desktopByTabId: { tab: { hasWebContents: true } as never },
  });
  const previousMiniPlayer = usePreviewMiniPlayerStore.getState();
  stack.defer(() => usePreviewMiniPlayerStore.setState(previousMiniPlayer, true));
  usePreviewMiniPlayerStore.setState({ byThreadKey: {} });
  usePreviewMiniPlayerStore.getState().open(threadRef, browserMiniPlayerSource("tab"), position);
  if (position && size) {
    const opened = selectThreadPreviewMiniPlayer(
      usePreviewMiniPlayerStore.getState().byThreadKey,
      threadRef,
    );
    usePreviewMiniPlayerStore.getState().setRect(threadRef, opened!.content.id, { position, size });
  }
  const miniPlayer = selectThreadPreviewMiniPlayer(
    usePreviewMiniPlayerStore.getState().byThreadKey,
    threadRef,
  );
  if (!miniPlayer) throw new Error("Expected an open browser preview");
  const container = document.createElement("div");
  container.style.cssText = `width:${width}px;height:700px`;
  stack.use(
    await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <ThreadPreviewMiniPlayer
          threadRef={threadRef}
          miniPlayer={miniPlayer}
          composerOverlayElement={null}
        />
      </RegistryContext.Provider>,
      { container, router: false },
    ),
  );
  const toolbar = document.querySelector<HTMLElement>('[role="toolbar"]');
  const surface = document.querySelector<HTMLElement>("[data-browser-surface]");
  if (!toolbar || !surface) throw new Error("Expected the controls and the page slot");
  return { toolbar, surface };
}

const nativeBridge = { previewSurface: vi.fn(), getWindowZoomFactor: () => 1 };
const rectOf = (element: Element | null) => element!.getBoundingClientRect();

it("floats the controls in a bubble above a native page, which would cover a hover pill", async () => {
  await using stack = new AsyncDisposableStack();
  const { toolbar, surface } = await renderBrowserMiniPlayer(stack, nativeBridge, {
    x: 100,
    y: 300,
  });
  const bubble = rectOf(toolbar);
  const slot = rectOf(surface);
  const frame = rectOf(document.querySelector("[data-preview-mini-player]"));

  // Nothing hovers it: a native page takes the pointer.
  expect(getComputedStyle(toolbar).opacity).toBe("1");
  expect(getComputedStyle(toolbar).pointerEvents).not.toBe("none");
  await expect.element(page.getByRole("button", { name: "Close floating preview" })).toBeVisible();
  // The page keeps the whole frame, so it keeps its source's shape.
  expect([slot.top, slot.height]).toEqual([frame.top, frame.height]);
  // The native page is laid out from the slot, so the bubble stays wholly outside it.
  expect(bubble.bottom).toBeLessThan(slot.top);
  expect(bubble.right).toBe(slot.right);
});

it("puts the bubble below a frame at the top, where there is no room above it", async () => {
  await using stack = new AsyncDisposableStack();
  const { toolbar, surface } = await renderBrowserMiniPlayer(stack, nativeBridge);
  const bubble = rectOf(toolbar);
  const slot = rectOf(surface);

  expect(bubble.top).toBeGreaterThan(slot.bottom);
  expect(bubble.right).toBe(slot.right);
});

it("keeps the bubble on screen over a frame too tall for it on either side", async () => {
  await using stack = new AsyncDisposableStack();
  const { toolbar, surface } = await renderBrowserMiniPlayer(
    stack,
    nativeBridge,
    { x: 12, y: 12 },
    { width: 1082, height: 676 },
    1200,
  );
  const bubble = rectOf(toolbar);
  const slot = rectOf(surface);
  const frame = rectOf(document.querySelector("[data-preview-mini-player]"));

  expect(frame.height).toBeGreaterThan(700 - 2 * 38);
  expect(bubble.top).toBeGreaterThanOrEqual(0);
  // The page gives up only the strip the bubble still needs, and keeps the 6px gap.
  expect(slot.top - bubble.bottom).toBe(6);
  expect(slot.bottom).toBe(frame.bottom);
});

it("keeps the hover pill over an in-page browser", async () => {
  await using stack = new AsyncDisposableStack();
  const { toolbar, surface } = await renderBrowserMiniPlayer(stack, undefined);

  expect(getComputedStyle(toolbar).opacity).toBe("0");
  const frame = document.querySelector("[data-preview-mini-player]")!.getBoundingClientRect();
  expect(surface.getBoundingClientRect().top).toBe(frame.top);
});
