import "pdfjs-dist/legacy/build/pdf.mjs";
import { EventBus } from "pdfjs-dist/legacy/web/pdf_viewer.mjs";
import { describe, expect, it } from "vite-plus/test";

import { ScientPdfFindController } from "./pdfFindController";

// Use PDF.js extraction, normalization and offset mapping. A line end has no text-layer glyph.
async function search(text: string, query: string) {
  const eventBus = new EventBus();
  const controller = new ScientPdfFindController({
    eventBus,
    linkService: { page: 1, pagesCount: 1 } as never,
    delay: 0,
  });
  const lines = text.split("\n");
  const items = lines.map((str, i) => ({ str, hasEOL: i < lines.length - 1 }));
  controller.setDocument({
    getPage: async () => ({ getTextContent: async () => ({ items }) }),
  } as never);
  eventBus.dispatch("find", { type: "again", query, matchDiacritics: true, highlightAll: true });
  await controller._firstPageCapability.promise;
  await controller._extractTextPromises[0];
  const source = lines.join("");
  return controller.pageMatches![0].map((start: number, i: number) =>
    source.slice(start, start + controller.pageMatchesLength![0][i]),
  );
}

describe("PDF search across lines", () => {
  it.each([
    ["p-\nvalue p-value pvalue", "p-value", ["p-value", "p-value"]],
    ["p-\nvalue p-value pvalue", "pvalue", ["p-value", "pvalue"]],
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
    expect(await search(text, query)).toEqual(expected);
  });
});
