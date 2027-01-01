import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { FindState } from "pdfjs-dist/legacy/web/pdf_viewer.mjs";
import { describe, expect, it, vi } from "vite-plus/test";

import { createPdfRuntime } from "./pdfRuntime";

import "pdfjs-dist/legacy/web/pdf_viewer.css";
import viewerCss from "pdfjs-dist/legacy/web/pdf_viewer.css?inline";

/**
 * A one-page PDF showing `text` in Helvetica. Byte 0x80 draws Turkish İ (U+0130), which
 * WinAnsiEncoding lacks; other bytes are WinAnsi.
 */
function pdfShowing(text: string): Uint8Array {
  const content = `BT /F1 14 Tf 72 700 Td (${text.split("\n").join(") Tj 0 -22 Td (")}) Tj ET`;
  const objects = [
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [128 /Idotaccent] >> >>",
    "<< /Type /Page /Parent 1 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 2 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Catalog /Pages 1 0 R >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${objects.length} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(out, (char) => char.charCodeAt(0));
}

it("renders PDF pages at the owner window scale and repaints when it changes", async () => {
  await using resources = new AsyncDisposableStack();
  const frame = document.createElement("iframe");
  frame.width = "400";
  frame.height = "650";
  document.body.append(frame);
  resources.defer(() => frame.remove());
  const owner = frame.contentWindow!;
  const style = owner.document.createElement("style");
  style.textContent = viewerCss;
  owner.document.head.append(style);
  const container = owner.document.createElement("div");
  container.style.cssText = "position:absolute;inset:0;overflow:auto";
  const viewerElement = owner.document.createElement("div");
  viewerElement.className = "pdfViewer";
  container.append(viewerElement);
  owner.document.body.append(container);

  let ratio = window.devicePixelRatio === 2 ? 1 : 2;
  Object.defineProperty(owner, "devicePixelRatio", { get: () => ratio });
  const query = owner.matchMedia(`(resolution: ${ratio}dppx)`);
  vi.spyOn(owner, "matchMedia").mockReturnValue(query);
  const task = getDocument({ data: pdfShowing("Pop-out") });
  resources.defer(() => task.destroy());
  const runtime = createPdfRuntime({
    container,
    viewerElement,
    document: await task.promise,
    sourceUrl: "test:popout",
  });
  resources.defer(() => runtime.destroy());
  runtime.eventBus.on("pagesinit", () => {
    runtime.viewer.currentScale = 0.375; // 612 points at 96 dpi makes a 306 CSS pixel page.
  });
  await runtime.viewer.pagesPromise;
  const checkPage = () =>
    vi.waitFor(() => {
      const canvas = viewerElement.querySelector("canvas");
      expect(canvas?.width).toBe(306 * ratio);
      expect(runtime.viewer.currentScale).toBe(0.375);
    });
  await checkPage();
  ratio = ratio === 2 ? 1 : 2;
  query.dispatchEvent(new Event("change"));
  await checkPage();
});

async function openPdf(text: string) {
  const task = getDocument({ data: pdfShowing(text) });
  const document = await task.promise;
  const container = window.document.createElement("div");
  container.style.cssText = "position:absolute;top:0;left:0;width:320px;height:600px;overflow:auto";
  const viewerElement = window.document.createElement("div");
  viewerElement.className = "pdfViewer";
  container.append(viewerElement);
  window.document.body.append(container);
  const runtime = createPdfRuntime({ container, viewerElement, document, sourceUrl: "test:find" });
  runtime.eventBus.on("pagesinit", () => {
    runtime.viewer.currentScaleValue = "page-width";
  });
  // Once a page is drawn the viewer hands the find controller the document again, which drops
  // a find sent before then; its pages promise settles after that.
  await runtime.viewer.pagesPromise;
  const found = { state: -1, total: 0 };
  runtime.eventBus.on(
    "updatefindcontrolstate",
    ({ state, matchesCount }: { state: number; matchesCount: { total: number } }) =>
      Object.assign(found, { state, total: matchesCount.total }),
  );
  // The state can arrive before the page's matches are counted.
  runtime.eventBus.on(
    "updatefindmatchescount",
    ({ matchesCount }: { matchesCount: { total: number } }) => {
      found.total = matchesCount.total;
    },
  );
  /** Runs the reader's find and resolves with the highlighted text of every match. */
  const find = async (query: string, extraSpans = 0) => {
    Object.assign(found, { state: -1, total: 0 });
    runtime.eventBus.dispatch("find", {
      source: runtime,
      type: "",
      query,
      phraseSearch: true,
      caseSensitive: false,
      entireWord: false,
      highlightAll: true,
      findPrevious: false,
      matchDiacritics: true,
    });
    await vi.waitFor(() => expect([FindState.FOUND, FindState.NOT_FOUND]).toContain(found.state));
    if (found.state === FindState.NOT_FOUND) return [];
    return await vi.waitFor(() => {
      const highlights = Array.from(
        container.querySelectorAll(".textLayer .highlight"),
        (element) => element.textContent,
      );
      expect(highlights).toHaveLength(found.total + extraSpans);
      return highlights;
    });
  };
  return {
    find,
    [Symbol.asyncDispose]: async () => {
      await runtime.destroy();
      container.remove();
      await task.destroy();
    },
  };
}

describe("finding text in a PDF", () => {
  it("highlights both sides of a wrap and leaves subsequent offsets intact", async () => {
    await using pdf = await openPdf("p-\nvalue and p-value then pvalue");
    expect(await pdf.find("p-value", 1)).toEqual(["p-", "value", "p-value"]);
    expect(await pdf.find("pvalue", 1)).toEqual(["p-", "value", "pvalue"]);
    expect(await pdf.find("then")).toEqual(["then"]);
  });

  it("finds a Turkish dotted capital I typed as a plain i", async () => {
    await using pdf = await openPdf("Merkez: \x80STANBUL \x80zmir IZMIR");

    expect(await pdf.find("istanbul")).toEqual(["İSTANBUL"]);
    // Highlights stay on the right letters after each İ's dot.
    expect(await pdf.find("stanbul")).toEqual(["STANBUL"]);
    expect(await pdf.find("zmir")).toEqual(["zmir", "ZMIR"]);
    expect(await pdf.find("merkez: i")).toEqual(["Merkez: İ"]);
    // A typed İ finds İ, and I as a typed i does.
    expect(await pdf.find("İzmir")).toEqual(["İzmir", "IZMIR"]);
  });
});
