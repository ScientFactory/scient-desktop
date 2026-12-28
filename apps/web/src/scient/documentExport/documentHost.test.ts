import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScientDocumentHostRequest } from "@t3tools/contracts/scientDocumentHost";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ThreadRightPanelState } from "~/rightPanelStore";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  renderHtmlPdf: vi.fn(),
  renderDocumentPagePdfForHost: vi.fn(),
  openScient: vi.fn(),
  openFile: vi.fn(),
  byThreadKey: {} as Record<string, ThreadRightPanelState>,
}));
vi.mock("~/components/preview/previewBridge", () => ({
  previewBridge: { renderHtmlPdf: mocks.renderHtmlPdf },
}));
vi.mock("./documentPagePdf", () => ({
  renderDocumentPagePdfForHost: mocks.renderDocumentPagePdfForHost,
}));
vi.mock("~/rightPanelStore", () => ({ useRightPanelStore: { getState: () => mocks } }));
vi.mock("~/assets/assetUrls", () => ({
  resolveAssetUrl: (base: string, path: string) => (path.startsWith("/") ? `${base}${path}` : null),
}));
vi.mock("~/state/environments", () => ({
  useEnvironments: () => ({ environments: [] }),
  useEnvironmentHttpBaseUrl: () => null,
}));
vi.mock("~/state/scientDocumentPdf", () => ({ scientDocumentPdfEnvironment: {} }));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: vi.fn() }));
import { executeScientDocumentHostRequest } from "./documentHost";

const environmentId = EnvironmentId.make("documents-host");
const threadId = ThreadId.make("background-build");
const request = (operation: ScientDocumentHostRequest["operation"], input: unknown) =>
  ({
    requestId: "build-1",
    threadId,
    timeoutMs: 15_000,
    operation,
    input,
  }) as ScientDocumentHostRequest;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.byThreadKey = {};
});

describe("controlled document host", () => {
  it("rejects missing connection or invalid signed source before invoking the renderer", async () => {
    await expect(
      executeScientDocumentHostRequest(
        environmentId,
        null,
        request("documentPdfRender", { assetRelativeUrl: "/asset" }),
      ),
    ).rejects.toThrow("unavailable");
    await expect(
      executeScientDocumentHostRequest(
        environmentId,
        "http://localhost:3773",
        request("documentPdfRender", { assetRelativeUrl: "https://external.example" }),
      ),
    ).rejects.toThrow("invalid");
    expect(mocks.renderHtmlPdf).not.toHaveBeenCalled();
  });
  it.each([{ path: "papers/other-chapter.tex", root: "papers/main.tex" }])(
    "leaves an open document at $path and its pending reveal untouched",
    async ({ path, root }) => {
      const panel: ThreadRightPanelState = {
        isOpen: true,
        activeSurfaceId: "file:notes.md",
        surfaces: [
          {
            id: "file:notes.md",
            kind: "file",
            relativePath: "notes.md",
            revealLine: null,
            revealRequestId: 0,
          },
          {
            id: `file:${path}`,
            kind: "file",
            relativePath: path,
            revealLine: 42,
            revealRequestId: 7,
            latexRootRelativePath: root,
          },
        ],
      };
      mocks.byThreadKey[scopedThreadKey({ environmentId, threadId })] = panel;
      await executeScientDocumentHostRequest(
        environmentId,
        null,
        request("documentLatexPresent", {
          sourcePath: "papers/chapter.tex",
          rootSourcePath: "papers/main.tex",
        }),
      );
      expect(mocks.openFile).not.toHaveBeenCalled();
      expect(mocks.byThreadKey[scopedThreadKey({ environmentId, threadId })]).toBe(panel);
    },
  );

  it("presents a new document even when the same path is open in another thread", async () => {
    mocks.byThreadKey[scopedThreadKey({ environmentId, threadId: ThreadId.make("other-thread") })] =
      {
        isOpen: true,
        activeSurfaceId: "file:papers/main.tex",
        surfaces: [
          {
            id: "file:papers/main.tex",
            kind: "file",
            relativePath: "papers/main.tex",
            revealLine: null,
            revealRequestId: 0,
          },
        ],
      };
    await executeScientDocumentHostRequest(
      environmentId,
      null,
      request("documentLatexPresent", {
        sourcePath: "papers/main.tex",
        rootSourcePath: "papers/main.tex",
      }),
    );
    expect(mocks.openFile).toHaveBeenCalledExactlyOnceWith(
      { environmentId, threadId },
      "papers/main.tex",
      undefined,
      { latexPreviewMode: "split", latexRootRelativePath: "papers/main.tex" },
    );
  });
});
