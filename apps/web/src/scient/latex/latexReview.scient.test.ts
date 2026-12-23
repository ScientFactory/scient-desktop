import { describe, expect, it } from "vitest";
import {
  type ReviewItem,
  locate,
  openReview,
  plainReviewText,
  reviewPlan,
  sameVersion,
  versionDifference,
} from "./latexReview";

const path = "walk-details.tex";
const source =
  "A previous line.\r\nA complete sentence about the closed form.\nThe final paragraph. % keep\r\n";
const from = source.indexOf("closed");
const anchor = { path, source, from, to: from + 6, revision: "1" };
const item: ReviewItem = {
  id: "1",
  anchor,
  replacement: "explicit",
  note: "",
  author: "A",
  replies: [],
  status: "open",
};
const live = (value: string) => ({ path, source: value, revision: "2" });

describe("local physical review", () => {
  it("moves with a unique unchanged suffix and a moved include, and returns after undo", () => {
    const before = live("New.\r\n" + source);
    expect(locate(anchor, before)?.from).toBe(from + 6);
    expect(locate(anchor, live(source))?.from).toBe(from);
    expect(locate(anchor, before)?.from).toBe(from + 6);
    expect(locate(anchor, { ...before, path: "Complex paper.tex" })).toBeNull();
    expect(versionDifference(source, before.source)).toEqual({
      start: 0,
      before: "",
      after: "New.\r\n",
    });
  });
  it("detects inside edits, deletions, changed boundaries and duplicated contexts", () => {
    for (const next of ["clxosed", "", " closed", "closed "])
      expect(locate(anchor, live(source.replace("closed", next)))).toBeNull();
    expect(locate(anchor, live(source + source))).toBeNull();
    const repeated = { ...anchor, source: source + source };
    expect(locate(repeated, repeated)?.from).toBe(from);
    expect(locate(repeated, live(source))).toBeNull();
  });
  it("compares the reviewed revision, including a second outside edit and repeated bytes", () => {
    const first = live(source + "Other.");
    expect(reviewPlan([item], first)).toHaveLength(1);
    expect(sameVersion(first, { ...first, revision: "3" })).toBe(false);
    expect(sameVersion(first, live(first.source + "More"))).toBe(false);
    expect(reviewPlan([item], live(first.source.replace("closed", "unknown")))).toBeNull();
  });
  it("validates all members before one insertion and deletion, never a partial group", () => {
    const insertion = { ...item, id: "2", anchor: { ...anchor, from: from + 8, to: from + 8 } };
    const deletion = { ...item, replacement: "" };
    expect(reviewPlan([insertion, deletion], anchor)?.map((x) => x.replacement)).toEqual([
      "",
      "explicit",
    ]);
    for (const invalid of [
      { ...insertion, anchor: { ...anchor, from: anchor.to } },
      { ...insertion, anchor: { ...anchor, path: "paper.tex" } },
      { ...insertion, anchor: { ...anchor, source: source.replace("closed", "opened") } },
      { ...insertion, replacement: "\\input{bad}" },
      item,
    ])
      expect(reviewPlan([item, invalid], anchor)).toBeNull();
    expect(reviewPlan([insertion], live(source.replace("form", "f orm")))).toBeNull();
    for (const value of ["$a$", "%", "{", "\n", "\\ref", "&", "#", "_", "^", "~"])
      expect(plainReviewText(value)).toBe(false);
  });
  it("keeps two local readers separate, detects stale records and fails closed on storage failure", () => {
    const records = new Map<string, string>();
    let blocked = false;
    const storage = {
      getItem: (key: string) => records.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (blocked) throw Error("quota");
        records.set(key, value);
      },
    };
    const first = openReview("project1", storage);
    const second = openReview("project1", storage);
    first.save([item]);
    expect(() => second.save([])).toThrow();
    blocked = true;
    expect(() => first.save([])).toThrow();
    expect(openReview("project2", storage).items).toHaveLength(0);
    const fresh = openReview("project1", storage);
    expect(fresh.items[0]).toMatchObject(item);
    blocked = false;
    expect(() =>
      fresh.save([
        { ...item, anchor: { ...anchor, source: source + "a".repeat(2 * 1024 * 1024) } },
      ]),
    ).toThrow("4 MiB");
    expect(openReview("project1", storage).items[0]).toMatchObject(item);
    fresh.save([]);
    expect(JSON.parse(records.get(first.key)!)).toEqual({ items: [], sources: [] });
    fresh.save([{ ...item, status: "applying" }]);
    expect(reviewPlan(openReview("project1", storage).items, anchor)).toBeNull();
    const stored = JSON.parse(records.get(first.key)!);
    stored.items.push(stored.items[0]);
    records.set(first.key, JSON.stringify(stored));
    expect(() => openReview("project1", storage)).toThrow();
  });
  it("invalidates comparisons when the lease acknowledges a new baseline", () => {
    const before = { ...anchor, saved: { revision: "one", source } };
    expect(sameVersion(before, { ...before, saved: { revision: "two", source } })).toBe(false);
    expect(sameVersion(before, anchor)).toBe(false);
  });
});
