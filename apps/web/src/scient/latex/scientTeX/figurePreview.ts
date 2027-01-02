import { compileGraphic } from "./graphic";

function normalizeFigurePath(sourceRelativePath: string, figurePath: string): string | null {
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|[A-Za-z]:[\\/]|[\\/])/u.test(figurePath)) return null;
  const directory = sourceRelativePath.replaceAll("\\", "/").split("/").slice(0, -1);
  const segments = [...directory, ...figurePath.replaceAll("\\", "/").split("/")];
  const normalized: string[] = [];
  for (const segment of segments) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (normalized.length === 0) return null;
      normalized.pop();
    } else normalized.push(segment);
  }
  return normalized.length > 0 ? normalized.join("/") : null;
}

// Resolve literal paths within the project before requesting asset grants.
// graphicx prefers PDF, then common raster formats for an omitted suffix.
export function figureCandidates(root: string | null, path: string, bases: readonly string[]) {
  if (!root || /[:\0]|^[\\/]/u.test(root) || !path || /[:\0]|^[\\/]|[\\/]$/u.test(path)) return [];
  const names = /\.[^./\\]+$/u.test(path)
    ? [path]
    : [".pdf", ".png", ".jpg", ".jpeg", ".webp", ".svg", ""].map((ext) => path + ext);
  const candidates = new Set<string>();
  for (const name of names) {
    for (const base of ["", ...bases]) {
      if (/[:\0]|^[\\/]/u.test(base)) continue;
      const candidate = normalizeFigurePath(root, base ? base + "/" + name : name);
      if (candidate !== null) candidates.add(candidate);
    }
  }
  return [...candidates];
}

export function figureLayout(
  width: string,
  options: string | undefined,
  pdf: { width: number } | null,
) {
  const authored = compileGraphic(width, options);
  if (pdf && !authored.width && !authored.height && !authored.trim) {
    authored.width = pdf.width * (authored.scale ?? 1) + "in";
    authored.scale = undefined;
  }
  return authored;
}

const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_SIDE = 3072;
const MAX_PIXELS = 4_000_000;

export type PdfFigure = {
  blob: Blob;
  width: number;
  height: number;
};

// Bound the transfer before loading the PDF viewer or starting its worker.
// A missing PDF is common while resolving extensionless raster images.
async function pdfBytes(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal });
  if (
    !response.ok ||
    !response.body ||
    Number(response.headers.get("content-length")) > MAX_FILE_BYTES
  ) {
    await response.body?.cancel();
    throw new Error("PDF figure unavailable");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let count = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      count += value.byteLength;
      if (count > MAX_FILE_BYTES) throw new Error("PDF figure too large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return new Blob(chunks, { type: "application/pdf" });
}

export async function renderPdfFigure(url: string, signal: AbortSignal): Promise<PdfFigure> {
  signal.throwIfAborted();
  const bytes = await pdfBytes(url, signal);
  const { startPdfDocumentLoad } = await import("../../pdf/pdfRuntime");
  signal.throwIfAborted();
  const input = URL.createObjectURL(bytes);
  const canvas = document.createElement("canvas");
  try {
    const stopped = Promise.withResolvers<never>();
    const task = startPdfDocumentLoad(input, {
      onPassword: () => stopped.reject(new Error("Password-protected figure")),
      onProgress: () => {},
    });
    let render: { cancel(): void } | undefined;
    // Destroying a PDF.js loading task can leave its promise pending.
    const cancel = () => stopped.reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const pdf = await Promise.race([task.promise, stopped.promise]);
      signal.throwIfAborted();
      const first = await Promise.race([pdf.getPage(1), stopped.promise]);
      signal.throwIfAborted();
      const { width, height } = first.getViewport({ scale: 1 });
      if (!(width > 0 && height > 0 && Number.isFinite(width * height)))
        throw new Error("Invalid PDF dimensions");
      const scale = Math.min(
        192 / 72,
        MAX_SIDE / Math.max(width, height),
        Math.sqrt(MAX_PIXELS / (width * height)),
      );
      const viewport = first.getViewport({ scale });
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      // PDF.js otherwise requests an opaque canvas. Transparent page
      // backgrounds would then turn black behind unfilled line drawings.
      const canvasContext = canvas.getContext("2d", { alpha: true });
      if (!canvasContext) throw new Error("PDF figure canvas unavailable");
      const drawing = first.render({
        canvas,
        canvasContext,
        viewport,
        background: "rgba(0,0,0,0)",
      });
      render = drawing;
      await Promise.race([drawing.promise, stopped.promise]);
      render = undefined;
      signal.throwIfAborted();
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (image) => (image ? resolve(image) : reject(new Error("PDF figure rendering failed"))),
          "image/png",
        ),
      );
      signal.throwIfAborted();
      // graphicx sizes are physical. Keep the point dimensions independent
      // of supersampling, device pixel ratio and the bitmap size cap.
      return { blob, width: width / 72, height: height / 72 };
    } finally {
      signal.removeEventListener("abort", cancel);
      render?.cancel();
      await task.destroy();
    }
  } finally {
    URL.revokeObjectURL(input);
    canvas.width = canvas.height = 0;
  }
}
