import "../../index.css";
import { act, render } from "../../../test/render";
import {
  ArtifactAuthority,
  ArtifactId,
  ArtifactRevisionId,
  BindingGeneration,
  LogicalDocumentKey,
  PdfSourceDescriptor,
  type PdfSourceActions,
  type PdfSourceResolution,
  type PdfSourceResolver,
} from "@scientfactory/document-artifacts";
import { StrictMode } from "react";
import { page } from "vite-plus/test/browser";

import { expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  readPresentation: (): ReturnType<typeof presentation> | null => null,
}));

vi.mock("./useScientPdfReader", () => ({
  useScientPdfReader: () => ({
    state: {
      error: null,
      findCount: { current: 0, total: 0 },
      findPhase: "idle",
      loadedSourceUrl: mocks.readPresentation()?.sourceUrl,
      outline: [],
      page: 1,
      pageCount: 1,
      passwordReason: null,
      phase: "ready",
      progress: 1,
      rotation: 0,
      scale: 1,
      scanned: false,
      updateError: null,
      updating: false,
    },
    presentation: mocks.readPresentation(),
    presentationCurrent: true,
    runtimeRef: { current: null },
    closeSearch: vi.fn(),
    findAgain: vi.fn(),
    goToDestination: vi.fn(),
    goToPage: vi.fn(),
    goToSyncPoint: vi.fn(),
    prepareSearch: vi.fn(),
    rotate: vi.fn(),
    setSearchQuery: vi.fn(),
    setZoom: vi.fn(),
    setZoomMode: vi.fn(),
    submitPassword: vi.fn(),
    syncPointFromClient: vi.fn(() => null),
  }),
}));
vi.mock("./pdfCopyAnalytics", () => ({
  observePdfCopy: (_environmentId: string, run: () => Promise<unknown>) => run(),
}));
vi.mock("./pdfSaveCopyNotification", () => ({
  announcePdfSaveCopyResult: () => ({ refreshSource: false }),
}));

import { ScientPdfReader } from "./ScientPdfReader";
import { pdfReaderSessionDocumentKey } from "./pdfReaderSessionStore";

const authority = ArtifactAuthority.make("presentation-action-environment");
const logicalDocumentKey = LogicalDocumentKey.make("presentation-action-document");
const documentKey = pdfReaderSessionDocumentKey({ authority, logicalDocumentKey });
const refreshA = vi.fn();
const refreshB = vi.fn();

function source(revision: string) {
  return PdfSourceDescriptor.make({
    _tag: "generated-pdf",
    authority,
    logicalDocumentKey,
    title: "Presented report",
    fileName: `Presented report ${revision}.pdf`,
    capabilities: { canSaveCopy: true, canRevealSource: false },
    artifactId: ArtifactId.make("presentation-action-artifact"),
    revisionId: ArtifactRevisionId.make(revision),
    bindingGeneration: BindingGeneration.make(revision === "revision-a" ? 1 : 2),
    bindingStatus: "current",
    staleReason: null,
  });
}

const sourceA = source("revision-a");
const sourceB = source("revision-b");
const assetA = {
  _tag: "Success",
  url: "https://assets.scient.test/revision-a.pdf",
  expiresAt: 1_000,
  refresh: refreshA,
} satisfies PdfSourceResolution;
const assetB = {
  _tag: "Success",
  url: "https://assets.scient.test/revision-b.pdf",
  expiresAt: 2_000,
  refresh: refreshB,
} satisfies PdfSourceResolution;
const failedB = { _tag: "Failure", refresh: refreshB } satisfies PdfSourceResolution;

function presentation(revisionId: string, sourceUrl: string) {
  return {
    container: document.createElement("div"),
    documentKey,
    revisionId,
    sourceUrl,
  };
}

it("saves the painted PDF while a newer source stages, is held, or fails", async () => {
  let currentAsset: PdfSourceResolution = assetA;
  const resolver: PdfSourceResolver = { useResolve: () => currentAsset };
  const saveCopy = vi.fn<PdfSourceActions["saveCopy"]>().mockResolvedValue({ _tag: "cancelled" });
  const actions: PdfSourceActions = { saveCopy };
  let painted = presentation("revision-a", assetA.url);
  using _presentation = vi.spyOn(mocks, "readPresentation").mockImplementation(() => painted);
  const reader = (requestedSource: PdfSourceDescriptor) => (
    <StrictMode>
      <ScientPdfReader source={requestedSource} resolver={resolver} actions={actions} />
    </StrictMode>
  );
  // The reader gets its source directly from the host.
  await using screen = await render(reader(sourceA), { router: false });
  async function savePaintedCopy() {
    await screen.getByRole("button", { name: "More PDF actions" }).click();
    await page.getByRole("menuitem", { name: "Save a copy" }).click();
  }
  await savePaintedCopy();

  // B is requested and may stage or remain held, but A still owns the canvas.
  currentAsset = assetB;
  await screen.rerender(reader(sourceB));
  await savePaintedCopy();

  // Resolver failure also keeps A's descriptor and authorization paired together.
  currentAsset = failedB;
  await screen.rerender(reader(sourceB));
  await savePaintedCopy();
  const savedA = [sourceA, { url: assetA.url, expiresAt: assetA.expiresAt, refresh: refreshA }];
  expect(saveCopy.mock.calls).toEqual([savedA, savedA, savedA]);

  // The action switches only with the atomic publication of B.
  currentAsset = assetB;
  painted = presentation("revision-b", assetB.url);
  await screen.rerender(reader(sourceB));
  await savePaintedCopy();
  expect(saveCopy).toHaveBeenLastCalledWith(sourceB, {
    url: assetB.url,
    expiresAt: assetB.expiresAt,
    refresh: refreshB,
  });

  // While the host's Save dialog is open, the action shows its progress and cannot start twice.
  const held = Promise.withResolvers<Awaited<ReturnType<PdfSourceActions["saveCopy"]>>>();
  saveCopy.mockReturnValueOnce(held.promise);
  await savePaintedCopy();
  await screen.getByRole("button", { name: "More PDF actions" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Saving copy…" })).toBeDisabled();
  await act(async () => {
    held.resolve({ _tag: "cancelled" });
    await held.promise;
  });
  await expect.element(page.getByRole("menuitem", { name: "Save a copy" })).toBeEnabled();
  expect(saveCopy).toHaveBeenCalledTimes(5);
});
