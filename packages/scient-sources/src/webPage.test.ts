import { describe, expect, it } from "@effect/vitest";

import { webPageCandidate, webPageIdentifiers, type ScientSourceWebPage } from "./webPage.ts";

const page = (input: Partial<ScientSourceWebPage>): ScientSourceWebPage => ({
  url: "https://example.org/",
  title: null,
  selection: null,
  meta: [],
  ...input,
});

describe("web pages saved to the Library", () => {
  it("reads an article's Highwire Press tags", () => {
    const article = page({
      url: "https://journal.example/articles/42",
      title: "Journal site | Article",
      meta: [
        { name: "citation_title", content: "Early antibiotics in sepsis" },
        { name: "citation_author", content: "Lovelace, Ada" },
        { name: "citation_author", content: "Grace Hopper" },
        { name: "citation_publication_date", content: "2024/03/05" },
        { name: "citation_journal_title", content: "Critical Care" },
        { name: "citation_doi", content: "doi:10.1000/CC.2024.42" },
        { name: "citation_firstpage", content: "10" },
        { name: "citation_lastpage", content: "19" },
      ],
    });
    expect(webPageCandidate(article, "web_1")).toMatchObject({
      type: "article",
      title: "Early antibiotics in sepsis",
      creators: [
        { familyName: "Lovelace", givenName: "Ada", literalName: null },
        { familyName: null, givenName: null, literalName: "Grace Hopper" },
      ],
      issuedRaw: "2024-03-05",
      issuedYear: 2024,
      containerTitle: "Critical Care",
      pages: "10-19",
      url: "https://journal.example/articles/42",
      identifiers: [{ scheme: "doi", value: "10.1000/cc.2024.42" }],
    });
  });

  it("takes identifiers from DOI, PubMed and arXiv addresses when the page has no tags", () => {
    expect(webPageIdentifiers(page({ url: "https://doi.org/10.1000/abc.1" }))).toEqual([
      { scheme: "doi", value: "10.1000/abc.1" },
    ]);
    expect(webPageIdentifiers(page({ url: "https://pubmed.ncbi.nlm.nih.gov/31234567/" }))).toEqual([
      { scheme: "pmid", value: "31234567" },
    ]);
    expect(webPageIdentifiers(page({ url: "https://arxiv.org/abs/2401.01234v2" }))).toEqual([
      { scheme: "arxiv", value: "2401.01234" },
    ]);
    expect(
      webPageIdentifiers(
        page({ url: "https://publisher.example/doi/full/10.1002/anie.2024%2F01" }),
      ),
    ).toEqual([{ scheme: "doi", value: "10.1002/anie.2024/01" }]);
    for (const [content, value] of [
      ["10.1016/0304-405X(76)90026-X", "10.1016/0304-405x(76)90026-x"],
      ["10.1234/abc(42)", "10.1234/abc(42)"],
      [
        "doi:10.1002/(SICI)1097-4571(199806)49:8<693::AID-ASI4>3.0.CO;2-O",
        "10.1002/(sici)1097-4571(199806)49:8<693::aid-asi4>3.0.co;2-o",
      ],
      ["Journal 12 (2024), 10.1234/abc.", "10.1234/abc"],
    ] as const)
      expect(webPageIdentifiers(page({ meta: [{ name: "citation_doi", content }] }))).toEqual([
        { scheme: "doi", value },
      ]);
  });
});
