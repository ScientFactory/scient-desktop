import { PDFDocument, rgb } from "pdf-lib";
import { expect, it, vi } from "vite-plus/test";
import { figureCandidates, figureLayout, renderPdfFigure } from "./figurePreview";

it("resolves extensionless drawings and explicit paths in graphicx order", () => {
  const candidates = figureCandidates("text/book.tex", "doodle", ["../images/", "../images"]);
  expect(candidates.slice(0, 6)).toEqual([
    "text/doodle.pdf",
    "images/doodle.pdf",
    "text/doodle.png",
    "images/doodle.png",
    "text/doodle.jpg",
    "images/doodle.jpg",
  ]);
  expect(figureCandidates("text/book.tex", "image.PNG", ["../images"])).toEqual([
    "text/image.PNG",
    "images/image.PNG",
  ]);
  for (const unsafe of [
    "https://cdn.example/img",
    "//host/file",
    "C:\\bad",
    "../../outside.png",
    "/absolute.pdf",
  ]) {
    expect(figureCandidates("main.tex", unsafe, ["assets"])).toEqual([]);
  }
});

it("previews the first PDF page and keeps physical size independent of raster resolution", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([245, 182]);
  page.drawRectangle({ x: 0, y: 0, width: 100, height: 182, color: rgb(0, 0, 1) });
  pdf.addPage([300, 400]);
  const url = URL.createObjectURL(
    new Blob([new Uint8Array(await pdf.save())], { type: "application/pdf" }),
  );
  try {
    const preview = await renderPdfFigure(url, new AbortController().signal);
    const layout = figureLayout("", "scale=.5", preview);
    expect(layout.scale).toBeUndefined();
    expect(layout.width?.endsWith("in")).toBe(true);
    expect(parseFloat(layout.width!) * 96).toBeCloseTo(163.333, 2);
    expect(figureLayout("", "scale=.5", null).scale).toBe(0.5);
    expect(figureLayout("2in", "scale=.5", preview).width).toBe("2in");
    expect(preview.height * 96 * 0.5).toBeCloseTo(121.333, 2);
    const bitmap = await createImageBitmap(preview.blob);
    expect(bitmap.width).toBeGreaterThan(245);
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d")!;
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    expect([...context.getImageData(10, 10, 1, 1).data]).toEqual([0, 0, 255, 255]);
    expect(context.getImageData(290, 10, 1, 1).data[3]).toBe(0);
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("rejects oversized transfers before decoding and respects cancellation", async () => {
  const controller = new AbortController();
  controller.abort();
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response("x", { headers: { "content-length": "999999999" } }));
  try {
    await expect(renderPdfFigure("blob:test", controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(fetcher).not.toHaveBeenCalled();
    await expect(renderPdfFigure("blob:test", new AbortController().signal)).rejects.toThrow(
      "unavailable",
    );
  } finally {
    fetcher.mockRestore();
  }
});
