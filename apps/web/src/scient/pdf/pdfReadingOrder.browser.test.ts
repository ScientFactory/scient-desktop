import { paintPdfAnnotations } from "../annotations/pdfAnnotationPaint";
import { EnvironmentId } from "@t3tools/contracts";
import { workspacePdfSource } from "./pdfSource";
import { pdfDocumentIdentity, pdfTextTarget } from "./anchors/pdfTextTarget";
import { locatePdfQuote } from "./anchors/pdfQuoteReveal";
import { expect, it } from "vite-plus/test";
import { repairPdfReadingOrder } from "./pdfReadingOrder";
import { readPdfTextSelection, textLayerText, textRangeDomRanges } from "./anchors/pdfTextLayer";
import type { ScientPdfRuntime } from "./pdfRuntime";

function fixture(token: string) {
  const viewer = document.createElement("div");
  viewer.innerHTML =
    `<div class="page" data-page-number="1"><div class="textLayer" style="height:60px;position:relative">
  <span class="markedContent"><br><span dir="rtl" style="position:absolute;top:0;left:0;width:96px;height:20px">סוף שורה</span></span>
  <span class="markedContent"><span dir="ltr"> </span><span dir="ltr" style="position:absolute;top:0;left:100px;width:32px;height:20px"></span></span>
  <span class="markedContent"><span dir="ltr"> </span><span dir="rtl" style="position:absolute;top:0;left:136px;width:100px;height:20px">תחילת שורה</span></span>
  <span class="markedContent"></span><span class="markedContent"><br><span dir="rtl" style="position:absolute;top:25px;left:176px;width:60px;height:20px">המשך</span></span></div></div>`.replaceAll(
      />\s*\n\s*</g,
      "><",
    );
  document.body.append(viewer);
  const layer = viewer.querySelector<HTMLElement>(".textLayer")!;
  const [a, b, c, d] = Array.from(layer.querySelectorAll<HTMLElement>("span[dir]:last-child"));
  b!.textContent = token;
  const runtime = {
    document: {
      numPages: 1,
      getPage: async () => ({
        getTextContent: async () => ({ items: [{ str: textLayerText(layer, true)! }] }),
      }),
    },
    eventBus: { on: () => {}, off: () => {} },
    viewer: {
      viewer,
      getPageView: () => ({
        textLayer: { div: layer },
        pdfPage: { view: [0, 0, 400, 400], rotate: 0, userUnit: 1 },
      }),
    },
  } as unknown as ScientPdfRuntime;
  return {
    layer,
    runtime,
    left: a!,
    middle: b!,
    right: c!,
    last: d!,
    [Symbol.dispose]() {
      document.getSelection()?.removeAllRanges();
      viewer.remove();
    },
  };
}

it.each(["65", "MRI"])("selects a complete RTL line through %s in either direction", (token) => {
  using f = fixture(token);
  const raw = textLayerText(f.layer);
  const rect = f.right.getBoundingClientRect();
  repairPdfReadingOrder(f.layer);
  repairPdfReadingOrder(f.layer);
  expect(f.right.getBoundingClientRect().toJSON()).toEqual(rect.toJSON());
  const expected = `תחילת שורה ${token} סוף שורה\nהמשך`;
  expect(textLayerText(f.layer)).toBe("\n" + expected);
  expect(textLayerText(f.layer, true)).toBe(raw);
  const s = document.getSelection()!;
  for (const reverse of [false, true]) {
    const start = f.right.firstChild!,
      end = f.last.firstChild!;
    if (reverse) s.setBaseAndExtent(end, 4, start, 0);
    else s.setBaseAndExtent(start, 0, end, 4);
    const result = readPdfTextSelection(f.runtime, s);
    expect(result._tag).toBe("Ready");
    if (result._tag === "Ready") {
      const page = result.pages[0]!;
      expect(page.text.slice(page.start, page.end)).toBe(expected);
    }
  }
  f.left.innerHTML = 'סוף <span class="highlight">שורה</span>';
  expect(textLayerText(f.layer, true)).toBe(raw);
  expect(
    textRangeDomRanges(f.layer, 1, 9, true)
      .map((r) => r.toString())
      .join(""),
  ).toBe("סוף שורה");
});
it.each(["column", "rotated", "already ordered", "ocr", "arabic", "multi", "ordinary"])(
  "skips %s",
  (reason) => {
    using f = fixture("65");
    if (reason === "column") f.right.style.left = "340px";
    if (reason === "rotated") f.middle.style.setProperty("--rotate", "90deg");
    if (reason === "already ordered") {
      f.left.style.left = "136px";
      f.right.style.left = "0px";
    }
    if (reason === "ocr") f.left.parentElement!.id = "scient-ocr-text-1";
    if (reason === "arabic") f.left.textContent = "عربي";
    if (reason === "multi") f.middle.textContent = "MRI 12";
    if (reason === "ordinary") f.middle.dir = "rtl";
    const before = f.layer.innerHTML;
    repairPdfReadingOrder(f.layer);
    expect(f.layer.innerHTML).toBe(before);
  },
);

it.each([true, false])(
  "reopens exact citations with their own offsets (original order %s)",
  async (sourceOrder) => {
    using f = fixture("65");
    const raw = textLayerText(f.layer)!;
    repairPdfReadingOrder(f.layer);
    const text = sourceOrder ? raw : textLayerText(f.layer)!;
    const quote = sourceOrder ? "סוף שורה 65" : "תחילת שורה 65";
    const result = pdfTextTarget({
      document: pdfDocumentIdentity(
        workspacePdfSource({
          environmentId: EnvironmentId.make("local"),
          workspaceRoot: "/project",
          relativePath: "test.pdf",
          fileName: "test.pdf",
        }),
      )!,
      material: null,
      pages: [
        {
          page: 1,
          viewBox: [0, 0, 400, 400],
          rotation: 0,
          userUnit: 1,
          text,
          start: 1,
          end: 1 + quote.length,
        },
      ],
    });
    if (result._tag !== "Target") throw new Error(result.reason);
    const located = await locatePdfQuote(f.runtime, result.target, new AbortController().signal);
    expect(located.outcome._tag).toBe("Exact");
    const range = located.highlight!.ranges[0]!;
    expect(
      textRangeDomRanges(f.layer, range.start, range.end, range.sourceOrder)
        .map((r) => r.toString())
        .join(""),
    ).toBe(quote);

    // The same passage survives an unrelated change elsewhere on the page.
    f.last.textContent = "עמוד חדש";
    const moved = await locatePdfQuote(f.runtime, result.target, new AbortController().signal);
    expect(moved.outcome._tag).toBe("Relocated");
    const found = moved.highlight!.ranges[0]!;
    expect(
      textRangeDomRanges(f.layer, found.start, found.end, found.sourceOrder)
        .map((r) => r.toString())
        .join(""),
    ).toBe(quote);
    const painter = paintPdfAnnotations(f.runtime, f.layer.parentElement!);
    try {
      painter.update([
        {
          annotationId: "ann_original",
          anchor: { extractor: result.target.extractor, selector: result.target.selector },
          revision: 1,
          highlighted: true,
          note: "",
          createdAt: "t",
          createdBy: "user",
          updatedAt: "t",
          updatedBy: "user",
          deletedAt: null,
        },
      ]);
      expect(painter.boundsOf("ann_original")).not.toBeNull();
    } finally {
      painter.dispose();
    }
    f.last.textContent = quote;
    expect(
      (await locatePdfQuote(f.runtime, result.target, new AbortController().signal)).outcome._tag,
    ).toBe("Ambiguous");
  },
);

it.each([90, 180, 270])("keeps the same reading order on a page rotated %i degrees", (rotation) => {
  using f = fixture("MRI");
  f.layer.dataset.mainRotation = String(rotation);
  f.layer.style.transform = "rotate(" + rotation + "deg)";
  repairPdfReadingOrder(f.layer);
  expect(textLayerText(f.layer)).toBe("\nתחילת שורה MRI סוף שורה\nהמשך");
});

it("leaves Latin tokens in an English paragraph in source order", () => {
  using f = fixture("MRI");
  f.last.dir = "ltr";
  f.last.textContent = "English paragraph";
  const previous = f.last.parentElement!.cloneNode(true);
  f.layer.prepend(previous);
  const before = f.layer.innerHTML;
  repairPdfReadingOrder(f.layer);
  expect(f.layer.innerHTML).toBe(before);
});

it.each(["65", "MRI"])("recognizes a first line with no break before %s", (token) => {
  using f = fixture(token);
  f.layer.querySelector("br")!.remove();
  const before = textLayerText(f.layer);
  repairPdfReadingOrder(f.layer);
  expect(textLayerText(f.layer)).toBe("תחילת שורה " + token + " סוף שורה\nהמשך");
  expect(textLayerText(f.layer, true)).toBe(before);
});

it.each([0, 5, 40])("preserves consecutive mixed LTR lines with right edges %ipx apart", (gap) => {
  using f = fixture("MRI");
  const row = [f.left, f.middle, f.right].map((span) => span.parentElement!);
  for (const index of [1, 2]) {
    for (const wrapper of row) {
      const copy = wrapper.cloneNode(true) as HTMLElement;
      const run = copy.lastElementChild as HTMLElement;
      run.style.top = index * 25 + "px";
      if (wrapper === f.right.parentElement) run.style.width = 100 - index * gap + "px";
      if (wrapper === f.middle.parentElement) run.textContent = "CT";
      f.last.parentElement!.before(copy);
    }
  }
  // The final short line is flush left.
  f.last.style.top = "75px";
  f.last.style.left = "0";
  const before = f.layer.innerHTML;
  repairPdfReadingOrder(f.layer);
  expect(f.layer.innerHTML).toBe(before);
});

it.each(["indented first line", "nearly aligned", "justified"])(
  "keeps ambiguous Latin text in source order (%s)",
  (layout) => {
    using f = fixture("MRI");
    f.layer.querySelector("br")!.remove();
    if (layout === "indented first line") {
      f.last.style.left = "-24px";
      f.last.style.width = "260px";
    } else if (layout === "nearly aligned") {
      f.last.style.width = "55px";
    } else {
      f.last.style.left = "0";
      f.last.style.width = "236px";
    }
    const before = f.layer.innerHTML;
    repairPdfReadingOrder(f.layer);
    expect(f.layer.innerHTML).toBe(before);
  },
);

it("recognizes a justified Hebrew sentence ending at the left after a full Hebrew line", () => {
  using f = fixture("MRI");
  f.last.style.top = "-25px";
  f.last.style.left = "0";
  f.last.style.width = "236px";
  f.layer.prepend(f.last.parentElement!);
  f.layer.append(document.createElement("br"));
  f.left.textContent += ".";
  repairPdfReadingOrder(f.layer);
  expect(textLayerText(f.layer)).toContain("תחילת שורה MRI סוף שורה.");
});
