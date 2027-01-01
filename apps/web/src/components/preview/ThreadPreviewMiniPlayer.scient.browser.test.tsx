import { RegistryContext } from "@effect/atom-react";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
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
import type { PreviewStaticImageSurfaceDescriptor } from "~/previewStaticImageSurface";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { ThreadPreviewMiniPlayer } from "./ThreadPreviewMiniPlayer";

vi.mock("~/browser/BrowserSurfaceSlot", () => ({
  BrowserSurfaceSlot: ({ className, visible }: { className?: string; visible: boolean }) => (
    <div data-browser-surface data-shown={visible} className={className} />
  ),
}));
vi.mock("./previewBridge", () => ({ previewBridge: null }));
vi.mock("./StaticAssetImageSurface", () => ({
  StaticAssetImageSurface: () => <div data-artifact-surface />,
}));
vi.mock("./StaticImageActionButtons", () => ({
  StaticImageCopyButton: () => null,
  StaticImageDownloadButton: () => null,
}));
vi.mock("~/assets/assetUrls", () => ({ useAssetUrlState: () => ({ _tag: "Pending" }) }));

const threadRef = scopeThreadRef(EnvironmentId.make("fixture"), ThreadId.make("thread"));
const bridge = window as { desktopBridge?: unknown };

async function renderBrowserMiniPlayer(
  stack: AsyncDisposableStack,
  desktopBridge: unknown,
  position?: { readonly x: number; readonly y: number },
  size?: { readonly width: number; readonly height: number },
  width = 1000,
  asleep = false,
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
        ...(asleep ? { asleep } : {}),
        updatedAt: "2026-12-18T00:00:00.000Z",
      } as unknown as PreviewSessionSnapshot,
    },
    desktopByTabId: asleep ? {} : { tab: { hasWebContents: true } as never },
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

// regression: the page waited to be on show, and the slot waited for the page.
it("shows the slot of a tab asleep since a restart, which its page waits for", async () => {
  await using stack = new AsyncDisposableStack();
  const { surface } = await renderBrowserMiniPlayer(
    stack,
    nativeBridge,
    undefined,
    undefined,
    1000,
    true,
  );
  expect(surface.dataset.shown).toBe("true");
});

const artifact: PreviewStaticImageSurfaceDescriptor = {
  surfaceId: "figure",
  label: "Figure",
  fileName: "figure.png",
  mediaType: "image/png",
  sourcePath: "figure.png",
  resource: { _tag: "workspace-file", cwd: "/fixture", relativePath: "figure.png" },
};

// Resize handles follow screen axes; the toolbar follows reading direction.
it("keeps resize handles on their compass sides and controls inside the left half in RTL", async () => {
  await using stack = new AsyncDisposableStack();
  const previousViewport = { width: innerWidth, height: innerHeight };
  stack.defer(() => page.viewport(previousViewport.width, previousViewport.height));
  await page.viewport(1000, 700);
  const previousPreview = readThreadPreviewState(threadRef);
  stack.defer(() =>
    appAtomRegistry.set(previewStateAtom(scopedThreadKey(threadRef)), previousPreview),
  );
  const previousMiniPlayer = usePreviewMiniPlayerStore.getState();
  stack.defer(() => usePreviewMiniPlayerStore.setState(previousMiniPlayer, true));
  using _artifact = vi
    .spyOn(useRightPanelStore.getState(), "openScientArtifact")
    .mockImplementation(() => {});
  using _browser = vi
    .spyOn(useRightPanelStore.getState(), "openBrowser")
    .mockImplementation(() => {});
  usePreviewMiniPlayerStore.setState({ byThreadKey: {} });
  document.documentElement.dir = "rtl";
  using _direction = { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
  usePreviewMiniPlayerStore.getState().openArtifact(threadRef, artifact);
  const miniPlayer = selectThreadPreviewMiniPlayer(
    usePreviewMiniPlayerStore.getState().byThreadKey,
    threadRef,
  );
  if (!miniPlayer) throw new Error("Expected an open artifact preview");
  const container = document.createElement("div");
  container.style.cssText = "width:1000px;height:700px";
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <ThreadPreviewMiniPlayer
        threadRef={threadRef}
        miniPlayer={miniPlayer}
        composerOverlayElement={null}
      />
    </RegistryContext.Provider>,
    // The preview is positioned relative to this fixed-size container.
    { container, router: false },
  );
  const frame = document.querySelector("[data-preview-mini-player]")!.getBoundingClientRect();
  const centreX = (direction: string) => {
    const box = document
      .querySelector(`[data-preview-mini-player-resize="${direction}"]`)!
      .getBoundingClientRect();
    return box.left + box.width / 2;
  };
  for (const direction of ["west", "northwest", "southwest"]) {
    expect(centreX(direction)).toBeCloseTo(frame.left, 0);
  }
  for (const direction of ["east", "northeast", "southeast"]) {
    expect(centreX(direction)).toBeCloseTo(frame.right, 0);
  }
  // Each corner's cursor points along the diagonal it resizes; opposite corners share one.
  const cursor = (direction: string) =>
    getComputedStyle(document.querySelector(`[data-preview-mini-player-resize="${direction}"]`)!)
      .cursor;
  for (const direction of ["northwest", "southeast"]) expect(cursor(direction)).toBe("nwse-resize");
  for (const direction of ["northeast", "southwest"]) expect(cursor(direction)).toBe("nesw-resize");
  const controls = document.querySelector('[role="toolbar"]')!.getBoundingClientRect();
  expect(controls.left).toBeGreaterThanOrEqual(frame.left);
  expect(controls.right).toBeLessThanOrEqual(frame.left + frame.width / 2);
});
