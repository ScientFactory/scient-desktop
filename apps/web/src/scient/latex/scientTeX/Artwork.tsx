import { drawingSketch } from "./drawingSketch";
import { useState } from "react";
import { DrawingCanvas, type PaintDrawing } from "../LatexTikzView";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { renderEnvironmentLatexArtwork } from "@t3tools/client-runtime/state/scient-latex";
import { runtime } from "~/lib/runtime";
import { readPreparedConnection } from "~/state/session";
import { msg } from "gt-react";
import { m } from "~/scient/bidi/englishInterfaceMessages";

interface ArtworkHandles {
  loading?: ReturnType<typeof import("../../pdf/pdfRuntime").startPdfDocumentLoad> | undefined;
  rendering?: { cancel: () => void } | undefined;
  url?: string | undefined;
}

// Once painted, the canvas owns its pixels. Keeping a PDF document and its
// worker alive for every drawing wastes memory on long theses.
function releaseArtworkHandles(handles: ArtworkHandles) {
  const loading = handles.loading;
  handles.loading = undefined;
  if (loading) void loading.destroy().catch(() => {});
  if (handles.url) {
    URL.revokeObjectURL(handles.url);
    handles.url = undefined;
  }
}

/** Renders one admitted drawing; outside the component, whose compiler cannot follow it. */
async function paintLatexArtwork(input: {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly relativePath: string | null;
  readonly preamble: string;
  readonly source: string;
  readonly algorithmNumber: number | undefined;
  readonly widthInches: number;
  readonly rasterPixelRatio: number;
  readonly canvas: { readonly current: HTMLCanvasElement | null };
  readonly signal: AbortSignal;
  readonly handles: ArtworkHandles;
  readonly setStatus: (message: string | null) => void;
}) {
  const { signal, handles } = input;
  try {
    const prepared = input.environmentId && readPreparedConnection(input.environmentId);
    if (!prepared || !input.cwd || !input.relativePath) {
      input.setStatus(m(msg("Connect to the document’s environment to show this drawing.")));
      return;
    }
    const request = {
      authorization: "execute-host-tex" as const,
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
      preamble: input.preamble,
      source: input.source,
      widthInches: input.widthInches,
      rasterPixelRatio: input.rasterPixelRatio,
      ...(input.algorithmNumber === undefined ? {} : { algorithmNumber: input.algorithmNumber }),
    };
    const result = await runtime.runPromise(renderEnvironmentLatexArtwork({ prepared, request }), {
      signal,
    });
    if (signal.aborted) return;
    if (result._tag === "unavailable") {
      input.setStatus(m(msg("Drawing preview unavailable.")));
      return;
    }
    if (result.raster && typeof createImageBitmap === "function") {
      try {
        const size = result.raster;
        const width = (size.widthPoints * 96) / 72;
        const height = (size.heightPoints * 96) / 72;
        if (
          !Number.isFinite(width * height) ||
          width <= 0 ||
          height <= 0 ||
          Math.ceil(width * input.rasterPixelRatio) * Math.ceil(height * input.rasterPixelRatio) >
            16_777_216
        )
          throw new Error(m(msg("The drawing preview is too large.")));
        // Native decoding avoids loading fonts and executing PDF drawing
        // operators in the UI renderer. The PDF remains the fallback.
        const response = await fetch(`data:image/png;base64,${size.pngBase64}`, {
          signal,
        });
        const bitmap = await createImageBitmap(await response.blob());
        try {
          const element = input.canvas.current;
          if (signal.aborted || !element) return;
          if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 16_777_216)
            throw new Error(m(msg("The drawing preview is too large.")));
          const context = element.getContext("2d");
          if (!context) throw new Error(m(msg("The drawing canvas is unavailable.")));
          element.width = bitmap.width;
          element.height = bitmap.height;
          element.style.width = `${width}px`;
          element.style.height = `${height}px`;
          context.drawImage(bitmap, 0, 0);
          input.setStatus(null);
          return;
        } finally {
          bitmap.close();
        }
      } catch {
        if (signal.aborted) return;
      }
    }
    const { startPdfDocumentLoad } = await import("../../pdf/pdfRuntime");
    if (signal.aborted) return;
    const bytes = Uint8Array.from(atob(result.pdfBase64), (character) => character.charCodeAt(0));
    handles.url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    handles.loading = startPdfDocumentLoad(handles.url, {
      onPassword: ({ submit }) => submit(""),
      onProgress: () => {},
    });
    const document = await handles.loading.promise;
    if (signal.aborted) return;
    const page = await document.getPage(1);
    const element = input.canvas.current;
    if (signal.aborted || !element) return;
    const scale = 96 / 72;
    const size = page.getViewport({ scale });
    const ratio = Math.min(3, Math.max(2, window.devicePixelRatio || 1));
    const viewport = page.getViewport({ scale: scale * ratio });
    if (viewport.width * viewport.height > 16_777_216)
      throw new Error(m(msg("The drawing preview is too large.")));
    element.width = Math.ceil(viewport.width);
    element.height = Math.ceil(viewport.height);
    element.style.width = `${size.width}px`;
    element.style.height = `${size.height}px`;
    const task = page.render({ canvas: element, viewport });
    handles.rendering = task;
    await task.promise;
    if (!signal.aborted) input.setStatus(null);
  } catch {
    if (!signal.aborted) input.setStatus(m(msg("Drawing preview unavailable.")));
  } finally {
    releaseArtworkHandles(handles);
  }
}

/** The compiled drawing is read-only; captions retain the ordinary figure editor. */
export function LatexTikzArtwork(props: {
  readonly source: string;
  readonly preamble: string;
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly relativePath: string | null;
  readonly algorithmNumber?: number | undefined;
  readonly label?: string | undefined;
  readonly schematic?: React.ReactNode;
}) {
  const { environmentId, cwd, relativePath, preamble, source, algorithmNumber } = props;
  // Consent belongs to this exact input. A change replaces the capability,
  // even if a later edit restores the previous bytes.
  const paint: PaintDrawing = ({ canvas, widthInches, rasterPixelRatio, setStatus }) => {
    const controller = new AbortController();
    const handles: ArtworkHandles = {};
    void paintLatexArtwork({
      environmentId,
      cwd,
      relativePath,
      preamble,
      source,
      algorithmNumber,
      canvas,
      widthInches,
      rasterPixelRatio,
      setStatus,
      handles,
      signal: controller.signal,
    });
    return () => {
      controller.abort();
      handles.rendering?.cancel();
      releaseArtworkHandles(handles);
    };
  };
  const inputs = [environmentId, cwd, relativePath, preamble, source, algorithmNumber];
  const [job, setJob] = useState({ inputs, paint });
  if (inputs.some((value, index) => value !== job.inputs[index])) setJob({ inputs, paint });
  return (
    <DrawingCanvas
      label={props.label}
      schematic={props.schematic ?? drawingSketch(source, preamble)}
      paint={job.paint}
    />
  );
}
