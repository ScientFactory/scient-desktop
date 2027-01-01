import { RegistryContext } from "@effect/atom-react";
import { useRightPanelStore } from "~/rightPanelStore";
import { previewStateAtom, readThreadPreviewState } from "~/previewStateStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import "../../index.css";
import { page } from "vitest/browser";
import { render } from "../../../test/render";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { expect, it, vi } from "vite-plus/test";
import { selectThreadPreviewMiniPlayer, usePreviewMiniPlayerStore } from "~/previewMiniPlayerStore";
import type { PreviewStaticImageSurfaceDescriptor } from "~/previewStaticImageSurface";
import { ThreadPreviewMiniPlayer } from "./ThreadPreviewMiniPlayer";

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

// SCIENT-FORK:START — resize handles follow screen axes, the toolbar follows reading direction.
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
// SCIENT-FORK:END
