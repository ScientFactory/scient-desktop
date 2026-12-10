import type { ProfileReceived, ProfileSendLog } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { deliveredCopies, endedCopies, receivedStages } from "./accountCredentialAnalytics.ts";

const log = (fields: Partial<ProfileSendLog>) =>
  ({ head: 0, units: [], ...fields }) as unknown as ProfileSendLog;

describe("deliveredCopies", () => {
  const sent = log({
    jar: 2,
    units: [
      { kind: "copy", revision: 3, sites: ["a.example.org", "b.example.org"] },
      { kind: "copy", revision: 4, sites: ["b.example.org"] },
      { kind: "delete", revision: 5, sites: ["c.example.org"] },
      { kind: "copy", revision: 7, sites: ["d.example.org"] },
    ],
  } as Partial<ProfileSendLog>);

  it("counts the distinct sites of the copies newly confirmed", () => {
    expect(deliveredCopies(sent, 2, 5)).toEqual({ siteCount: 2 });
    expect(deliveredCopies(sent, 4, 7)).toEqual({ siteCount: 1 });
  });

  it("reports a whole jar with no copy, and nothing when nothing new was applied", () => {
    expect(deliveredCopies(sent, 1, 2)).toEqual({});
    expect(deliveredCopies(sent, 4, 6)).toBeUndefined();
    expect(deliveredCopies(sent, 7, 7)).toBeUndefined();
  });
});

describe("receivedStages", () => {
  it("groups a receive into one applied and one rejected stage per reason, by distinct sites", () => {
    expect(
      receivedStages([
        { sites: ["a.example.org", "b.example.org"], outcome: "copied" },
        { sites: ["a.example.org"], outcome: "copied" },
        { sites: ["c.example.org"], outcome: "blocked" },
        { sites: ["d.example.org"], outcome: "failed" },
        { sites: ["e.example.org"], outcome: "restore-failed" },
        { sites: ["f.example.org"], outcome: "stale" },
        { sites: ["g.example.org"], outcome: "busy" },
        { sites: ["h.example.org"], outcome: "same" },
      ]),
    ).toEqual([
      { stage: "applied", siteCount: 2 },
      { stage: "rejected", reason: "blocked", siteCount: 1 },
      { stage: "rejected", reason: "failed", siteCount: 2 },
    ]);
  });

  it("reports nothing for a receive with nothing written or refused", () => {
    expect(receivedStages([{ sites: ["a.example.org"], outcome: "kept" }])).toEqual([]);
  });
});

describe("endedCopies", () => {
  const sentAt = "2026-12-01T00:00:00.000Z";
  const received = (units: ReadonlyArray<unknown>, at = sentAt) =>
    ({ sentAt: at, units }) as unknown as Pick<ProfileReceived, "sentAt" | "units">;

  it("counts the distinct sites still held, aged from the last send", () => {
    expect(
      endedCopies(
        received([
          { sites: ["a.example.org"], outcome: "copied" },
          { sites: ["a.example.org", "b.example.org"], outcome: "same" },
          { sites: ["c.example.org"], outcome: "failed" },
        ]),
        Date.parse(sentAt) + 3_600_000,
      ),
    ).toEqual({ siteCount: 2, ageMs: 3_600_000 });
  });

  it("leaves the age out for an unreadable send time, and ends nothing never held", () => {
    expect(
      endedCopies(received([{ sites: ["a.example.org"], outcome: "copied" }], "later"), 0),
    ).toEqual({ siteCount: 1 });
    expect(endedCopies(received([{ sites: ["a.example.org"], outcome: "blocked" }]), 0)).toBe(
      undefined,
    );
  });
});
