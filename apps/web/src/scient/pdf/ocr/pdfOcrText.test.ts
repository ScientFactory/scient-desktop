import { describe, expect, it } from "vite-plus/test";

import { textContentText } from "../anchors/pdfTextLayer";
import {
  pdfOcrTextContent,
  type PdfOcrLine,
  type PdfOcrPageText,
  type PdfOcrViewport,
} from "./pdfOcrText";

const WIDTH = 612;
const HEIGHT = 792;
const upright: PdfOcrViewport = {
  width: WIDTH,
  height: HEIGHT,
  convertToPdfPoint: (x, y) => [x, HEIGHT - y],
};

const word = (text: string, x0: number, x1: number, confidence = 90) => ({
  text,
  confidence,
  box: { x0, y0: 0.1, x1, y1: 0.12 },
});
const line = (rtl: boolean, words: PdfOcrLine["words"], y0 = 0.1): PdfOcrLine => ({
  rtl,
  box: { x0: 0, y0, x1: 1, y1: y0 + 0.02 },
  words,
});
const page = (lines: PdfOcrLine[], rotation = 0): PdfOcrPageText => ({
  recognizer: "test",
  rotation,
  lines,
});
const text = (value: PdfOcrPageText, viewport = upright) =>
  textContentText(pdfOcrTextContent(value, viewport, 0.8).items);

describe("recognized page text", () => {
  it("puts runs in the other direction back in their reading order", () => {
    // As Tesseract read the pilot's mixed page: Hebrew lines word by word from the right.
    const hebrew = page([
      line(true, [
        word("המינון", 0.8, 0.9),
        word("היה", 0.74, 0.79),
        word("‎mg‏", 0.69, 0.73),
        word("10-20", 0.6, 0.68),
        word("ליום.", 0.53, 0.58),
      ]),
      line(
        true,
        [
          word("נמדד", 0.66, 0.71),
          word("0.05", 0.6, 0.65),
          word(">", 0.58, 0.59),
          word("‎p‏", 0.55, 0.57),
          word("לאחר", 0.48, 0.54),
        ],
        0.2,
      ),
      // Numbers alone keep the line's order, and noise is dropped.
      line(true, [word("השתתפו", 0.8, 0.9), word("42", 0.7, 0.75), word("~", 0.6, 0.62, 12)], 0.3),
    ]);
    expect(text(hebrew)).toBe("המינון היה 10-20 mg ליום.\nנמדד p < 0.05 לאחר\nהשתתפו 42\n");

    // An English line read left to right reverses a Hebrew phrase inside it.
    const english = page([
      line(false, [word("See", 0.1, 0.15), word("עולם", 0.2, 0.25), word("שלום", 0.26, 0.31)]),
    ]);
    expect(text(english)).toBe("See שלום עולם\n");
  });
});
