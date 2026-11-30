import type { LiteratureWatchRunPlan } from "@scientfactory/scient-sources";
import { describe, expect, it, vi } from "@effect/vitest";

import type { MetadataRequest } from "../metadataHttp.ts";
import { searchWatchService } from "./watchSearch.ts";

const days = { from: "2026-11-19", to: "2026-11-26" };
const week: LiteratureWatchRunPlan = {
  window: days,
  spans: [{ ...days, lane: "regular" }],
  retryFirst: false,
};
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
    const result = await searchWatchService("pubmed", "replay[tiab]", week, {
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
    const result = await searchWatchService("pubmed", "replay[tiab]", week, {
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
    const result = await searchWatchService("openalex", "memory", week, {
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
    const result = await searchWatchService("openalex", "memory", week, {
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

  it("blocks a single day with more papers than a run can read and goes on with the rest", async () => {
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
            results: [
              {
                id: `https://openalex.org/W${from.replaceAll("-", "")}`,
                title: `Paper about memory ${from}`,
              },
            ],
          };
      return { status: 200, body: JSON.stringify(body), url };
    };
    const result = await searchWatchService("openalex", "memory", week, {
      request,
      keys: {},
      pace,
    });
    expect(result.run).toMatchObject({
      status: "partial",
      blocked: [{ from: "2026-11-19", to: "2026-11-19" }],
      read: [{ from: "2026-11-20", to: "2026-11-26" }],
    });
    expect(result.found.length).toBeGreaterThan(0);
  });

  it("reports a service that does not answer as failed, without throwing", async () => {
    const result = await searchWatchService("openalex", "replay", week, {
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
      week,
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
      week,
      options({
        "/api/query": `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/"><opensearch:totalResults>1</opensearch:totalResults><entry><id>http://arxiv.org/api/errors#bad_query</id><title>Error</title><summary>malformed query</summary></entry></feed>`,
      }),
    );
    expect(arxivError.run).toMatchObject({ status: "failed", error: "arXiv: malformed query" });
    const arxivShort = await searchWatchService(
      "arxiv",
      "abs:replay",
      week,
      options({
        "/api/query": `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/"><opensearch:totalResults>3</opensearch:totalResults></feed>`,
      }),
    );
    expect(arxivShort.run).toMatchObject({ status: "failed", error: "arXiv sent 0 of 3 records." });
  });

  describe("owed days", () => {
    const oneDay = (day: string, lane: "regular" | "retry" = "regular") => ({
      from: day,
      to: day,
      lane,
    });
    // OpenAlex with `count` works per day, served in pages of 100.
    const openAlex =
      (counts: Record<string, number>, failOn?: string): MetadataRequest =>
      async (url) => {
        const day = /from_publication_date:([\d-]+)/u.exec(url.searchParams.get("filter")!)![1]!;
        if (day === failOn) return { status: 503, body: "", url };
        const count = counts[day] ?? 0;
        const page = Number(url.searchParams.get("page"));
        const results = Array.from(
          { length: Math.max(0, Math.min(100, count - (page - 1) * 100)) },
          (_, index) => ({
            id: `https://openalex.org/W${day.replaceAll("-", "")}${(page - 1) * 100 + index}`,
            title: `Paper ${index} about memory on ${day}`,
          }),
        );
        return { status: 200, body: JSON.stringify({ meta: { count }, results }), url };
      };

    it("reads a single day of up to a whole run's papers, and leaves a day it has no room for", async () => {
      const result = await searchWatchService(
        "openalex",
        "memory",
        {
          window: { from: "2026-11-25", to: "2026-11-26" },
          spans: [oneDay("2026-11-26"), oneDay("2026-11-25")],
          retryFirst: false,
        },
        { request: openAlex({ "2026-11-26": 2_500, "2026-11-25": 2_000 }), keys: {}, pace },
      );
      expect(result.found).toHaveLength(2_500);
      expect(result.run).toMatchObject({
        status: "partial",
        read: [{ from: "2026-11-26", to: "2026-11-26" }],
      });
      expect(result.run.blocked).toBeUndefined();
    });

    it("keeps the days read before a service failed", async () => {
      const result = await searchWatchService(
        "openalex",
        "memory",
        {
          window: { from: "2026-11-26", to: "2026-11-26" },
          spans: [oneDay("2026-11-26"), oneDay("2026-11-10", "retry")],
          retryFirst: false,
        },
        { request: openAlex({ "2026-11-26": 3 }, "2026-11-10"), keys: {}, pace },
      );
      expect(result.found).toHaveLength(3);
      expect(result.run).toMatchObject({
        status: "failed",
        error: "HTTP 503",
        read: [{ from: "2026-11-26", to: "2026-11-26" }],
      });
    });

    it("fails OpenAlex when a record shows up on two pages", async () => {
      const request: MetadataRequest = async (url) => ({
        status: 200,
        body: JSON.stringify({
          meta: { count: 200 },
          results: Array.from({ length: 100 }, (_, index) => ({
            id: `https://openalex.org/W${index === 0 ? 1 : Number(url.searchParams.get("page")) * 1_000 + index}`,
            title: `Paper ${index} about memory`,
          })),
        }),
        url,
      });
      const result = await searchWatchService("openalex", "memory", week, {
        request,
        keys: {},
        pace,
      });
      expect(result.run).toMatchObject({ status: "failed" });
    });

    it("keeps days pending after a changing count or an untitled record", async () => {
      for (const changingCount of [true, false]) {
        const request: MetadataRequest = async (url) => {
          const page = Number(url.searchParams.get("page"));
          const count = changingCount && page === 1 ? 101 : 1;
          const results = changingCount
            ? Array.from({ length: page === 1 ? 100 : 0 }, (_, index) => ({
                id: `https://openalex.org/W${index}`,
                title: `Paper ${index}`,
              }))
            : [{ id: "https://openalex.org/W1", title: null }];
          return { status: 200, body: JSON.stringify({ meta: { count }, results }), url };
        };
        const result = await searchWatchService("openalex", "memory", week, {
          request,
          keys: {},
          pace,
        });
        expect(result.run).toMatchObject({ status: "failed", read: [] });
      }
    });

    it("reads other owed dates after isolating a malformed day", async () => {
      const result = await searchWatchService(
        "openalex",
        "memory",
        {
          window: days,
          spans: [{ from: "2026-11-19", to: "2026-11-21", lane: "retry" }],
          retryFirst: true,
        },
        {
          request: async (url) => {
            const filter = url.searchParams.get("filter")!;
            const from = /from_publication_date:([\d-]+)/u.exec(filter)![1]!;
            const to = /to_publication_date:([\d-]+)/u.exec(filter)![1]!;
            const bad = from <= "2026-11-19" && to >= "2026-11-19";
            return {
              status: 200,
              body: JSON.stringify({
                meta: { count: 1 },
                results: [
                  {
                    id: "https://openalex.org/W1",
                    title: `Memory study ${from}`,
                    ...(bad ? { abstract_inverted_index: { memory: null } } : {}),
                  },
                ],
              }),
              url,
            };
          },
          keys: {},
          pace,
        },
      );
      expect(result.run).toMatchObject({
        status: "failed",
        read: [{ from: "2026-11-20", to: "2026-11-21" }],
      });
      expect(result.found).toHaveLength(2);
    });

    it("reports previously blocked dates even when there is nothing else to search", async () => {
      const request = vi.fn<MetadataRequest>();
      const result = await searchWatchService(
        "openalex",
        "memory",
        {
          window: days,
          spans: [],
          blocked: [days],
          retryFirst: false,
        },
        { request, keys: {}, pace },
      );
      expect(request).not.toHaveBeenCalled();
      expect(result.run).toMatchObject({ status: "partial", read: [], blocked: [days] });
      expect(result.run.total).toBeUndefined();
    });

    it("passes the remaining clock budget to each page and shrinks a timed-out range", async () => {
      let elapsed = 0;
      const deadlines: Array<number | undefined> = [];
      const request: MetadataRequest = async (url, _headers, limits) => {
        deadlines.push(limits?.deadlineMs);
        elapsed += 80_000;
        return openAlex({ "2026-11-19": 401 })(url, {});
      };
      const result = await searchWatchService("openalex", "memory", week, {
        request,
        keys: {},
        clock: () => elapsed,
        pace,
      });
      expect(deadlines).toEqual([90_000, 90_000, 20_000]);
      expect(result.run).toMatchObject({ status: "partial", read: [], retrySpanDays: 4 });
      const retryWindows: Array<string | null> = [];
      const retry = await searchWatchService(
        "openalex",
        "memory",
        {
          ...week,
          spans: [{ ...days, lane: "retry" }],
          retryFirst: true,
          retrySpanDays: result.run.retrySpanDays!,
        },
        {
          request: async (url) => {
            retryWindows.push(url.searchParams.get("filter"));
            return openAlex({})(url, {});
          },
          keys: {},
          pace,
        },
      );
      expect(retryWindows).toEqual([
        expect.stringContaining("from_publication_date:2026-11-19,to_publication_date:2026-11-22"),
        expect.stringContaining("from_publication_date:2026-11-23,to_publication_date:2026-11-26"),
      ]);
      expect(retry.run).toMatchObject({ status: "complete", read: [days] });
    });

    it("stops a queued request at the service deadline and never sends it later", async () => {
      vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
      try {
        const queued = Promise.withResolvers<void>();
        const released = Promise.withResolvers<void>();
        const finished = Promise.withResolvers<void>();
        const request = vi.fn<MetadataRequest>();
        const result = searchWatchService("openalex", "memory", week, {
          request,
          keys: {},
          pace: async (run) => {
            queued.resolve();
            await released.promise;
            try {
              return await run();
            } finally {
              finished.resolve();
            }
          },
        });
        await queued.promise;
        await vi.advanceTimersByTimeAsync(180_000);
        const yielded = vi.fn();
        void result.then(yielded);
        await Promise.resolve();
        expect(yielded).toHaveBeenCalledWith(
          expect.objectContaining({
            run: expect.objectContaining({ status: "partial", read: [] }),
          }),
        );
        released.resolve();
        await finished.promise;
        expect(request).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("fails PubMed when EFetch answers with other PMIDs than it was asked for", async () => {
      const result = await searchWatchService("pubmed", "replay[tiab]", week, {
        request: serve({
          "esearch.fcgi": JSON.stringify({ esearchresult: { count: "1", idlist: ["1"] } }),
          "efetch.fcgi":
            "<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>2</PMID><Article><ArticleTitle>Replay in rats</ArticleTitle></Article></MedlineCitation></PubmedArticle></PubmedArticleSet>",
        }).request,
        keys: {},
        pace,
      });
      expect(result.run).toMatchObject({ status: "failed", error: "PubMed sent 0 of 1 records." });
    });

    it("keeps arXiv papers in the last minute and counts midnight only on its own day", async () => {
      const { request, urls } = serve({
        "/api/query": `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/">
          <opensearch:totalResults>2</opensearch:totalResults>
          <entry><id>https://arxiv.org/abs/2611.00001</id><title>Last minute</title><published>2026-11-26T23:59:52Z</published></entry>
          <entry><id>https://arxiv.org/abs/2611.00002</id><title>Midnight</title><published>2026-11-27T00:00:00Z</published></entry>
        </feed>`,
      });
      const result = await searchWatchService("arxiv", "abs:replay", week, {
        request,
        keys: {},
        pace,
      });
      expect(urls[0]!.searchParams.get("search_query")).toContain(
        "submittedDate:[202611190000 TO 202611270000]",
      );
      expect(result.run).toMatchObject({ status: "complete", total: 1 });
      expect(result.found.map((entry) => entry.title)).toEqual(["Last minute"]);
    });
  });
});
