import { describe, expect, it } from "vite-plus/test";

import { publisherMark } from "./publisherMarks";

type Evidence = {
  type?: string;
  doi?: string;
  containerTitle?: string | null;
  publisher?: string | null;
  url?: string | null;
};

function markFor(evidence: Evidence) {
  return publisherMark({
    type: evidence.type ?? "article",
    containerTitle: evidence.containerTitle ?? null,
    publisher: evidence.publisher ?? null,
    identifiers: evidence.doi ? [{ scheme: "doi", value: evidence.doi }] : [],
    url: evidence.url ?? null,
  });
}

const nameOf = (evidence: Evidence) => markFor(evidence)?.name ?? null;

describe("publisherMark", () => {
  // regression: PubMed imports link to pubmed.gov, which is an index, not the journal
  it("never shows an index such as PubMed in place of the journal", () => {
    expect(nameOf({ url: "https://pubmed.ncbi.nlm.nih.gov/32098899/" })).toBeNull();
    expect(
      nameOf({ doi: "10.20471/acc.2020.1", url: "https://pubmed.ncbi.nlm.nih.gov/32098899/" }),
    ).toBeNull();
  });

  // regression: Cold Spring Harbor's journals share bioRxiv's DOI prefix
  it("does not give bioRxiv's icon to Cold Spring Harbor journal articles", () => {
    expect(
      nameOf({ doi: "10.1101/gad.353379.125", containerTitle: "Genes & Development" }),
    ).toBeNull();
    expect(nameOf({ doi: "10.1101/gr.278000.123" })).toBeNull();
  });
});
