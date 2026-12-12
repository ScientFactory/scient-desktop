// @effect-diagnostics globalDate:off -- Controlled fixture dates for search & probe tests.
import { describe, expect, it } from "@effect/vitest";
import * as Redacted from "effect/Redacted";

import { probeWatchQueries, searchWatchService } from "./watchSearch.ts";

const noPace = <T>(fn: () => Promise<T>) => fn();

describe("watchSearch & probeWatchQueries", () => {
  it("preserves PubMed partial date precision (year-only, year-month, full date) without faking Jan 1", async () => {
    const request = async (url: URL) => {
      if (url.pathname.includes("esearch")) {
        return {
          url,
          status: 200,
          body: JSON.stringify({ esearchresult: { count: "2", idlist: ["101", "102"] } }),
        };
      }
      return {
        url,
        status: 200,
        body: `<PubmedArticleSet>
          <PubmedArticle>
            <MedlineCitation>
              <PMID>101</PMID>
              <Article>
                <Journal><JournalIssue><PubDate><Year>2026</Year></PubDate></JournalIssue><Title>Nature</Title></Journal>
                <ArticleTitle>Year only paper about replay</ArticleTitle>
                <Abstract><AbstractText>Short abstract.</AbstractText></Abstract>
              </Article>
            </MedlineCitation>
            <PubmedData><ArticleIdList><ArticleId IdType="doi">10.1038/s41586-026-00001-x</ArticleId></ArticleIdList></PubmedData>
          </PubmedArticle>
          <PubmedArticle>
            <MedlineCitation>
              <PMID>102</PMID>
              <Article>
                <Journal><JournalIssue><PubDate><Year>2026</Year><Month>Nov</Month></PubDate></JournalIssue><Title>Neuron</Title></Journal>
                <ArticleTitle>Year and month paper about replay</ArticleTitle>
              </Article>
            </MedlineCitation>
            <PubmedData><ArticleIdList></ArticleIdList></PubmedData>
          </PubmedArticle>
        </PubmedArticleSet>`,
      };
    };

    const result = await searchWatchService(
      "pubmed",
      "replay[tiab]",
      {
        window: { from: "2026-11-01", to: "2026-12-01" },
        spans: [{ from: "2026-11-01", to: "2026-12-01", lane: "regular" }],
        retryFirst: false,
      },
      { request, keys: {}, pace: noPace },
    );

    expect(result.run.status).toBe("complete");
    expect(result.found.map((f) => f.published)).toEqual(["2026", "2026-11"]);
  });

  it.each([false, true])(
    "screens book chapters even in mixed PubMed results (mixed=%s)",
    async (mixed) => {
      const ids = mixed ? ["101", "102"] : ["102"];
      const window = { from: "2026-12-01", to: "2026-12-01" };
      const result = await searchWatchService(
        "pubmed",
        "replay",
        {
          window,
          spans: [{ ...window, lane: "regular" }],
          retryFirst: false,
        },
        {
          keys: {},
          pace: noPace,
          request: async (url) => ({
            url,
            status: 200,
            body: url.pathname.includes("esearch")
              ? JSON.stringify({ esearchresult: { count: String(ids.length), idlist: ids } })
              : `<PubmedArticleSet>
              ${mixed ? "<PubmedArticle><MedlineCitation><PMID>101</PMID><Article><ArticleTitle>Replay study</ArticleTitle></Article></MedlineCitation></PubmedArticle>" : ""}
              <PubmedBookArticle><BookDocument><PMID>102</PMID>
                <Book><BookTitle>Memory</BookTitle><PubDate><Year>2026</Year></PubDate></Book>
                <ArticleTitle>Replay chapter</ArticleTitle>
                <Abstract><AbstractText>Chapter abstract.</AbstractText></Abstract>
              </BookDocument></PubmedBookArticle>
            </PubmedArticleSet>`,
          }),
        },
      );
      expect(result.run.status).toBe("complete");
      expect(result.found.map((row) => row.ids.pmid)).toEqual(ids);
      expect(result.found.at(-1)).toMatchObject({
        title: "Replay chapter",
        venue: "Memory",
        published: "2026",
        abstract: "Chapter abstract.",
      });
    },
  );

  it("uses cursor paging when an OpenAlex API key is present", async () => {
    const seenUrls: string[] = [];
    const request = async (url: URL) => {
      seenUrls.push(url.toString());
      const cursor = url.searchParams.get("cursor");
      if (cursor === "*") {
        return {
          url,
          status: 200,
          body: JSON.stringify({
            meta: { count: 2, next_cursor: "next-tok" },
            results: [
              {
                id: "https://openalex.org/W1",
                title: "First OpenAlex work on hippocampal replay",
                publication_date: "2026-11-28",
              },
            ],
          }),
        };
      }
      return {
        url,
        status: 200,
        body: JSON.stringify({
          meta: { count: 2, next_cursor: null },
          results: [
            {
              id: "https://openalex.org/W2",
              title: "Second OpenAlex work on hippocampal replay",
              publication_date: "2026-11-27",
            },
          ],
        }),
      };
    };

    const result = await searchWatchService(
      "openalex",
      "hippocampal replay",
      {
        window: { from: "2026-11-01", to: "2026-12-01" },
        spans: [{ from: "2026-11-01", to: "2026-12-01", lane: "regular" }],
        retryFirst: false,
      },
      { request, keys: { openAlex: Redacted.make("test-oa-key") }, pace: noPace },
    );

    expect(result.run.status).toBe("complete");
    expect(result.found).toHaveLength(2);
    expect(seenUrls[0]).toContain("cursor=*");
    expect(seenUrls[1]).toContain("cursor=next-tok");
  });

  it("keeps an OpenAlex day owed when it sends fewer records than it counted", async () => {
    const request = async (url: URL) => ({
      url,
      status: 200,
      body: JSON.stringify({
        meta: { count: 2 },
        results: [
          {
            id: "https://openalex.org/W1",
            title: "Only OpenAlex work on hippocampal replay",
            publication_date: "2026-11-28",
          },
        ],
      }),
    });

    const result = await searchWatchService(
      "openalex",
      "hippocampal replay",
      {
        window: { from: "2026-11-28", to: "2026-11-28" },
        spans: [{ from: "2026-11-28", to: "2026-11-28", lane: "regular" }],
        retryFirst: false,
      },
      { request, keys: {}, pace: noPace },
    );

    expect(result.run.status).toBe("failed");
    expect(result.run.error).toBe("OpenAlex sent 1 of 2 records.");
    expect(result.run.read).toEqual([]);
  });

  it("probes PubMed, OpenAlex, and arXiv in parallel and returns counts + sample titles", async () => {
    const request = async (url: URL) => {
      if (url.hostname.includes("ncbi.nlm.nih.gov") && url.pathname.includes("esearch")) {
        return {
          url,
          status: 200,
          body: JSON.stringify({ esearchresult: { count: "42", idlist: ["9001"] } }),
        };
      }
      if (url.hostname.includes("ncbi.nlm.nih.gov") && url.pathname.includes("esummary")) {
        return {
          url,
          status: 200,
          body: JSON.stringify({
            result: { "9001": { title: "PubMed sample paper on replay." } },
          }),
        };
      }
      if (url.hostname.includes("openalex.org")) {
        return {
          url,
          status: 200,
          body: JSON.stringify({
            meta: { count: 87 },
            results: [{ id: "https://openalex.org/W77", title: "OpenAlex sample paper." }],
          }),
        };
      }
      return {
        url,
        status: 200,
        body: `<?xml version="1.0" encoding="UTF-8"?>
        <feed xmlns="http://www.w3.org/2005/Atom" xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/" xmlns:arxiv="http://arxiv.org/schemas/atom">
          <opensearch:totalResults>11</opensearch:totalResults>
          <entry>
            <id>http://arxiv.org/abs/2611.12345v1</id>
            <title>arXiv sample preprint</title>
            <summary>Summary</summary>
            <published>2026-11-25T10:00:00Z</published>
          </entry>
        </feed>`,
      };
    };

    const probes = await probeWatchQueries(
      {
        pubmed: "replay[tiab]",
        openalex: "hippocampal replay",
        arxiv: 'abs:"hippocampal replay"',
      },
      { request, keys: {}, pace: noPace, now: new Date("2026-12-02T12:00:00Z"), days: 30 },
    );

    expect(probes).toEqual([
      {
        service: "pubmed",
        status: "ok",
        from: "2026-11-03",
        to: "2026-12-02",
        count: 42,
        sampleTitles: ["PubMed sample paper on replay."],
      },
      {
        service: "openalex",
        status: "ok",
        from: "2026-11-03",
        to: "2026-12-02",
        count: 87,
        sampleTitles: ["OpenAlex sample paper."],
      },
      {
        service: "arxiv",
        status: "ok",
        from: "2026-11-03",
        to: "2026-12-02",
        count: 11,
        sampleTitles: ["arXiv sample preprint"],
      },
    ]);
  });
});
