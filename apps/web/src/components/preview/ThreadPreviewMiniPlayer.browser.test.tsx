import { RegistryContext } from "@effect/atom-react";
import { useRightPanelStore } from "~/rightPanelStore";
import { previewStateAtom, readThreadPreviewState } from "~/previewStateStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import "../../index.css";
import { page } from "vitest/browser";
import { render as _fixtureRender, type Screen, act } from "../../../test/render";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { expect, it, vi } from "vite-plus/test";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { selectThreadPreviewMiniPlayer, usePreviewMiniPlayerStore } from "~/previewMiniPlayerStore";
import type { PreviewStaticImageSurfaceDescriptor } from "~/previewStaticImageSurface";
import { ThreadPreviewMiniPlayer } from "./ThreadPreviewMiniPlayer";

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

// SCIENT-FORK:START — resize handles right to left; needs this file's fixture.
// Resize handles are named by compass side and resize along screen axes, so a west handle stays on
// the left in a right-to-left interface.
it("keeps each resize handle on its compass side right to left", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  await _setupFixture0(_fixture);
  document.documentElement.dir = "rtl";
  _fixture.cleanup.defer(() => document.documentElement.removeAttribute("dir"));

  usePreviewMiniPlayerStore.getState().openArtifact(threadRef, artifact);
  await render(_fixture);
  const frame = player()!.getBoundingClientRect();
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
});

// The controls sit at the frame's reading end, top left in a right-to-left interface, and stay
// inside the frame.
it("keeps the floating preview's controls inside its frame right to left", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  await _setupFixture0(_fixture);
  document.documentElement.dir = "rtl";
  _fixture.cleanup.defer(() => document.documentElement.removeAttribute("dir"));

  usePreviewMiniPlayerStore.getState().openArtifact(threadRef, artifact);
  await render(_fixture);
  const frame = player()!.getBoundingClientRect();
  const controls = document.querySelector('[role="toolbar"]')!.getBoundingClientRect();
  expect(controls.left).toBeGreaterThanOrEqual(frame.left);
  expect(controls.right).toBeLessThanOrEqual(frame.left + frame.width / 2);
});
// SCIENT-FORK:END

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
