import { PDFFindController } from "pdfjs-dist/legacy/web/pdf_viewer.mjs";

// PDF.js finds in decomposed text, where Turkish İ is I plus a combining dot above, and the reader
// matches accents, so a typed "i" missed İ. Find runs without that dot on both sides and maps the
// matches back; every other accent still counts, as in T3's PDF find.
const DOTTED_I = /(?<=[Ii])\u0307/g;

// PDF.js already joins most ideographs and kana. These additional characters can
// precede a wrap too, but a space or a paragraph break must still separate words.
const KANA_WRAP = /([々〻〱-〵ㇰ-ㇿｦ-ﾟ])\n(?=[\p{Ideographic}々〻〱-〵ぁ-ヿㇰ-ㇿｦ-ﾟ])/gu;
const WORD_WRAP = /([\p{L}\p{M}])[-‐\u00ad]\n(?=\p{L})/gu;

export class ScientPdfFindController extends PDFFindController {
  // Called once at extraction by the legacy viewer patch, before PDF.js discards
  // line ends. A soft hyphen keeps the original glyph's width in the offset map
  // and lets Find accept either spelling without changing literal inline dashes.
  prepareFindText(text: string) {
    if (text.includes("-\n") || text.includes("‐\n") || text.includes("\u00ad\n"))
      text = text.replace(WORD_WRAP, "$1\u00ad");
    return text.replace(KANA_WRAP, "$1");
  }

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
