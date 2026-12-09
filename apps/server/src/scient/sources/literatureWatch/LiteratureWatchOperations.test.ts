// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- Temporary Library fixtures for watch operations tests.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import { updateLiteratureWatchDefinition } from "@scientfactory/scient-sources";
import { scientLibraryLocation } from "@scientfactory/scient-sources/library-root";
import {
  changeLiteratureWatchHeader,
  createLiteratureWatch,
} from "@scientfactory/scient-sources/literature-watch-store";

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

      const resumed = await startLiteratureWatchRun(library, watch.watchId, {
        request,
        keys: {},
        pace: noPace,
        now,
      });

      const excerpted = await literatureWatchAbstracts(library, resumed, ["c1"], false);
      expect(excerpted[0]!.abstractCut).toBe(true);
      expect(excerpted[0]!.abstract).not.toContain("n=482");

      const full = await literatureWatchAbstracts(library, resumed, ["c1"], true);
      expect(full[0]!.abstractCut).toBeUndefined();
      expect(full[0]!.abstract).toContain(longTail);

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

  it("keeps a briefing's instructions after a reporting edit and gives the next run the new ones", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-watch-ops-"));
    try {
      const library = scientLibraryLocation(dir);
      const now = new Date("2026-12-02T12:00:00Z");
      const watch = await createLiteratureWatch(library, {
        definition: {
          title: "Replay",
          request: "Hippocampal replay",
          details: "Report species.",
          queries: { pubmed: "replay[tiab]" },
          everyDays: 7,
        },
        actor: "user",
        now,
      });
      const options = {
        request: async (url: URL) => ({
          url,
          status: 200,
          body: JSON.stringify({ esearchresult: { count: "0", idlist: [] } }),
        }),
        keys: {},
        pace: noPace,
        now,
      };

      const run = await startLiteratureWatchRun(library, watch.watchId, options);
      await changeLiteratureWatchHeader(library, watch.watchId, (header) => {
        const { title, request, queries, everyDays } = header;
        const definition = { title, request, details: "Report sample size.", queries, everyDays };
        return updateLiteratureWatchDefinition(header, definition, now).header;
      });
      await literatureWatchTitles(library, run, 0);
      const { briefing } = await publishLiteratureWatch(library, {
        watchId: watch.watchId,
        runId: run.runId,
        picks: [],
        now,
      });
      expect(briefing.instructions).toEqual({
        request: "Hippocampal replay",
        details: "Report species.",
      });

      const next = await startLiteratureWatchRun(library, watch.watchId, options);
      expect(next.instructions).toEqual({
        request: "Hippocampal replay",
        details: "Report sample size.",
      });
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });
});
