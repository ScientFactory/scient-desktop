import { describe, expect, it } from "@effect/vitest";

import type { MetadataRequest } from "../metadataHttp.ts";
import { searchWatchService } from "./watchSearch.ts";

const window = { from: "2026-11-19", to: "2026-11-26" };
const pace = <A>(run: () => Promise<A>) => run();

function serve(routes: Record<string, string>): {
  readonly request: MetadataRequest;
  readonly urls: URL[];
} {
  const urls: URL[] = [];
  return {
    urls,
    request: async (url) => {
      urls.push(url);
      const route = Object.keys(routes).find((path) => url.pathname.endsWith(path));
      return route ? { status: 200, body: routes[route]!, url } : { status: 503, body: "", url };
    },
  };
}

const EFETCH = `<?xml version="1.0"?>
<PubmedArticleSet>
  <PubmedArticle>
    <MedlineCitation>
      <PMID>43078099</PMID>
      <Article>
        <Journal><Title>Current biology</Title><JournalIssue><PubDate><Year>2026</Year></PubDate></JournalIssue></Journal>
        <ArticleDate DateType="Electronic"><Year>2026</Year><Month>11</Month><Day>20</Day></ArticleDate>
        <ArticleTitle>Ventral striatal dopamine increases after <i>hippocampal</i> sharp-wave ripples &amp; reward.</ArticleTitle>
        <Abstract><AbstractText>Ripples drive dopamine release.</AbstractText></Abstract>
        <AuthorList><Author><LastName>Janssen</LastName><Initials>MA</Initials></Author></AuthorList>
        <PublicationTypeList><PublicationType>Journal Article</PublicationType></PublicationTypeList>
      </Article>
    </MedlineCitation>
    <PubmedData><ArticleIdList><ArticleId IdType="doi">10.1016/J.CUB.2026.10.074</ArticleId></ArticleIdList></PubmedData>
  </PubmedArticle>
  <PubmedArticle>
    <MedlineCitation>
      <PMID>43000001</PMID>
      <Article>
        <ArticleTitle>Replay and planning in humans</ArticleTitle>
        <Abstract>
          <AbstractText Label="BACKGROUND">Replay supports planning.</AbstractText>
          <AbstractText Label="RESULTS">It predicts choices.</AbstractText>
        </Abstract>
      </Article>
    </MedlineCitation>
  </PubmedArticle>
</PubmedArticleSet>`;

describe("searchWatchService", () => {
  it("reads PubMed by record-creation date, with plain and labelled abstracts", async () => {
    const { request, urls } = serve({
      "esearch.fcgi": JSON.stringify({
        esearchresult: { count: "2", idlist: ["43078099", "43000001"] },
      }),
      "efetch.fcgi": EFETCH,
    });
    const result = await searchWatchService("pubmed", "replay[tiab]", window, {
      request,
      keys: {},
      pace,
    });
    expect(urls[0]!.searchParams.get("datetype")).toBe("crdt");
    expect(urls[0]!.searchParams.get("mindate")).toBe("2026/11/19");
    expect(result.run).toMatchObject({ status: "complete", found: 2, total: 2 });
    expect(result.found[0]).toMatchObject({
      title: "Ventral striatal dopamine increases after hippocampal sharp-wave ripples & reward.",
      published: "2026-11-20",
      abstract: "Ripples drive dopamine release.",
      ids: { pmid: "43078099", doi: "10.1016/j.cub.2026.10.074" },
      venue: "Current biology",
      authors: ["Janssen MA"],
    });
    expect(result.found[1]!.abstract).toBe(
      "BACKGROUND: Replay supports planning. RESULTS: It predicts choices.",
    );
  });

  it("marks an abstract cut short, so a detail past the cut is not reported as missing", async () => {
    const long = "Sentence about replay. ".repeat(200).trim();
    const { request } = serve({
      "esearch.fcgi": JSON.stringify({ esearchresult: { count: "1", idlist: ["1"] } }),
      "efetch.fcgi": `<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>1</PMID><Article><ArticleTitle>Replay in rats</ArticleTitle><Abstract><AbstractText>${long}</AbstractText></Abstract></Article></MedlineCitation></PubmedArticle></PubmedArticleSet>`,
    });
    const result = await searchWatchService("pubmed", "replay[tiab]", window, {
      request,
      keys: {},
      pace,
    });
    expect(result.found[0]!.abstract).toHaveLength(3_000);
    expect(result.found[0]!.abstractCut).toBe(true);
  });

  it("cleans the spaces OpenAlex leaves around names, which the stored run would refuse", async () => {
    const { request } = serve({
      "/works": JSON.stringify({
        meta: { count: 1 },
        results: [
          {
            id: "https://openalex.org/W1",
            title: " Working memory capacity in macaques ",
            publication_date: "2026-11-20",
            authorships: [{ author: { display_name: " Aditi Singh" } }],
            primary_location: { source: { display_name: "Neuron " } },
          },
        ],
      }),
    });
    const result = await searchWatchService("openalex", "memory", window, {
      request,
      keys: {},
      pace,
    });
    expect(result.found[0]).toMatchObject({
      title: "Working memory capacity in macaques",
      authors: ["Aditi Singh"],
      venue: "Neuron",
      ids: { openalex: "W1" },
    });
  });

  it("splits a window holding more than one search returns, newest days first on OpenAlex", async () => {
    const asked: string[] = [];
    const request: MetadataRequest = async (url) => {
      const filter = url.searchParams.get("filter") ?? "";
      const span = /from_publication_date:([\d-]+),to_publication_date:([\d-]+)/u.exec(filter)!;
      asked.push(`${span[1]}..${span[2]}`);
      const whole = span[1] === "2026-11-19" && span[2] === "2026-11-26";
      const body = whole
        ? { meta: { count: 5_000 }, results: [] }
        : {
            meta: { count: 1 },
            results: [
              {
                id: `https://openalex.org/W${asked.length}`,
                title: `Paper about memory ${span[1]}`,
              },
            ],
          };
      return { status: 200, body: JSON.stringify(body), url };
    };
    const result = await searchWatchService("openalex", "memory", window, {
      request,
      keys: {},
      pace,
    });
    expect(asked).toEqual([
      "2026-11-19..2026-11-26",
      "2026-11-23..2026-11-26",
      "2026-11-19..2026-11-22",
    ]);
    expect(result.run).toMatchObject({ status: "complete", found: 2 });
  });

  it("skips a single day too full to read and goes on with the rest", async () => {
    // Every span holding Nov 19 is too full; the other days hold one paper each.
    const request: MetadataRequest = async (url) => {
      const filter = url.searchParams.get("filter") ?? "";
      const from = /from_publication_date:([\d-]+)/u.exec(filter)?.[1] ?? "";
      const to = /to_publication_date:([\d-]+)/u.exec(filter)?.[1] ?? "";
      const full = from <= "2026-11-19" && to >= "2026-11-19";
      const body = full
        ? { meta: { count: 5_000 }, results: [] }
        : {
            meta: { count: 1 },
            results: [{ id: `https://openalex.org/W${from}`, title: `Paper about memory ${from}` }],
          };
      return { status: 200, body: JSON.stringify(body), url };
    };
    const result = await searchWatchService("openalex", "memory", window, {
      request,
      keys: {},
      pace,
    });
    expect(result.run).toMatchObject({ status: "partial", coveredTo: "2026-11-26" });
    expect(result.found.length).toBeGreaterThan(0);
  });

  it("reports a service that does not answer as failed, without throwing", async () => {
    const result = await searchWatchService("openalex", "replay", window, {
      request: serve({}).request,
      keys: {},
      pace,
    });
    expect(result.run).toMatchObject({ service: "openalex", status: "failed", found: 0 });
    expect(result.found).toEqual([]);
  });

  it("fails a service that answers with fewer records than it counted, so no day is passed over", async () => {
    const options = (routes: Record<string, string>) => ({
      request: serve(routes).request,
      keys: {},
      pace,
    });
    const shortFetch = await searchWatchService(
      "pubmed",
      "replay[tiab]",
      window,
      options({
        "esearch.fcgi": JSON.stringify({ esearchresult: { count: "1", idlist: ["1"] } }),
        "efetch.fcgi": "<PubmedArticleSet></PubmedArticleSet>",
      }),
    );
    expect(shortFetch.run).toMatchObject({
      status: "failed",
      error: "PubMed sent 0 of 1 records.",
    });
    const arxivError = await searchWatchService(
      "arxiv",
      "abs:replay",
      window,
      options({
        "/api/query": `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/"><opensearch:totalResults>1</opensearch:totalResults><entry><id>http://arxiv.org/api/errors#bad_query</id><title>Error</title><summary>malformed query</summary></entry></feed>`,
      }),
    );
    expect(arxivError.run).toMatchObject({ status: "failed", error: "arXiv: malformed query" });
    const arxivShort = await searchWatchService(
      "arxiv",
      "abs:replay",
      window,
      options({
        "/api/query": `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/"><opensearch:totalResults>3</opensearch:totalResults></feed>`,
      }),
    );
    expect(arxivShort.run).toMatchObject({ status: "failed", error: "arXiv sent 0 of 3 records." });
  });
});
