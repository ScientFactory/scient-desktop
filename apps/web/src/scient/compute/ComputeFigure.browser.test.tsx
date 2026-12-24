import { render as _fixtureRender, act } from "../../../test/render";

import { describe, expect, it, vi } from "vite-plus/test";
import {
  ComputeProjectId,
  ComputeSessionId,
  ComputeExecutionId,
} from "@t3tools/contracts/scient-compute";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AssetResource } from "@t3tools/contracts/assets";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AssetUrlState } from "~/assets/assetUrls";
import type { ComputeFigurePresentation } from "./computeFigurePresentation";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  copy: vi.fn(),
  download: vi.fn(),
  native: vi.fn(),
  open: vi.fn(),
  float: vi.fn(),
  retry: vi.fn(),
  save: vi.fn(),
  toast: vi.fn(),
}));
let asset: AssetUrlState;
vi.mock("~/assets/assetUrls", () => ({
  useAssetUrlState: () => asset,
  useAssetUrlRefresh: (env: EnvironmentId, resource: AssetResource | null) => () =>
    mocks.refresh(env, resource),
}));
vi.mock("~/components/preview/staticImageActions", () => ({
  copyStaticImage: mocks.copy,
  downloadStaticImage: mocks.download,
}));
vi.mock("./ComputeOutputViewDownload", () => ({ downloadComputeNativeFigure: mocks.native }));
vi.mock("~/scient/artifacts/staticArtifactViewerActions", () => ({
  openStaticArtifactInPanel: mocks.open,
  toggleStaticArtifactFloating: mocks.float,
}));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => mocks.save }));
vi.mock("~/components/ui/toast", () => ({
  toastManager: { add: mocks.toast },
  stackedThreadToast: (toast: unknown) => toast,
}));
vi.mock("~/previewMiniPlayerStore", () => ({
  usePreviewMiniPlayerStore: (select: (state: unknown) => unknown) => select({ byThreadKey: {} }),
  selectThreadPreviewMiniPlayer: () => null,
}));

import { ComputeFigure } from "./ComputeFigure";

const environmentId = EnvironmentId.make("remote-host");
const threadRef = {} as ScopedThreadRef;
function figure(hash = "sha256:one", native = false): ComputeFigurePresentation {
  const resource = {
    _tag: "compute-output" as const,
    projectId: ComputeProjectId.make("project"),
    sessionId: ComputeSessionId.make("session"),
    executionId: ComputeExecutionId.make("execution"),
    contentHash: hash,
  };
  const inline = {
    surfaceId: `snapshot:${hash}`,
    contentKey: hash,
    resource,
    label: "Figure 1",
    fileName: "figure-1.png",
    mediaType: "image/png" as const,
    sourcePath: "plot.m",
  };
  return {
    inline,
    viewer: { ...inline, surfaceId: "following:figure-1" },
    reference: {
      _tag: "snapshot",
      projectId: resource.projectId,
      sessionId: resource.sessionId,
      executionId: resource.executionId,
      contentHash: hash,
    },
    nativeDownload: native
      ? {
          resource: { ...resource, contentHash: "sha256:native" },
          fileName: "figure-1.fig",
          byteLength: 16,
        }
      : null,
    saveTargets: [
      { format: "PNG", kind: "image", contentHash: hash, relativePath: "figures/plot.png" },
      {
        format: "PDF",
        kind: "resource",
        contentHash: "sha256:pdf",
        relativePath: "figures/plot.pdf",
      },
    ],
  };
}
async function _setupFixture0(_fixture: _Fixture) {
  vi.clearAllMocks();
  const pixels = document.createElement("canvas");
  pixels.width = 640;
  pixels.height = 480;
  _fixture.imageUrl = pixels.toDataURL("image/png");
  asset = {
    _tag: "Success",
    url: _fixture.imageUrl,
    expiresAt: 1000,
    refresh: mocks.retry,
  };
  mocks.refresh.mockResolvedValue("https://synthetic.test/refreshed");
}
async function _cleanupFixture1(_fixture: _Fixture) {
  vi.unstubAllGlobals();
}
async function fixture(_fixture: _Fixture, initial = figure()) {
  const container = document.createElement("div");
  document.body.append(container);
  const holdLoad = (event: Event) => {
    if (event.target instanceof HTMLImageElement && !_fixture.readyImages.has(event.target)) {
      event.stopImmediatePropagation();
    }
  };
  container.addEventListener("load", holdLoad, true);
  _fixture.stack.defer(() => container.removeEventListener("load", holdLoad, true));
  const root = _fixture.stack.use(
    await _fixtureRender(null, { container: container, router: false }),
  );
  const render = async (presentation = initial) => {
    await act(
      async () =>
        await root.rerender(
          <ComputeFigure
            presentation={presentation}
            environmentId={environmentId}
            cwd="/project"
            threadRef={threadRef}
          />,
        ),
    );
  };
  await render();
  return { container, render };
}
function button(label: string, scope: ParentNode = document) {
  const result = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.getAttribute("aria-label") === label || item.textContent === label,
  );
  if (!result) throw new Error(`Missing button: ${label}`);
  return result;
}
async function loaded(_fixture: _Fixture, container: HTMLElement) {
  const img = container.querySelector("img")!;
  await img.decode();
  expect(img.naturalWidth).toBe(640);
  expect(img.naturalHeight).toBe(480);
  _fixture.readyImages.add(img);
  await act(() => {
    const decodedSource = img.src;
    img.src = decodedSource;
  });
  await vi.waitFor(() => expect(button("View Figure 1", container).disabled).toBe(false));
  return img;
}
async function menu() {
  await act(() => button("More image actions").click());
}
async function choose(label: string) {
  const item = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find(
    (item) => item.textContent === label,
  );
  if (!item) throw new Error(`Missing action: ${label}`);
  await act(() => item.click());
}

describe("compute figure presentation", () => {
  it("keeps a historical viewer on its immutable snapshot", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const original = figure();
    const presentation = { ...original, viewer: original.inline };
    const { container } = await fixture(_fixture, presentation);
    await loaded(_fixture, container);
    await act(() => button("View Figure 1").click());
    expect(mocks.open).toHaveBeenCalledWith(threadRef, presentation.inline);
  });

  it("keeps original and native downloads usable after preview failure and resolves each exact resource on demand", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const presentation = figure("sha256:one", true);
    const { container } = await fixture(_fixture, presentation);
    await act(() => container.querySelector("img")!.dispatchEvent(new Event("error")));
    expect(mocks.refresh).not.toHaveBeenCalled();
    await menu();
    await choose("Download MATLAB FIG");
    expect(mocks.refresh).toHaveBeenCalledWith(
      environmentId,
      presentation.nativeDownload!.resource,
    );
    expect(mocks.native).toHaveBeenCalledWith(
      "https://synthetic.test/refreshed",
      presentation.nativeDownload,
    );
    await menu();
    await choose("Download original");
    expect(mocks.refresh).toHaveBeenCalledWith(environmentId, presentation.inline.resource);
    expect(mocks.download).toHaveBeenCalledWith("https://synthetic.test/refreshed", "figure-1.png");
  });
  it("saves the shown figure and its PDF into the project and names the saved file", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    mocks.save.mockResolvedValue({
      _tag: "Success",
      value: { relativePath: "figures/plot-2.pdf" },
    });
    const { container } = await fixture(_fixture);
    await loaded(_fixture, container);
    await menu();
    expect(document.body.textContent).toContain("Save PNG to project");
    await choose("Save PDF to project");
    await vi.waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Saved figures/plot-2.pdf" }),
      ),
    );
    expect(mocks.save).toHaveBeenCalledWith({
      environmentId,
      input: {
        cwd: "/project",
        sessionId: "session",
        executionId: "execution",
        contentHash: "sha256:pdf",
        kind: "resource",
        relativePath: "figures/plot.pdf",
      },
    });
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    imageUrl: "",
    readyImages: new WeakSet<HTMLImageElement>(),
    stack,
    cleanup,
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
