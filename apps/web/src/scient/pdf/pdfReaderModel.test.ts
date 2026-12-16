import { describe, expect, it } from "vite-plus/test";

import {
  applyPdfZoomStep,
  clampPdfPage,
  parseSafePdfExternalUrl,
  parsePdfPageInput,
  pdfZoomOrigin,
  pinchPdfZoom,
} from "./pdfReaderModel";

describe("PDF reader model", () => {
  it("keeps Fit until a keyboard or toolbar step moves in the requested direction", () => {
    const changes: number[] = [];
    const record = (next: number) => changes.push(next);
    applyPdfZoomStep(0.1, "out", record);
    applyPdfZoomStep(6, "in", record);
    applyPdfZoomStep(0.25, "out", record);
    applyPdfZoomStep(5, "in", record);
    expect(changes).toEqual([]);
    applyPdfZoomStep(0.1, "in", record);
    applyPdfZoomStep(6, "out", record);
    expect(changes).toEqual([0.3, 4.95]);
  });

  it("clamps and validates typed page numbers", () => {
    expect(clampPdfPage(0, 20)).toBe(1);
    expect(clampPdfPage(25, 20)).toBe(20);
    expect(parsePdfPageInput(" 12 ", 20)).toBe(12);
    expect(parsePdfPageInput("0", 20)).toBeNull();
    expect(parsePdfPageInput("21", 20)).toBeNull();
    expect(parsePdfPageInput("2.5", 20)).toBeNull();
  });

  it("keeps Fit outside manual limits until the pinch moves toward the range", () => {
    expect(pinchPdfZoom(0.1, 0.9)).toBe(0.1);
    expect(pinchPdfZoom(0.1, 1)).toBe(0.1);
    expect(pinchPdfZoom(6, 1.1)).toBe(6);
    expect(pinchPdfZoom(0.1, 1.1)).toBe(0.25);
    expect(pinchPdfZoom(6, 0.9)).toBe(5);
    expect(pinchPdfZoom(1, 1.2)).toBe(1.2);
  });

  it("anchors zoom at the screen point even when the viewer sits inside offset panels", () => {
    // PDF.js subtracts containerTopLeft, its offsetTop/offsetLeft, from the origin.
    const container = {
      getBoundingClientRect: () => ({ left: 300, top: 50 }),
      clientLeft: 8,
      clientTop: 8,
    };
    const [x, y] = pdfZoomOrigin({ containerTopLeft: [40, 120] }, container, 500, 200);
    expect([x - 120, y - 40]).toEqual([192, 142]);
  });

  it("allows only browser-safe PDF outline URLs", () => {
    expect(parseSafePdfExternalUrl("https://example.com/paper#results")).toBe(
      "https://example.com/paper#results",
    );
    expect(parseSafePdfExternalUrl("http://example.com/")).toBe("http://example.com/");
    expect(parseSafePdfExternalUrl("javascript:alert(1)")).toBeNull();
    expect(parseSafePdfExternalUrl("file:///etc/passwd")).toBeNull();
    expect(parseSafePdfExternalUrl("data:text/html,unsafe")).toBeNull();
    expect(parseSafePdfExternalUrl("not a URL")).toBeNull();
  });
});
