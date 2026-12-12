// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- Temporary filesystem store tests.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";

import { scientLibraryLocation } from "./libraryRoot.ts";
import {
  formatLiteratureWatchBriefingMarkdown,
  literatureWatchCandidates,
  literatureWatchPlan,
  literatureWatchUnreadCount,
  parseSummaryCitationGroups,
  publishLiteratureWatchRun,
  triageLiteratureWatchBriefingItem,
  updateLiteratureWatchDefinition,
  type LiteratureWatchFound,
  type LiteratureWatchHeader,
  type LiteratureWatchRun,
} from "./literatureWatch.ts";
import {
  changeLiteratureWatchBriefing,
  changeLiteratureWatchHeader,
  changeLiteratureWatchRun,
  claimLiteratureWatchRun,
  createLiteratureWatch,
  deleteLiteratureWatch,
  finishLiteratureWatchRun,
  listLiteratureWatches,
  readLiteratureWatchBriefing,
  readLiteratureWatchHeader,
  readLiteratureWatchSeen,
  resumableLiteratureWatchRun,
} from "./literatureWatchStore.ts";

const makeFound = (overrides: Partial<LiteratureWatchFound> = {}): LiteratureWatchFound => ({
  title: "Hippocampal sharp-wave ripples drive striatal dopamine release in mice",
  abstract: "We recorded CA1 ripples and GRAB-DA2m photometry in freely moving mice (n=14).",
  authors: ["Janssen MA", "Smith B"],
  authorCount: 2,
  venue: "Current Biology",
  published: "2026-11-24",
  ids: { doi: "10.1016/j.cub.2026.01.001", pmid: "40000001" },
  services: ["pubmed"],
  ...overrides,
});

async function withTempLibrary(
  run: (library: ReturnType<typeof scientLibraryLocation>) => Promise<void>,
) {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-litwatch-v2-"));
  try {
    await run(scientLibraryLocation(dir));
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
}

describe("literatureWatch v2 domain & split store", () => {
  it("deduplicates across services, guards conflicting titles, and tags existing Library sources", () => {
    const pubmed = makeFound();
    const openalex = makeFound({
      abstract:
        "Longer abstract text that wins during merge because it has significantly more methodological and quantitative detail than the shorter version.",
      ids: { doi: "10.1016/j.cub.2026.01.001", openalex: "W123456" },
      services: ["openalex"],
    });
    const otherSameTitle = makeFound({
      title: pubmed.title,
      ids: { doi: "10.1016/j.cub.2026.01.999" },
      services: ["openalex"],
    });
    const existing = new Map([["doi:10.1016/j.cub.2026.01.001", "source-existing-1"]]);

    const { candidates, alreadySeen } = literatureWatchCandidates(
      [pubmed, openalex, otherSameTitle],
      [],
      existing,
    );
    expect(alreadySeen).toBe(0);
    expect(candidates).toHaveLength(2);
    expect(candidates[0]!.services).toEqual(["pubmed", "openalex"]);
    expect(candidates[0]!.existingSourceId).toBe("source-existing-1");
    expect(candidates[0]!.abstract).toContain("Longer abstract");
    expect(candidates[1]!.ids.doi).toBe("10.1016/j.cub.2026.01.999");
    expect(candidates[1]!.existingSourceId).toBeUndefined();
  });

  it("parses both single and grouped citations in summaries", () => {
    const parts = parseSummaryCitationGroups(
      "Ripple coupling supports memory [c1] and latent models help [c2, c3; c4].",
    );
    expect(parts.filter((p) => p.ids).map((p) => p.ids)).toEqual([["c1"], ["c2", "c3", "c4"]]);
  });

  const now = new Date("2026-12-02T12:00:00Z");
  const header: LiteratureWatchHeader = {
    formatVersion: 2,
    watchId: "watch-test",
    title: "Hippocampal replay",
    request: "Hippocampal replay studies",
    queries: { pubmed: "hippocampal replay[tiab]" },
    everyDays: 7,
    covered: {},
    briefingIndex: [],
    createdAt: "2026-12-01T00:00:00Z",
    createdBy: "user",
    updatedAt: "2026-12-01T00:00:00Z",
  };
  const baseRun: LiteratureWatchRun = {
    formatVersion: 1,
    watchId: "watch-test",
    runId: "run-2026-12-02-abc12345",
    startedAt: "2026-12-02T11:55:00Z",
    instructions: { request: header.request },
    queries: header.queries,
    services: [
      {
        service: "pubmed",
        from: "2026-11-01",
        to: "2026-12-02",
        status: "complete",
        found: 1,
        total: 1,
        planned: [{ from: "2026-11-01", to: "2026-12-02" }],
        read: [{ from: "2026-11-01", to: "2026-12-02" }],
      },
    ],
    alreadySeen: 0,
    candidates: [{ ...makeFound(), candidateId: "c1" }],
    delivered: 1,
    abstractReadIds: [],
    revision: 0,
  };

  it("enforces server-verified evidence and summary citation validity on publish", () => {
    // Rejects claiming abstract evidence when abstract was never delivered
    expect(() =>
      publishLiteratureWatchRun(
        header,
        [],
        baseRun,
        {
          picks: [{ candidateId: "c1", why: "Relevant", details: [], evidence: "abstract" }],
        },
        now,
      ),
    ).toThrow(/before reading its abstract/);

    // Rejects claiming full-text evidence when full text was never delivered
    expect(() =>
      publishLiteratureWatchRun(
        header,
        [],
        { ...baseRun, abstractReadIds: ["c1"] },
        {
          picks: [{ candidateId: "c1", why: "Relevant", details: [], evidence: "full-text" }],
        },
        now,
      ),
    ).toThrow(/full-text evidence/);

    // Rejects citing a candidate ID that was not picked
    expect(() =>
      publishLiteratureWatchRun(
        header,
        [],
        { ...baseRun, abstractReadIds: ["c1"] },
        {
          picks: [{ candidateId: "c1", why: "Relevant", details: [], evidence: "abstract" }],
          summary: "Findings [c1, c99] show dopamine rises.",
        },
        now,
      ),
    ).toThrow(/\[c99\]/);

    // Succeeds when abstract was read and citations match picks
    const published = publishLiteratureWatchRun(
      header,
      [],
      { ...baseRun, abstractReadIds: ["c1"] },
      {
        picks: [
          {
            candidateId: "c1",
            why: "Shows ripple-dopamine link.",
            details: ["n=14 mice"],
            evidence: "abstract",
          },
        ],
        summary: "Offline ripples trigger striatal dopamine [c1].",
      },
      now,
    );
    expect(published.header.briefingIndex).toHaveLength(1);
    expect(published.header.lastRun?.status).toBe("published");
    expect(literatureWatchUnreadCount(published.header.briefingIndex)).toBe(1);

    const md = formatLiteratureWatchBriefingMarkdown(published.header, published.briefing);
    expect(md).toContain("# Hippocampal replay");
    expect(md).toContain("Offline ripples trigger striatal dopamine [1].");
    expect(md).toContain("### 1. [Hippocampal sharp-wave ripples");
  });

  it("keeps a run's days owed while titles are unscreened, so the next run plans them again", () => {
    const run: LiteratureWatchRun = {
      ...baseRun,
      candidates: [
        ...baseRun.candidates,
        {
          ...makeFound({
            title: "Second paper about sleep oscillations and memory",
            ids: { pmid: "40000002" },
          }),
          candidateId: "c2",
        },
      ],
    };
    const planned = { from: "2026-11-01", to: "2026-12-02" };

    const partly = publishLiteratureWatchRun(header, [], run, { picks: [] }, now);
    expect(partly.briefing).toMatchObject({ screened: 1, unscreened: 1 });
    expect(partly.seen).toHaveLength(1);
    expect(partly.header.unread?.pubmed?.pending).toEqual([planned]);
    expect(literatureWatchPlan(partly.header, "pubmed", now).spans).toEqual([
      { ...planned, lane: "retry" },
    ]);

    const screened = publishLiteratureWatchRun(
      header,
      [],
      { ...run, delivered: 2 },
      { picks: [] },
      now,
    );
    expect(screened.header.unread).toBeUndefined();
  });

  it("counts unopened briefings including empty or incomplete briefings", () => {
    const unread = literatureWatchUnreadCount([{}, { openedAt: "2026-12-02T12:00:00Z" }, {}]);
    expect(unread).toBe(2);
  });

  it("does not hide a pick if the briefing index cannot commit before the run expires", async () => {
    await withTempLibrary(async (library) => {
      const { watchId } = await createLiteratureWatch(library, {
        definition: {
          title: header.title,
          request: header.request,
          queries: header.queries,
          everyDays: 7,
        },
        actor: "user",
        now,
      });
      const run = { ...baseRun, watchId };
      await claimLiteratureWatchRun(library, run, now);
      const picks = [
        { candidateId: "c1", why: "Matches", details: [], evidence: "title" as const },
      ];
      await expect(
        finishLiteratureWatchRun(library, watchId, run.runId, (h, seen, r) => {
          const published = publishLiteratureWatchRun(h, seen, r, { picks }, now);
          // Header validation fails after the briefing and its ledger have been written.
          return { ...published, header: { ...published.header, title: "" } };
        }),
      ).rejects.toThrow();
      const later = new Date(now.getTime() + 25 * 3600_000);
      expect(await resumableLiteratureWatchRun(library, watchId, later)).toBeNull();
      expect((await readLiteratureWatchHeader(library, watchId)).briefingIndex).toHaveLength(0);
      const seen = await readLiteratureWatchSeen(library, watchId);
      expect(literatureWatchCandidates([makeFound()], seen).candidates).toHaveLength(1);
      const retry = { ...run, runId: "run-2026-12-03-abcdef12", startedAt: later.toISOString() };
      await claimLiteratureWatchRun(library, retry, later);
      await finishLiteratureWatchRun(library, watchId, retry.runId, (h, entries, r) =>
        publishLiteratureWatchRun(h, entries, r, { picks }, later),
      );
      expect((await readLiteratureWatchHeader(library, watchId)).briefingIndex).toHaveLength(1);
      expect(await readLiteratureWatchSeen(library, watchId)).toHaveLength(1);
    });
  });

  it("supports split-file persistence, O(1) triage updates, retune, and legacy v1 migration", async () => {
    await withTempLibrary(async (library) => {
      const now = new Date("2026-12-02T12:00:00Z");
      const created = await createLiteratureWatch(library, {
        definition: {
          title: "Replay watch",
          request: "Hippocampal replay",
          details: "Species and n",
          queries: { pubmed: "hippocampal replay[tiab]" },
          everyDays: 7,
        },
        actor: "user",
        now,
        runner: { projectId: "proj-1" },
      });

      const listed = await listLiteratureWatches(library);
      expect(listed.watches.map((w) => w.watchId)).toEqual([created.watchId]);

      const plan = literatureWatchPlan(created, "pubmed", now);
      expect(plan.window).toEqual({ from: "2026-11-03", to: "2026-12-02" });

      const run: LiteratureWatchRun = {
        formatVersion: 1,
        watchId: created.watchId,
        runId: "run-2026-12-02-11111111",
        startedAt: now.toISOString(),
        instructions: {
          request: created.request,
          ...(created.details ? { details: created.details } : {}),
        },
        queries: created.queries,
        services: [
          {
            service: "pubmed",
            from: plan.window.from,
            to: plan.window.to,
            status: "complete",
            found: 2,
            total: 2,
            planned: [plan.window],
            read: [plan.window],
          },
        ],
        alreadySeen: 0,
        candidates: [
          { ...makeFound({ published: "2026" }), candidateId: "c1" },
          {
            ...makeFound({
              title: "Second paper about sleep oscillations and memory",
              ids: { pmid: "40000002" },
              published: "2026-11",
            }),
            candidateId: "c2",
          },
        ],
        delivered: 2,
        abstractReadIds: ["c1"],
        revision: 0,
      };

      await claimLiteratureWatchRun(library, run, now);
      await changeLiteratureWatchRun(library, created.watchId, run.runId, (r) => ({
        ...r,
        abstractReadIds: ["c1"],
      }));

      const { header: afterPub, briefing } = await finishLiteratureWatchRun(
        library,
        created.watchId,
        run.runId,
        (h, seen, r) =>
          publishLiteratureWatchRun(
            h,
            seen,
            r,
            {
              picks: [
                {
                  candidateId: "c1",
                  why: "Directly relevant.",
                  details: ["Mice, n=14"],
                  evidence: "abstract",
                },
              ],
            },
            now,
          ),
      );
      expect(afterPub.briefingIndex).toHaveLength(1);
      expect(briefing.items[0]!.candidate.published).toBe("2026");

      // Seen ledger has both shown (c1) and passed (c2)
      expect(await readLiteratureWatchSeen(library, created.watchId)).toHaveLength(2);

      // Update triage & note on the single briefing file
      const triaged = await changeLiteratureWatchBriefing(
        library,
        created.watchId,
        briefing.briefingId,
        (b) =>
          triageLiteratureWatchBriefingItem(b, "c1", {
            triage: { action: "kept", at: now.toISOString(), by: "user", sourceId: "src-1" },
            note: "Great photometry control",
            noteBy: "user",
          }),
        now,
      );
      expect(triaged.header.briefingIndex[0]!.keptCount).toBe(1);
      expect(triaged.briefing.items[0]!.note).toBe("Great photometry control");

      // Retune keeps shown seen entries and clears passed entries
      await changeLiteratureWatchHeader(library, created.watchId, (h) => {
        const { header, retuned } = updateLiteratureWatchDefinition(
          h,
          {
            title: h.title,
            request: "Hippocampal replay and sleep spindles",
            ...(h.details ? { details: h.details } : {}),
            queries: { pubmed: "(hippocampal replay OR sleep spindles)[tiab]" },
            everyDays: 7,
          },
          now,
        );
        return { header, retuneSeen: retuned };
      });
      const seenAfterRetune = await readLiteratureWatchSeen(library, created.watchId);
      expect(seenAfterRetune).toHaveLength(1);
      expect(seenAfterRetune[0]!.fate).toBe("shown");

      // Verify legacy v1 single-file watch migrates transparently
      const legacyId = "watch-legacy-v1";
      await NodeFSP.writeFile(
        NodePath.join(library.root, "watches", `${legacyId}.json`),
        JSON.stringify({
          formatVersion: 1,
          watchId: legacyId,
          title: "Legacy watch",
          request: "Old topic",
          queries: { pubmed: "old[tiab]" },
          everyDays: 7,
          covered: { pubmed: "2026-11-20" },
          seen: [{ keys: ["pmid:1"], fate: "shown", runId: "run-1" }],
          briefings: [
            {
              briefingId: "run-1",
              publishedAt: "2026-11-20T10:00:00Z",
              services: [],
              screened: 1,
              items: [],
            },
          ],
          createdAt: "2026-11-01T00:00:00Z",
          createdBy: "agent",
          updatedAt: "2026-11-20T10:00:00Z",
        }),
      );
      const legacyHeader = await readLiteratureWatchHeader(library, legacyId);
      expect(legacyHeader.formatVersion).toBe(2);
      expect(legacyHeader.briefingIndex).toHaveLength(1);
      const legacyBriefing = await readLiteratureWatchBriefing(library, legacyId, "run-1");
      expect(legacyBriefing.briefingId).toBe("run-1");

      await deleteLiteratureWatch(library, created.watchId);
      await deleteLiteratureWatch(library, legacyId);
      expect((await listLiteratureWatches(library)).watches).toHaveLength(0);
    });
  });
});
