// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- Temporary Library fixtures for watch operations tests.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import { scientLibraryLocation } from "@scientfactory/scient-sources/library-root";
import { createLiteratureWatch } from "@scientfactory/scient-sources/literature-watch-store";

import {
  literatureWatchAbstracts,
  literatureWatchTitles,
  publishLiteratureWatch,
  startLiteratureWatchRun,
} from "./LiteratureWatchOperations.ts";

const noPace = <T>(fn: () => Promise<T>) => fn();

describe("LiteratureWatchOperations", () => {
  it("tracks abstractReadIds, trims bulk screening excerpts, and serves fullAbstract for finalists", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-watch-ops-"));
    try {
      const library = scientLibraryLocation(dir);
      const now = new Date("2026-12-02T12:00:00Z");
      const longTail = "Sample size was n=482 participants across 4 sites.";
      const longAbstract = `${"A".repeat(3_500)} ${longTail}`;

      const watch = await createLiteratureWatch(library, {
        definition: {
          title: "Long abstract test",
          request: "Studies reporting sample size",
          details: "Sample size",
          queries: { pubmed: "sample[tiab]" },
          everyDays: 7,
        },
        actor: "user",
        now,
      });

      const request = async (url: URL) => {
        if (url.pathname.includes("esearch")) {
          return {
            url,
            status: 200,
            body: JSON.stringify({ esearchresult: { count: "1", idlist: ["777"] } }),
          };
        }
        return {
          url,
          status: 200,
          body: `<PubmedArticleSet><PubmedArticle>
            <MedlineCitation>
              <PMID>777</PMID>
              <Article>
                <Journal><JournalIssue><PubDate><Year>2026</Year><Month>11</Month><Day>20</Day></PubDate></JournalIssue><Title>Science</Title></Journal>
                <ArticleTitle>Long abstract study on hippocampal replay</ArticleTitle>
                <Abstract><AbstractText>${longAbstract}</AbstractText></Abstract>
              </Article>
            </MedlineCitation>
            <PubmedData><ArticleIdList><ArticleId IdType="doi">10.1126/science.2026.777</ArticleId></ArticleIdList></PubmedData>
          </PubmedArticle></PubmedArticleSet>`,
        };
      };

      const run = await startLiteratureWatchRun(library, watch.watchId, {
        request,
        keys: {},
        pace: noPace,
        now,
      });

      const titles = await literatureWatchTitles(library, run, 0);
      expect(titles.allTitlesRead).toBe(true);
      expect(titles.titles).toHaveLength(1);

      // Cannot publish abstract evidence before reading the abstract
      await expect(
        publishLiteratureWatch(library, {
          watchId: watch.watchId,
          runId: run.runId,
          picks: [{ candidateId: "c1", why: "Fits", details: ["n=482"], evidence: "abstract" }],
          now,
        }),
      ).rejects.toThrow(/before reading its abstract/);

      // Re-read updated run (with delivered = 1)
      const resumed = await startLiteratureWatchRun(library, watch.watchId, {
        request,
        keys: {},
        pace: noPace,
        now,
      });

      // Bulk abstract read trims to 3,000 chars and sets abstractCut: true
      const excerpted = await literatureWatchAbstracts(library, resumed, ["c1"], false);
      expect(excerpted[0]!.abstractCut).toBe(true);
      expect(excerpted[0]!.abstract).not.toContain("n=482");

      // Finalist fullAbstract read returns the uncut abstract with the tail intact
      const full = await literatureWatchAbstracts(library, resumed, ["c1"], true);
      expect(full[0]!.abstractCut).toBeUndefined();
      expect(full[0]!.abstract).toContain(longTail);

      // Now publish succeeds with abstract evidence
      const { briefing } = await publishLiteratureWatch(library, {
        watchId: watch.watchId,
        runId: run.runId,
        picks: [
          { candidateId: "c1", why: "Fits", details: ["Sample size: n=482"], evidence: "abstract" },
        ],
        summary: "Study reports n=482 [c1].",
        now,
      });
      expect(briefing.items).toHaveLength(1);
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });
});
