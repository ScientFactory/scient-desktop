import { PDFFindController } from "pdfjs-dist/legacy/web/pdf_viewer.mjs";

// PDF.js finds in decomposed text, where Turkish İ is I plus a combining dot above, and the reader
// matches accents, so a typed "i" missed İ. Find runs without that dot on both sides and maps the
// matches back; every other accent still counts, as in T3's PDF find.
const DOTTED_I = /(?<=[Ii])\u0307/g;

/** PDF.js's find controller, with a typed "i" also finding Turkish İ. */
export class ScientPdfFindController extends PDFFindController {
  override match(query: string | string[], pageContent: string, pageIndex: number) {
    const undottedQuery =
      typeof query === "string"
        ? query.replace(DOTTED_I, "")
        : query.map((term) => term.replace(DOTTED_I, ""));
    if (!pageContent.includes("\u0307")) return super.match(undottedQuery, pageContent, pageIndex);
    // Where each dropped dot was, in the text searched without them.
    const dots: number[] = [];
    const undotted = pageContent.replace(DOTTED_I, (_dot, offset: number) => {
      dots.push(offset - dots.length);
      return "";
    });
    const matches = super.match(undottedQuery, undotted, pageIndex);
    let before = 0;
    return matches?.map(({ index, length }) => {
      while (before < dots.length && dots[before]! <= index) before += 1;
      // A match ending on an İ takes its dot.
      let through = before;
      while (through < dots.length && dots[through]! <= index + length) through += 1;
      return { index: index + before, length: length + through - before };
    });
  }
}
