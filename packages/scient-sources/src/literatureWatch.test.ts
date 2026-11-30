// @effect-diagnostics globalDate:off -- Watch fixtures use fixed ISO timestamps.
import { describe, expect, it } from "@effect/vitest";

import {
  type LiteratureWatch,
  type LiteratureWatchFound,
  type LiteratureWatchRun,
  type LiteratureWatchRunPlan,
  type LiteratureWatchServiceRun,
  literatureWatchCandidates,
  literatureWatchPlan,
  literatureWatchSpans,
  literatureWatchWindow,
  publishLiteratureWatchRun,
  retuneLiteratureWatch,
  triageLiteratureWatchItem,
} from "./literatureWatch.ts";

const now = new Date("2026-11-26T09:00:00Z");

function found(title: string, rest: Partial<LiteratureWatchFound> = {}): LiteratureWatchFound {
  return { title, authors: [], authorCount: 0, ids: {}, services: ["pubmed"], ...rest };
}

function watch(rest: Partial<LiteratureWatch> = {}): LiteratureWatch {
  return {
    formatVersion: 1,
    watchId: "watch-1",
    title: "Replay",
    request: "Hippocampal replay",
    queries: { pubmed: "replay[tiab]" },
    everyDays: 7,
    covered: {},
    seen: [],
    briefings: [],
    createdAt: now.toISOString(),
    createdBy: "agent",
    updatedAt: now.toISOString(),
    ...rest,
  };
}

function run(candidates: ReadonlyArray<LiteratureWatchFound>, delivered?: number) {
  const listed = literatureWatchCandidates(candidates, []).candidates;
  return {
    formatVersion: 1,
    watchId: "watch-1",
    runId: "run-1",
    startedAt: now.toISOString(),
    services: [
      {
        service: "pubmed",
        from: "2026-11-17",
        to: "2026-11-26",
        status: "complete",
        found: 2,
        planned: [{ from: "2026-11-17", to: "2026-11-26" }],
        read: [{ from: "2026-11-17", to: "2026-11-26" }],
      },
      {
        service: "arxiv",
        from: "2026-11-17",
        to: "2026-11-26",
        status: "failed",
        found: 0,
        planned: [{ from: "2026-11-17", to: "2026-11-26" }],
        read: [],
      },
    ],
    alreadySeen: 0,
    candidates: listed,
    delivered: delivered ?? listed.length,
  } satisfies LiteratureWatchRun;
}

describe("literatureWatchCandidates", () => {
  it("merges a work found by two services and drops works an earlier run judged", () => {
    const result = literatureWatchCandidates(
      [
        found("Replay during sleep predicts planning in rats", {
          ids: { pmid: "1", doi: "10.1/A" },
        }),
        found("Replay during sleep predicts planning in rats.", {
          ids: { doi: "10.1/a", openalex: "W9" },
          services: ["openalex"],
          abstract: "Longer abstract from OpenAlex.",
        }),
        found("Sharp-wave ripples in human hippocampus", { ids: { arxiv: "2611.00001v2" } }),
      ],
      [{ keys: ["arxiv:2611.00001"], fate: "passed", runId: "run-0" }],
    );
    expect(result.alreadySeen).toBe(1);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      candidateId: "c1",
      ids: { pmid: "1", doi: "10.1/A", openalex: "W9" },
      services: ["pubmed", "openalex"],
      abstract: "Longer abstract from OpenAlex.",
    });
  });
});

describe("literatureWatchCandidates title fallback", () => {
  it("keeps two papers that share a title but not a DOI", () => {
    const result = literatureWatchCandidates(
      [
        found("Hippocampal replay supports flexible planning in rats", { ids: { doi: "10.1/a" } }),
        found("Hippocampal replay supports flexible planning in rats", { ids: { doi: "10.1/b" } }),
      ],
      [],
    );
    expect(result.candidates).toHaveLength(2);
  });

  it("keeps preprints and PubMed records that share a title but not an identifier", () => {
    const title = "Hippocampal replay supports flexible planning in rats";
    const twoPreprints = literatureWatchCandidates(
      [
        found(title, { ids: { arxiv: "2611.00001" } }),
        found(title, { ids: { arxiv: "2611.00002" } }),
      ],
      [],
    );
    expect(twoPreprints.candidates).toHaveLength(2);
    const judgedOther = literatureWatchCandidates(
      [found(title, { ids: { pmid: "2" } })],
      [{ keys: ["pmid:1", `title:${title.toLowerCase()}`], fate: "passed", runId: "run-0" }],
    );
    expect(judgedOther.alreadySeen).toBe(0);
    const sameWork = literatureWatchCandidates(
      [found(title, { ids: { openalex: "W1" } })],
      [{ keys: ["pmid:1", `title:${title.toLowerCase()}`], fate: "passed", runId: "run-0" }],
    );
    expect(sameWork.alreadySeen).toBe(1);
    const twoOpenAlexWorks = literatureWatchCandidates(
      [found(title, { ids: { openalex: "W1" } }), found(title, { ids: { openalex: "W2" } })],
      [{ keys: ["openalex:W3", `title:${title.toLowerCase()}`], fate: "passed", runId: "run-0" }],
    );
    expect(twoOpenAlexWorks).toMatchObject({ alreadySeen: 0 });
    expect(twoOpenAlexWorks.candidates).toHaveLength(2);
    const sharedDoi = literatureWatchCandidates(
      [
        found(title, { ids: { openalex: "W1", doi: "10.1/a" } }),
        found(title, { ids: { openalex: "W2", doi: "10.1/a" } }),
      ],
      [],
    );
    expect(sharedDoi.candidates).toHaveLength(1);
  });
});

describe("watch file size", () => {
  it("drops the oldest briefings, not the new one, when the watch file would outgrow the store", () => {
    // Longer details than a pick takes, so 30 briefings in Chinese outgrow the store: about 90 MB.
    const detail = "海马重放".repeat(500);
    const old = Array.from({ length: 30 }, (_, index) => ({
      briefingId: `run-old-${index}`,
      publishedAt: now.toISOString(),
      services: [],
      screened: 40,
      items: Array.from({ length: 40 }, (_, item) => ({
        candidate: {
          ...found(`Paper ${index}-${item} about hippocampal replay`),
          candidateId: `c${item}`,
        },
        why: "On topic.",
        details: Array.from({ length: 12 }, () => detail),
        evidence: "abstract" as const,
      })),
    }));
    const next = publishLiteratureWatchRun(
      watch({ briefings: old }),
      {
        ...run([found("Replay during sleep predicts planning in rats", { ids: { pmid: "1" } })]),
        basedOn: "run-old-0",
      },
      { picks: [] },
      now,
    );
    expect(next.briefings[0]!.briefingId).toBe("run-1");
    expect(next.briefings.length).toBeLessThan(31);
    expect(new TextEncoder().encode(JSON.stringify(next, null, 2)).length).toBeLessThanOrEqual(
      56 * 1024 * 1024,
    );
  });
});

describe("literatureWatchWindow", () => {
  it("looks back a month first, then resumes from the covered day with overlap", () => {
    expect(literatureWatchWindow(watch(), "pubmed", now)).toEqual({
      from: "2026-10-27",
      to: "2026-11-26",
    });
    const covered = watch({ covered: { pubmed: "2026-11-19", openalex: "2026-11-19" } });
    expect(literatureWatchWindow(covered, "pubmed", now).from).toBe("2026-11-17");
    // OpenAlex rescans a month back from the last published run's day.
    expect(literatureWatchWindow(covered, "openalex", now).from).toBe("2026-10-20");
  });

  it("keeps reaching back to the watch's first month until a service answers once", () => {
    const failedFirst = watch({ createdAt: "2026-11-12T09:00:00.000Z", covered: {} });
    expect(literatureWatchWindow(failedFirst, "pubmed", now).from).toBe("2026-10-13");
  });

  it("reaches back past a long closure to a month before the last published run", () => {
    const stale = watch({ covered: { openalex: "2026-09-01" } });
    expect(literatureWatchWindow(stale, "openalex", now).from).toBe("2026-08-02");
  });
});

describe("publishLiteratureWatchRun", () => {
  const candidates = [
    found("Replay during sleep predicts planning in rats", { ids: { pmid: "1" } }),
    found("Unrelated cardiology trial in adults over sixty", { ids: { pmid: "2" } }),
  ];

  it("freezes the picks, records every screened candidate, and keeps a failed service's days owed", () => {
    const next = publishLiteratureWatchRun(
      watch({ covered: { arxiv: "2026-11-10" } }),
      run(candidates),
      { picks: [{ candidateId: "c1", why: "On topic.", details: [], evidence: "abstract" }] },
      now,
    );
    expect(next.covered).toEqual({ pubmed: "2026-11-26", arxiv: "2026-11-26" });
    expect(next.unread).toEqual({
      arxiv: { pending: [{ from: "2026-11-17", to: "2026-11-26" }], blocked: [], retryFirst: true },
    });
    expect(next.seen.map((entry) => entry.fate)).toEqual(["shown", "passed"]);
    expect(next.briefings[0]).toMatchObject({ briefingId: "run-1", screened: 2 });
    expect(next.briefings[0]!.services[1]!.waiting).toEqual([
      { from: "2026-11-17", to: "2026-11-26" },
    ]);
    expect(next.briefings[0]!.items.map((item) => item.candidate.candidateId)).toEqual(["c1"]);
  });

  it("keeps every planned day owed when the agent did not see all candidates", () => {
    const next = publishLiteratureWatchRun(watch(), run(candidates, 1), { picks: [] }, now);
    expect(next.unread?.pubmed?.pending).toEqual([{ from: "2026-11-17", to: "2026-11-26" }]);
    expect(next.seen).toHaveLength(1);
    expect(next.briefings[0]).toMatchObject({ screened: 1, unscreened: 1 });
  });

  it("refuses a pick the agent was not given", () => {
    expect(() =>
      publishLiteratureWatchRun(
        watch(),
        run(candidates, 1),
        { picks: [{ candidateId: "c2", why: "x", details: [], evidence: "title" }] },
        now,
      ),
    ).toThrow("not a candidate");
  });
});

describe("triageLiteratureWatchItem", () => {
  it("sets and clears what the person did without changing the briefing", () => {
    const published = publishLiteratureWatchRun(
      watch(),
      run([found("Replay during sleep predicts planning in rats", { ids: { pmid: "1" } })]),
      { picks: [{ candidateId: "c1", why: "On topic.", details: [], evidence: "abstract" }] },
      now,
    );
    const target = { briefingId: "run-1", candidateId: "c1" };
    const kept = triageLiteratureWatchItem(
      published,
      target,
      { triage: { action: "kept", at: now.toISOString(), by: "user", sourceId: "s1" } },
      now,
    );
    expect(kept.briefings[0]!.items[0]!.triage?.action).toBe("kept");
    const cleared = triageLiteratureWatchItem(kept, target, { triage: null }, now);
    expect(cleared.briefings[0]!.items[0]).not.toHaveProperty("triage");
    expect(cleared.briefings[0]!.items[0]!.why).toBe("On topic.");
  });
});

describe("retuneLiteratureWatch", () => {
  it("reads the last month again and rejudges passed papers, keeping shown ones", () => {
    const retuned = retuneLiteratureWatch(
      watch({
        covered: { pubmed: "2026-11-25", arxiv: "2026-10-01" },
        seen: [
          { keys: ["pmid:1"], fate: "shown", runId: "run-1" },
          { keys: ["pmid:2"], fate: "passed", runId: "run-1" },
        ],
      }),
      now,
    );
    expect(retuned.covered).toEqual({ pubmed: "2026-10-29" });
    expect(literatureWatchWindow(retuned, "pubmed", now).from).toBe("2026-10-27");
    expect(retuned.seen.map((entry) => entry.keys[0])).toEqual(["pmid:1"]);
  });
});

describe("review findings", () => {
  const candidates = [
    found("Replay during sleep predicts planning in rats", {
      ids: { pmid: "1" },
      abstract: "Long text.",
    }),
  ];

  it("keeps a paper judged under one DOI apart from a new one sharing its title", () => {
    const result = literatureWatchCandidates(
      [found("Hippocampal replay supports flexible planning in rats", { ids: { doi: "10.1/b" } })],
      [
        {
          keys: ["doi:10.1/a", "title:hippocampal replay supports flexible planning in rats"],
          fate: "passed",
          runId: "run-0",
        },
      ],
    );
    expect(result.candidates).toHaveLength(1);
  });

  it("refuses a run planned before another run published", () => {
    const published = publishLiteratureWatchRun(watch(), run(candidates), { picks: [] }, now);
    expect(() =>
      publishLiteratureWatchRun(
        published,
        { ...run(candidates), runId: "run-2" },
        { picks: [] },
        now,
      ),
    ).toThrow("Another run published");
  });

  it("refuses a run from before the watch was edited, and stores briefings without abstracts", () => {
    expect(() =>
      publishLiteratureWatchRun(watch({ revision: 1 }), run(candidates), { picks: [] }, now),
    ).toThrow("changed");
    const next = publishLiteratureWatchRun(
      watch(),
      run(candidates),
      { picks: [{ candidateId: "c1", why: "On topic.", details: [], evidence: "abstract" }] },
      now,
    );
    expect(next.briefings[0]!.items[0]!.candidate).not.toHaveProperty("abstract");
  });
});

describe("unread days", () => {
  const day = (from: string, to = from) => ({ from, to });
  const outcome = (
    service: "pubmed" | "openalex" | "arxiv",
    plan: LiteratureWatchRunPlan,
    read: ReadonlyArray<{ from: string; to: string }>,
    rest: Partial<LiteratureWatchServiceRun> = {},
  ): LiteratureWatchServiceRun => ({
    service,
    ...plan.window,
    status: "partial",
    found: 0,
    planned: literatureWatchSpans(plan.spans),
    read,
    ...(plan.retryFirst ? { retryFirst: true as const } : {}),
    ...rest,
  });
  const publish = (
    current: LiteratureWatch,
    services: ReadonlyArray<LiteratureWatchServiceRun>,
    at: Date,
  ) =>
    publishLiteratureWatchRun(
      current,
      {
        ...run([]),
        runId: `run-${at.toISOString()}`,
        startedAt: at.toISOString(),
        services,
        ...(current.briefings[0] ? { basedOn: current.briefings[0].briefingId } : {}),
      },
      { picks: [] },
      at,
    );

  it("reads the days a full PubMed run left before going on, and no day is lost", () => {
    const first = literatureWatchPlan(watch(), "pubmed", now);
    expect(first.spans).toEqual([{ ...day("2026-10-27", "2026-11-26"), lane: "regular" }]);
    const after = publish(
      watch(),
      [outcome("pubmed", first, [day("2026-10-27", "2026-11-05")])],
      now,
    );
    expect(after.unread?.pubmed?.pending).toEqual([day("2026-11-06", "2026-11-26")]);
    const week = new Date("2026-12-03T09:00:00Z");
    const second = literatureWatchPlan(after, "pubmed", week);
    // Days waited, so this run reads the oldest of them first, then its own window.
    expect(second.retryFirst).toBe(true);
    expect(second.spans).toEqual([
      { ...day("2026-11-06", "2026-11-26"), lane: "retry" },
      { ...day("2026-11-27", "2026-12-03"), lane: "regular" },
    ]);
    const caughtUp = publish(
      after,
      [outcome("pubmed", second, literatureWatchSpans(second.spans), { status: "complete" })],
      week,
    );
    expect(caughtUp.unread).toBeUndefined();
  });

  it("keeps the oldest days of a full OpenAlex month owed, even past a run that never published", () => {
    const october = new Date("2026-10-31T09:00:00Z");
    const start = watch({ covered: { openalex: "2026-10-24" } });
    const plan = literatureWatchPlan(start, "openalex", october);
    expect(plan.window).toEqual(day("2026-09-24", "2026-10-31"));
    const november = new Date("2026-11-07T09:00:00Z");
    // The October run never published: November still rescans from the last published day.
    expect(literatureWatchPlan(start, "openalex", november).window.from).toBe("2026-09-24");
    const after = publish(
      start,
      [outcome("openalex", plan, [day("2026-10-20", "2026-10-31")])],
      october,
    );
    const next = literatureWatchPlan(after, "openalex", november);
    expect(next.window.from).toBe("2026-10-01");
    expect(next.spans[0]).toEqual({ ...day("2026-09-24", "2026-10-19"), lane: "retry" });
  });

  it("gives owed days inside the window their own turn, so a full newest day cannot starve them", () => {
    const owed = watch({
      covered: { openalex: "2026-11-26" },
      unread: { openalex: { pending: [day("2026-11-25")], blocked: [], retryFirst: true } },
    });
    const plan = literatureWatchPlan(owed, "openalex", now);
    expect(plan.spans[0]).toEqual({ ...day("2026-11-25"), lane: "retry" });
    expect(plan.spans.slice(1)).toEqual([
      { ...day("2026-11-26"), lane: "regular" },
      { ...day("2026-10-27", "2026-11-24"), lane: "regular" },
    ]);
  });

  it("leaves days owed after today alone when the clock is set back", () => {
    const ahead = watch({
      covered: { pubmed: "2026-12-03" },
      unread: { pubmed: { pending: [day("2026-11-27")], blocked: [] } },
    });
    const plan = literatureWatchPlan(ahead, "pubmed", now);
    expect(plan.spans.every((span) => span.to <= "2026-11-26")).toBe(true);
    const after = publish(
      ahead,
      [outcome("pubmed", plan, literatureWatchSpans(plan.spans), { status: "complete" })],
      now,
    );
    expect(after.unread?.pubmed?.pending).toEqual([day("2026-11-27")]);
    expect(after.covered.pubmed).toBe("2026-11-26");
    expect(literatureWatchPlan(after, "pubmed", new Date("2026-12-03")).window).toEqual(
      day("2026-11-24", "2026-12-03"),
    );
  });

  it("keeps a newly too-full day owed, not blocked, when not every title was handed out", () => {
    const plan = literatureWatchPlan(watch(), "pubmed", now);
    const after = publishLiteratureWatchRun(
      watch(),
      {
        ...run([found("Replay during sleep predicts planning in rats", { ids: { pmid: "1" } })], 0),
        services: [
          outcome("pubmed", plan, [day("2026-10-27", "2026-11-24")], {
            blocked: [day("2026-11-25")],
          }),
        ],
      },
      { picks: [] },
      now,
    );
    expect(after.unread?.pubmed).toMatchObject({
      pending: [day("2026-10-27", "2026-11-26")],
      blocked: [],
    });
  });

  it("never blocks an owed day by keeping the blocked list short", () => {
    const blocked = Array.from({ length: 130 }, (_, index) =>
      day(new Date(Date.UTC(2026, 0, 1 + index * 2)).toISOString().slice(0, 10)),
    );
    const plan = literatureWatchPlan(watch(), "pubmed", now);
    const after = publish(
      watch({ unread: { pubmed: { pending: [day("2026-01-02")], blocked } } }),
      [outcome("pubmed", plan, literatureWatchSpans(plan.spans), { status: "complete" })],
      now,
    );
    expect(after.unread?.pubmed?.blocked).toHaveLength(130);
    expect(after.unread?.pubmed?.pending).toEqual([day("2026-01-02")]);
  });

  it("refuses to publish a run planned by a build that did not keep owed days", () => {
    const legacy = run([]);
    expect(() =>
      publishLiteratureWatchRun(
        watch(),
        { ...legacy, services: legacy.services.map(({ planned: _p, read: _r, ...rest }) => rest) },
        { picks: [] },
        now,
      ),
    ).toThrow("out of date");
  });

  it("takes turns between new days and owed ones while days keep waiting", () => {
    let current = watch();
    const order: boolean[] = [];
    for (const at of ["2026-11-26", "2026-12-03", "2026-12-10"]) {
      const time = new Date(`${at}T09:00:00Z`);
      const plan = literatureWatchPlan(current, "pubmed", time);
      order.push(plan.retryFirst);
      current = publish(current, [outcome("pubmed", plan, [day(plan.window.to)])], time);
    }
    expect(order).toEqual([false, true, false]);
  });

  it("leaves a day too full to read out of every run until the query changes", () => {
    const plan = literatureWatchPlan(watch(), "pubmed", now);
    const after = publish(
      watch(),
      [
        outcome(
          "pubmed",
          plan,
          [day("2026-10-27", "2026-11-01"), day("2026-11-03", "2026-11-26")],
          {
            blocked: [day("2026-11-02")],
          },
        ),
      ],
      now,
    );
    expect(after.unread).toEqual({ pubmed: { pending: [], blocked: [day("2026-11-02")] } });
    expect(after.briefings[0]!.services[0]!.blocked).toEqual([day("2026-11-02")]);
    const retuned = retuneLiteratureWatch(after, now);
    expect(retuned.unread).toEqual({ pubmed: { pending: [day("2026-11-02")], blocked: [] } });
  });

  it("keeps at most 128 spans by joining the nearest, never dropping an owed day", () => {
    const owed = Array.from({ length: 200 }, (_, index) =>
      day(new Date(Date.UTC(2026, 0, 1 + index * 2)).toISOString().slice(0, 10)),
    );
    const plan = literatureWatchPlan(watch(), "pubmed", now);
    const after = publish(
      watch({ unread: { pubmed: { pending: owed, blocked: [] } } }),
      [outcome("pubmed", plan, literatureWatchSpans(plan.spans), { status: "complete" })],
      now,
    );
    const pending = after.unread!.pubmed!.pending;
    expect(pending.length).toBeLessThanOrEqual(128);
    const outside = owed.filter(
      (one) =>
        one.from < "2026-10-27" &&
        !pending.some((span) => span.from <= one.from && one.to <= span.to),
    );
    expect(outside).toEqual([]);
  });
});

describe("title keys", () => {
  it("never end in a space where a long title is cut, which the stored ledger would refuse", () => {
    const title = `${"a".repeat(159)} ${"b".repeat(40)}`;
    const next = publishLiteratureWatchRun(watch(), run([found(title)]), { picks: [] }, now);
    expect(next.seen[0]!.keys).toEqual([`title:${"a".repeat(159)}`]);
  });
});
