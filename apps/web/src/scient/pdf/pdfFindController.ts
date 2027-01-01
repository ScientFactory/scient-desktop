import { PDFFindController } from "pdfjs-dist/legacy/web/pdf_viewer.mjs";

// PDF.js finds in decomposed text, where Turkish İ is I plus a combining dot above, and the reader
// matches accents, so a typed "i" missed İ. Find runs without that dot on both sides and maps the
// matches back; every other accent still counts, as in T3's PDF find.
const DOTTED_I = /(?<=[Ii])\u0307/g;

// PDF.js already joins most ideographs and kana. These additional characters can
// precede a wrap too, but a space or a paragraph break must still separate words.
const KANA_WRAP = /([々〻〱-〵ㇰ-ㇿｦ-ﾟ])\n(?=[\p{Ideographic}々〻〱-〵ぁ-ヿㇰ-ㇿｦ-ﾟ])/gu;
const WORD_WRAP = /([\p{L}\p{M}])[-‐\u00ad]\n(?=\p{L})/gu;

function normalizeFindTerm(term: string) {
  return term
    .replaceAll("\u00ad", "")
    .replace(DOTTED_I, "")
    .replace(/[\u2010\u2011]/g, "-");
}

export class ScientPdfFindController extends PDFFindController {
  // Called once at extraction by the legacy viewer patch, before PDF.js discards
  // line ends. A soft hyphen keeps the original glyph's width in the offset map
  // and lets Find accept either spelling without changing literal inline dashes.
  prepareFindText(text: string) {
    // Line ends have no glyph. Join the whole chain before PDF.js consumes its first wrap.
    text = text
      .replaceAll("\u2011", "-")
      .replace(/\S-(?:\n-)+\n/gu, (chain) => chain.replaceAll("\n", ""));
    if (text.includes("-\n") || text.includes("‐\n") || text.includes("\u00ad\n"))
      text = text.replace(WORD_WRAP, "$1\u00ad");
    return text.replace(KANA_WRAP, "$1");
  }

  override match(query: string | string[], pageContent: string, pageIndex: number) {
    const normalizedQuery =
      typeof query === "string"
        ? normalizeFindTerm(query)
        : query.map(normalizeFindTerm).filter(Boolean);
    // On accented pages PDF.js appends a lookahead even to an empty pattern.
    if (!normalizedQuery.length) return [];
    if (!pageContent.includes("\u0307"))
      return super.match(normalizedQuery, pageContent, pageIndex);
    // Where each dropped dot was, in the text searched without them.
    const dots: number[] = [];
    const undotted = pageContent.replace(DOTTED_I, (_dot, offset: number) => {
      dots.push(offset - dots.length);
      return "";
    });
    const matches = super.match(normalizedQuery, undotted, pageIndex);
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
