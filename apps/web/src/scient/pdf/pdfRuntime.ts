import {
  AnnotationEditorType,
  AnnotationMode,
  GlobalWorkerOptions,
  PasswordResponses,
  PDFWorker,
  getDocument,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import {
  EventBus,
  FindState,
  LinkTarget,
  type PDFFindController,
  PDFLinkService,
  PDFViewer,
} from "pdfjs-dist/legacy/web/pdf_viewer.mjs";

import { observeResize } from "~/lib/observeResize";
import { observePixelRatio } from "~/lib/pixelRatio";

import { repairPdfReadingOrder } from "./pdfReadingOrder";
import { ScientPdfFindController } from "./pdfFindController";
import { createPdfResizeSettlement } from "./pdfResizeSettlement";

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

// Without a shared worker, pdf.js starts a worker and recompiles its 1.3 MB
// script for every document, about 80 ms per open. Destroying a document
// leaves a worker the caller supplied running.
let sharedWorker: PDFWorker | undefined;

// pdf.js tracks worker failures only while the worker starts, so a worker that later reports an
// error is retired here: the next PDF opens on a fresh worker instead of one that cannot answer.
function acquireSharedWorker(): PDFWorker {
  if (sharedWorker !== undefined && !sharedWorker.destroyed) return sharedWorker;
  const worker = new PDFWorker();
  sharedWorker = worker;
  const retire = () => {
    if (sharedWorker === worker) sharedWorker = undefined;
    worker.destroy();
  };
  worker.promise.then(() => worker.port?.addEventListener("error", retire), retire);
  return worker;
}

export type PdfPasswordReason = "required" | "incorrect";

export interface PdfPasswordChallenge {
  readonly reason: PdfPasswordReason;
  readonly submit: (password: string) => void;
}

export interface PdfLoadCallbacks {
  readonly onPassword: (challenge: PdfPasswordChallenge) => void;
  readonly onProgress: (loaded: number, total: number | null) => void;
}

export interface PDFOutlineItem {
  readonly title: string;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly dest: string | Array<unknown> | null;
  readonly url: string | null;
  readonly items: Array<PDFOutlineItem>;
}

export type PDFOutline = Array<PDFOutlineItem>;

export interface ScientPdfRuntime {
  readonly document: PDFDocumentProxy;
  readonly eventBus: EventBus;
  readonly findController: PDFFindController;
  readonly linkService: PDFLinkService;
  readonly viewer: PDFViewer;
  cancelContainerSizeRefresh: () => void;
  destroy: () => Promise<void>;
  refreshForContainerSize: () => void;
  /** Hidden but kept: drawing stops, and only the pages in view stay drawn. */
  park: () => void;
  /** Shown again: drawing resumes where it stopped. */
  unpark: () => void;
}

// The parts of pdf.js's viewer a parked reader uses; `_getVisiblePages` is the viewer's own measure.
interface ParkableViewer {
  readonly renderingQueue: { renderHighestPriority: (visible?: object) => void };
  getCachedPageViews(): Set<{ readonly id: number; destroy(): void }>;
  _getVisiblePages(): { readonly ids: Set<number> };
}

function pdfAssetRoot(): string {
  return new URL(`${import.meta.env.BASE_URL}pdfjs-assets/`, window.location.href).toString();
}

export function startPdfDocumentLoad(
  url: string,
  callbacks: PdfLoadCallbacks,
): PDFDocumentLoadingTask {
  const assetRoot = pdfAssetRoot();
  const loadingTask = getDocument({
    url,
    worker: acquireSharedWorker(),
    cMapPacked: true,
    cMapUrl: `${assetRoot}cmaps/`,
    standardFontDataUrl: `${assetRoot}standard_fonts/`,
    wasmUrl: `${assetRoot}wasm/`,
    enableXfa: true,
    // Without this, pdf.js asks for canvases it can read back, which Chromium keeps in
    // software: every page then draws on the CPU.
    enableHWA: true,
    useSystemFonts: true,
    disableAutoFetch: false,
    disableRange: false,
    disableStream: false,
    rangeChunkSize: 256 * 1024,
  });
  loadingTask.onPassword = (updatePassword: (password: string) => void, reason: number) => {
    callbacks.onPassword({
      reason: reason === PasswordResponses.INCORRECT_PASSWORD ? "incorrect" : "required",
      submit: updatePassword,
    });
  };
  loadingTask.onProgress = ({ loaded, total }: { loaded: number; total: number }) => {
    callbacks.onProgress(loaded, total > 0 ? total : null);
  };
  return loadingTask;
}

export function createPdfRuntime(input: {
  readonly container: HTMLDivElement;
  readonly document: PDFDocumentProxy;
  readonly onContainerResize?: ((viewer: PDFViewer) => void) | undefined;
  readonly sourceUrl: string;
  readonly viewerElement: HTMLDivElement;
}): ScientPdfRuntime {
  const eventBus = new EventBus();
  const linkService = new PDFLinkService({
    eventBus,
    externalLinkTarget: LinkTarget.BLANK,
    externalLinkRel: "noopener noreferrer nofollow",
    ignoreDestinationZoom: false,
  });
  const findController = new ScientPdfFindController({
    eventBus,
    linkService,
    delay: 100,
    updateMatchesCountOnProgress: true,
  });
  const viewerLifetime = new AbortController();
  const viewerOptions = {
    // Supported by the pinned PDF.js runtime (its generated declaration omits
    // this option). Releases its internal scroll and resize observers on swap.
    abortSignal: viewerLifetime.signal,
    container: input.container,
    viewer: input.viewerElement,
    eventBus,
    linkService,
    findController,
    annotationMode: AnnotationMode.ENABLE_FORMS,
    annotationEditorMode: AnnotationEditorType.NONE,
    enableAutoLinking: true,
    enableDetailCanvas: true,
    enablePermissions: true,
    enablePrintAutoRotate: true,
    enableSelectionRendering: true,
    imageResourcesPath: `${pdfAssetRoot()}images/`,
    maxCanvasDim: 8_192,
    // Page margins come from the container's border; see scientPdfReader.css.
    removePageBorders: true,
    supportsPinchToZoom: true,
  };
  const viewer = new PDFViewer(viewerOptions);

  eventBus.on(
    "textlayerrendered",
    ({
      source,
      error,
    }: {
      source: { textLayer?: { div: HTMLElement } | null };
      error?: unknown;
    }) => {
      if (!error && source?.textLayer?.div) repairPdfReadingOrder(source.textLayer.div);
    },
    { signal: viewerLifetime.signal },
  );

  linkService.setViewer(viewer);
  linkService.setDocument(input.document);
  findController.setDocument(input.document);
  viewer.setDocument(input.document);

  let destroyed = false;
  const resizeSettlement = createPdfResizeSettlement(() => {
    if (destroyed) return;
    if (input.onContainerResize) {
      input.onContainerResize(viewer);
      return;
    }
    if (viewer.currentScaleValue === "page-width" || viewer.currentScaleValue === "page-fit") {
      const scaleMode = viewer.currentScaleValue;
      viewer.currentScaleValue = scaleMode;
    } else {
      viewer.update();
    }
  });
  const refreshForContainerSize = () => {
    if (!destroyed) resizeSettlement.schedule();
  };
  // A move between displays can change the raster scale without changing the pane's CSS width.
  const owner = input.container.ownerDocument.defaultView ?? window;
  const stopPixelRatio = observePixelRatio(owner, () => viewer.refresh());
  let observedWidth = input.container.getBoundingClientRect().width;
  const stopResize = observeResize(
    input.container,
    () => {
      const nextWidth = input.container.getBoundingClientRect().width;
      if (Math.abs(nextWidth - observedWidth) < 0.5) return;
      observedWidth = nextWidth;
      refreshForContainerSize();
    },
    { box: "border-box" },
  );

  // A page left drawing would draw the next once done (pdf.js's queue), so the queue pauses first.
  const parkable = viewer as unknown as ParkableViewer;
  const renderHighestPriority = parkable.renderingQueue.renderHighestPriority;
  let parked = false;
  const park = () => {
    if (destroyed || parked) return;
    parked = true;
    parkable.renderingQueue.renderHighestPriority = () => undefined;
    const { ids } = parkable._getVisiblePages();
    for (const view of parkable.getCachedPageViews()) if (!ids.has(view.id)) view.destroy();
  };
  const unpark = () => {
    if (!parked) return;
    parked = false;
    parkable.renderingQueue.renderHighestPriority = renderHighestPriority;
    // The pages in view are drawn; the rest can wait until the view has shown (update measures it).
    requestAnimationFrame(() => {
      if (!destroyed && !parked) viewer.update();
    });
  };

  return {
    document: input.document,
    eventBus,
    findController,
    linkService,
    viewer,
    cancelContainerSizeRefresh: resizeSettlement.cancel,
    refreshForContainerSize,
    park,
    unpark,
    destroy: async () => {
      if (destroyed) return;
      destroyed = true;
      viewerLifetime.abort();
      stopResize();
      stopPixelRatio();
      resizeSettlement.cancel();
      viewer.cleanup();
      // PDF.js supports null to reset/cancel its page views; its declaration
      // currently omits that runtime-supported branch.
      (viewer.setDocument as (document: PDFDocumentProxy | null) => void)(null);
      input.viewerElement.replaceChildren();
      // The document stays open: its owner (see pdfDocuments.ts) keeps or closes it.
    },
  };
}

export { FindState };
export type { PDFDocumentProxy };
