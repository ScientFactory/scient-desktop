import "pdfjs-dist/legacy/build/pdf.mjs";
import { EventBus } from "pdfjs-dist/legacy/web/pdf_viewer.mjs";
import { describe, expect, it } from "vite-plus/test";

import { ScientPdfFindController } from "./pdfFindController";

// Use PDF.js extraction, normalization and offset mapping. A line end has no text-layer glyph.
async function searchPages(pages: readonly string[], query: string) {
  const eventBus = new EventBus();
  const controller = new ScientPdfFindController({
    eventBus,
    linkService: { page: 1, pagesCount: pages.length } as never,
    delay: 0,
  });
  controller.setDocument({
    getPage: async (page: number) => {
      const lines = pages[page - 1]!.split("\n");
      const items = lines.map((str, i) => ({ str, hasEOL: i < lines.length - 1 }));
      return { getTextContent: async () => ({ items }) };
    },
  } as never);
  eventBus.dispatch("find", { type: "again", query, matchDiacritics: true, highlightAll: true });
  await controller._firstPageCapability.promise;
  await controller._extractTextPromises[pages.length - 1];
  return pages.map((text, page) => {
    const source = text.replaceAll("\n", "");
    return controller.pageMatches![page].map((start: number, i: number) =>
      source.slice(start, start + controller.pageMatchesLength![page][i]),
    );
  });
}

describe("PDF search across lines", () => {
  it("distinguishes wraps and accents as a query moves between pages", async () => {
    const pages = ["pvalue", "p-\nvalue", "pvalué", "p-\nvalué", "p-\nvalue", "pvalue"];
    expect(await searchPages(pages, "pvalue")).toEqual([
      ["pvalue"],
      ["p-value"],
      [],
      [],
      ["p-value"],
      ["pvalue"],
    ]);
  });

  it.each([
    ["café cooperate", "\u00ad", []],
    ["co\u00adoperate", "cooperate", ["co\u00adoperate"]],
    ["cooperate", "co\u00adoperate", ["cooperate"]],
    ["cafe\u0301-\nteria", "caféteria", ["cafe\u0301-teria"]],
    ["Wi-\nFi", "wi-fi", ["Wi-Fi"]],
    ["Wi-Fi only", "wi\u2011fi", ["Wi-Fi"]],
    ["Wi\u2011Fi only", "wi-fi", ["Wi\u2011Fi"]],
    ["foo-\n-\nbar", "foo--bar", ["foo--bar"]],
    ["foo-\n-\nbar", "- bar", []],
    ["p-\nvalue p-value pvalue", "p-value", ["p-value", "p-value"]],
    ["p-\nvalue p-value pvalue", "pvalue", ["p-value", "pvalue"]],
    ["p\u00ad\nvalue", "p-value", ["p\u00advalue"]],
    ["p\u00ad\nvalue", "pvalue", ["p\u00advalue"]],
    ["第3\n章", "第3章", ["第3章"]],
    ["２０２０\n年", "2020年", ["２０２０年"]],
    // Full-width letters and digits and Latin ligatures, as T3's viewer matches them.
    ["Part ＸＲ１０７", "xr107", ["ＸＲ１０７"]],
    ["XR107", "ｘｒ１０７", ["XR107"]],
    ["an oﬃce job", "office", ["oﬃce"]],
    ["office", "oﬃce", ["office"]],
    ["mRNA\nの発現 mRNA の発現", "mRNAの発現", ["mRNAの発現"]],
    ["mRNA\nの発現 mRNA の発現", "mRNA の発現", ["mRNAの発現", "mRNA の発現"]],
    ["使用了PCR\n方法", "PCR方法", ["PCR方法"]],
    ["mRNA\n\nの発現", "mRNAの発現", []],
    ["第3\n章 after", "章 after", ["章 after"]],
    ["one\n  \ntwo", "one two", []],
    ["COVID-\n \n19", "COVID-19", []],
    ["β-\nblocker", "β-blocker", ["β-blocker"]],
    ["non-\nlinear p-\nvalue", "nonlinear p-value", ["non-linear p-value"]],
    ["İzmir café-\nétude", "izmir café-étude", ["İzmir café-étude"]],
    ["İzmir café-\nétude", "étude", ["étude"]],
    ["COVID-\n19", "COVID-19", ["COVID-19"]],
    ["COVID-\n19", "COVID19", []],
    ["2020-\n2021", "2020-2021", ["2020-2021"]],
    ["人々\nの暮らし", "人々の暮らし", ["人々の暮らし"]],
    ["人〻\nの暮らし", "人〻の暮らし", ["人〻の暮らし"]],
    ["ｶﾀ\nｶﾅ", "ｶﾀｶﾅ", ["ｶﾀｶﾅ"]],
    ["ㇰ\nカ", "ㇰカ", ["ㇰカ"]],
    ["季度\n报告 季度 报告", "季度报告", ["季度报告"]],
    ["四半期\nレポート", "四半期レポート", ["四半期レポート"]],
    ["人々 の暮らし", "人々の暮らし", []],
    ["人々\nの暮らし then", "then", ["then"]],
    ["p-\nvalue and pvalue", "pvalue and p-value", []],
    ["non-\nlinear", "non", ["non"]],
    ["non-\nlinear", "linear", ["linear"]],
    ["p-\nvalue", "p-", ["p-"]],
    ["p-\nvalue", "p.value", []],
    ["p-\nvalue café", "cafe", []],
    ["p-\nvalue a+b (a.b)", "a+b (a.b)", ["a+b (a.b)"]],
    ["p-\nvalue", "p‐value", ["p-value"]],
    ["p‐\nvalue", "pvalue", ["p‐value"]],
    ["a list -\nitem", "list - item", ["list -item"]],
    ["ניסוי\nקליני", "ניסוי קליני", ["ניסויקליני"]],
    ["COVID-\n\n19", "COVID-19", []],
    ["one\n\ntwo", "one two", []],
    ["研究\n\n成果", "研究成果", []],
    ["COVID-\n\n19 COVID-\n19", "19", ["19", "19"]],
  ] as const)("searches %j for %j", async (text, query, expected) => {
    expect(await searchPages([text], query)).toEqual([expected]);
  });
});
