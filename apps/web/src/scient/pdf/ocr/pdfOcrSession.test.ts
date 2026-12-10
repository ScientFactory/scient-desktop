import { describe, expect, it, vi } from "vite-plus/test";

import { textContentText } from "../anchors/pdfTextLayer";
import { createMemoryPdfOcrCache, type PdfOcrCache } from "./pdfOcrCache";
import type { PdfOcrEngine } from "./pdfOcrEngine";
import type { PdfImageOps } from "./pdfOcrPageImage";
import { createPdfOcrQueue } from "./pdfOcrQueue";
import {
  createPdfOcrSession,
  type PdfOcrDependencies,
  type PdfOcrDocument,
  type PdfOcrPage,
  type PdfTextContentLike,
} from "./pdfOcrSession";
import type { PdfOcrLine } from "./pdfOcrText";

const ops: PdfImageOps = {
  save: 10,
  restore: 11,
  transform: 12,
  paintFormXObjectBegin: 74,
  paintFormXObjectEnd: 75,
  paintImageXObject: 85,
  paintInlineImageXObject: 86,
  paintImageMaskXObject: 83,
  paintSolidColorImageMask: 90,
  paintImageXObjectRepeat: 88,
};
const NATIVE = "This page has its own text, long enough to be read as a PDF's own text. ".repeat(4);

interface FakePage extends PdfOcrPage {
  operatorLists: number;
  cleanups: number;
}

/**
 * By default page 1 is a scan carrying a small stamp of its own text and page 2 an ordinary
 * page. `fetched` lists the pages asked for, in order.
 */
function fakePdf(
  options: {
    readonly rotation?: number;
    readonly numPages?: number;
    readonly scanned?: (page: number) => boolean;
  } = {},
) {
  const pages = new Map<number, FakePage>();
  const fetched: number[] = [];
  const isScan = options.scanned ?? ((page: number) => page === 1);
  const page = (pageNumber: number): FakePage => {
    const scanned = isScan(pageNumber);
    const content = (): PdfTextContentLike => ({
      items: [{ str: scanned ? "Downloaded 2024" : NATIVE, hasEOL: true }],
      styles: {},
      lang: null,
    });
    const fake: FakePage = {
      pageNumber,
      rotate: options.rotation ?? 0,
      view: [0, 0, 612, 792],
      operatorLists: 0,
      cleanups: 0,
      getTextContent: async () => content(),
      streamTextContent: () =>
        new ReadableStream({
          start: (controller) => {
            controller.enqueue(content());
            controller.close();
          },
        }),
      getOperatorList: async () => {
        fake.operatorLists += 1;
        return scanned
          ? {
              fnArray: [ops.transform, ops.paintImageXObject],
              argsArray: [[612, 0, 0, 792, 0, 0], []],
            }
          : { fnArray: [], argsArray: [] };
      },
      getViewport: ({ rotation = 0 }) => ({
        width: rotation % 180 === 0 ? 612 : 792,
        height: rotation % 180 === 0 ? 792 : 612,
        convertToPdfPoint: (x, y) => (rotation % 180 === 0 ? [x, 792 - y] : [y, x]),
      }),
      cleanup: () => {
        fake.cleanups += 1;
        return true;
      },
    };
    return fake;
  };
  const document: PdfOcrDocument = {
    numPages: options.numPages ?? 2,
    getPage: async (pageNumber) => {
      fetched.push(pageNumber);
      let found = pages.get(pageNumber);
      if (!found) {
        found = page(pageNumber);
        pages.set(pageNumber, found);
      }
      return found;
    },
  };
  return { document, pages, fetched };
}

const readable: PdfOcrLine[] = [
  {
    rtl: false,
    box: { x0: 0.1, y0: 0.1, x1: 0.5, y1: 0.12 },
    words: [
      { text: "Recognized", confidence: 95, box: { x0: 0.1, y0: 0.1, x1: 0.3, y1: 0.12 } },
      { text: "words", confidence: 95, box: { x0: 0.32, y0: 0.1, x1: 0.4, y1: 0.12 } },
    ],
  },
];
const sideways = "Recognized words on a page that was scanned sideways";
const sidewaysLine: PdfOcrLine[] = [
  {
    rtl: false,
    box: { x0: 0.05, y0: 0.1, x1: 0.95, y1: 0.12 },
    words: sideways.split(" ").map((text, index) => ({
      text,
      confidence: 95,
      box: { x0: 0.05 + index * 0.1, y0: 0.1, x1: 0.13 + index * 0.1, y1: 0.12 },
    })),
  },
];
const noise: PdfOcrLine[] = [
  {
    rtl: false,
    box: { x0: 0.1, y0: 0.1, x1: 0.5, y1: 0.12 },
    words: ["~", "|", ";", ",", "'"].map((text, index) => ({
      text,
      confidence: 20,
      box: { x0: 0.1 + index * 0.05, y0: 0.1, x1: 0.14 + index * 0.05, y1: 0.12 },
    })),
  },
];

function setup(
  options: {
    readonly cache?: PdfOcrCache;
    readonly read?: (rotation: number) => ReadonlyArray<PdfOcrLine>;
    readonly engine?: PdfOcrEngine;
  } = {},
) {
  const calls = { renders: [] as number[], recognitions: 0 };
  const engine: PdfOcrEngine = options.engine ?? {
    recognize: async (image) => {
      calls.recognitions += 1;
      const rotation = Number(await image.text());
      return (options.read ?? (() => readable))(rotation);
    },
  };
  const queue = createPdfOcrQueue(1);
  const dependencies: PdfOcrDependencies = {
    engine: () => engine,
    queue,
    cache: options.cache ?? createMemoryPdfOcrCache(),
    render: async (page, rotation) => {
      calls.renders.push(rotation);
      const blob = new Blob([options.engine ? String(page.pageNumber) : String(rotation)]);
      return {
        blob,
        bytes: new TextEncoder().encode(`page ${page.pageNumber} ${rotation}`),
        width: 1000,
        height: 1000,
      };
    },
    ascent: () => 0.8,
    ops,
    annotationMode: 2,
  };
  return { calls, dependencies, queue };
}

async function streamed(page: PdfOcrPage): Promise<string> {
  const reader = page.streamTextContent().getReader();
  let text = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return text;
    text += textContentText(value.items);
  }
}

describe("PDF text recognition session", () => {
  it("gives a scanned page its recognized text once, after its own, and leaves other pages alone", async () => {
    const { document, pages } = fakePdf();
    const { calls, dependencies } = setup();
    const session = createPdfOcrSession(document, "doc", dependencies);
    const scan = await document.getPage(1);
    const ordinary = await document.getPage(2);

    // Find waits for the page to be read; the stamp stays first.
    expect(textContentText((await scan.getTextContent()).items)).toBe(
      "Downloaded 2024\nRecognized words\n",
    );
    expect((await ordinary.getTextContent()).items).toHaveLength(1);
    expect(pages.get(2)!.operatorLists).toBe(0);

    // Searching again, redrawing and scrolling back reuse the reading.
    await scan.getTextContent();
    expect(await streamed(scan)).toBe("Downloaded 2024\nRecognized words\n");
    expect(calls.recognitions).toBe(1);
    expect(session.recognized(1)).toBe(true);
    expect(session.coverage()).toMatchObject({ scanned: 1, recognized: 1, failed: 0 });
    // Callers that need the PDF's own text still get it.
    expect(textContentText((await session.nativeTextContent(scan)).items)).toBe(
      "Downloaded 2024\n",
    );
  });

  it("keeps word geometry correct when identical pixels have different PDF rotations", async () => {
    const cache = createMemoryPdfOcrCache();
    for (const rotation of [0, 90]) {
      const { document } = fakePdf({ rotation });
      const { dependencies } = setup({ cache });
      createPdfOcrSession(document, null, {
        ...dependencies,
        render: async (page, angle) => ({
          ...(await dependencies.render(page, angle)),
          bytes: new Uint8Array([42]),
        }),
      });
      const items = (await (await document.getPage(1)).getTextContent()).items;
      const word = items[1] as { transform: number[] };
      expect(Math.abs(word.transform[0]!) < 1e-9).toBe(rotation === 90);
    }
  });

  it("reads a page scanned sideways the way it reads best", async () => {
    const { document } = fakePdf();
    const { calls, dependencies } = setup({
      read: (rotation) => (rotation === 90 ? sidewaysLine : noise),
    });
    const session = createPdfOcrSession(document, "doc", dependencies);
    const scan = await document.getPage(1);
    const items = (await scan.getTextContent()).items;
    expect(textContentText(items)).toBe(`Downloaded 2024\n${sideways}\n`);
    expect(calls.renders).toEqual([0, 90, 270, 180]);
    // Its words run along the turned page, as a quarter turn.
    const recognized = items[1] as { transform: number[] };
    expect(Math.abs(recognized.transform[0]!)).toBeLessThan(1e-9);
    expect(session.recognized(1)).toBe(true);
  });

  it("counts a page that could not be read and keeps its own text", async () => {
    const { document } = fakePdf();
    const { dependencies } = setup();
    const session = createPdfOcrSession(document, "doc", {
      ...dependencies,
      engine: () => ({
        recognize: async () => {
          throw new Error("no engine");
        },
      }),
    });
    const scan = await document.getPage(1);
    expect(textContentText((await scan.getTextContent()).items)).toBe("Downloaded 2024\n");
    expect(session.pageState(1)).toBe("failed");
    expect(session.coverage()).toMatchObject({ scanned: 1, recognized: 0, failed: 1 });
  });

  it("discovers an offscreen scan behind native pages, including after Find prefetched text", async () => {
    const { document, pages } = fakePdf({ numPages: 3, scanned: (page) => page === 3 });
    const { dependencies, calls } = setup();
    const session = createPdfOcrSession(document, "appendix", dependencies);
    session.setVisible({}, new Set([1]));
    for (const number of [1, 2, 3]) {
      await session.findTextContent(await document.getPage(number));
    }
    expect(calls.recognitions).toBe(0);
    expect(pages.get(3)?.operatorLists).toBe(0);
    session.setSearch({}, 1);
    await vi.waitFor(() => expect(session.recognized(3)).toBe(true));
    expect(calls.recognitions).toBe(1);
    expect(pages.get(1)?.operatorLists).toBe(0);
    expect(pages.get(2)?.operatorLists).toBe(0);
  });

  it("stops retrying a sparse page whose operator list fails instead of looping", async () => {
    const { document, pages } = fakePdf({ numPages: 2, scanned: (page) => page === 2 });
    const failing = await document.getPage(2);
    let attempts = 0;
    failing.getOperatorList = async () => {
      attempts += 1;
      throw new Error("corrupt operator list");
    };
    const { dependencies } = setup();
    const session = createPdfOcrSession(document, "broken-ops", dependencies);
    await session.findTextContent(await document.getPage(1));
    await session.findTextContent(await document.getPage(2));
    session.setSearch({}, 1);
    await vi.waitFor(() => expect(attempts).toBe(1));
    // Flush microtasks so an accidental retry loop would advance past the first failure.
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(attempts).toBe(1);
    expect(pages.get(1)?.operatorLists).toBe(0);
  });

  it("leaves pure XFA documents untouched so their native text extraction works", async () => {
    const xfaPage: PdfOcrPage = {
      pageNumber: 1,
      rotate: 0,
      view: [0, 0, 612, 792],
      getTextContent: async () => ({ items: [{ str: "Patient Name" }], styles: {}, lang: null }),
      streamTextContent: () =>
        new ReadableStream({
          start: (controller) => {
            controller.enqueue({ items: [], styles: {}, lang: null });
            controller.close();
          },
        }),
      getOperatorList: async () => ({ fnArray: [], argsArray: [] }),
      getViewport: () => ({ width: 612, height: 792, convertToPdfPoint: (x, y) => [x, 792 - y] }),
      cleanup: () => true,
    };
    const xfaDocument: PdfOcrDocument = {
      numPages: 1,
      isPureXfa: true,
      getPage: async () => xfaPage,
    };
    const { dependencies, calls } = setup();
    const session = createPdfOcrSession(xfaDocument, "xfa", dependencies);
    const page = await xfaDocument.getPage(1);
    const { native, recognized } = await session.findTextContent(page);
    expect(textContentText(native.items)).toBe("Patient Name");
    expect(recognized).toBeNull();
    expect(calls.recognitions).toBe(0);
  });
});
