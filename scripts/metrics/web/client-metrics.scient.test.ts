import { describe, expect, it } from "vite-plus/test";
import { scriptAssetName } from "./report.ts";
import { combineSoak, soakFailure } from "./scient-soak.ts";

it("keeps only local build filenames in the load breakdown", () => {
  const root = "http://localhost:4231/assets/";
  expect(scriptAssetName(root, root + "_chat.index-Ab_1.js?v=1#section")).toBe(
    "_chat.index-Ab_1.js",
  );
  expect(scriptAssetName(root, root + "entry.mjs")).toBe("entry.mjs");
  expect(scriptAssetName(root, root + "entry.js.map")).toBeUndefined();
  expect(scriptAssetName(root, root + "nested/entry.js")).toBeUndefined();
  expect(scriptAssetName(root, "https://other.invalid/assets/entry.js")).toBeUndefined();
  expect(scriptAssetName(root, "http://localhost:4231/pair?next=/assets/entry.js")).toBeUndefined();
});

const soak = [0, 2, 4, 6, 8, 10, 12, 13].map((iteration) => ({
  iteration,
  heapMB: 50 + Math.min(iteration, 6),
  domNodes: 1000,
  listeners: 200,
}));

describe("client retention gate", () => {
  it("reports a missed timing window without failing a separate complete soak", () => {
    const measured = {
      switches: [],
      memory: [],
      idle: [],
      skipped: [{ case: "working", reason: "stream ended during CPU timing" }],
    };
    const complete = { switches: [], memory: [], idle: [], soak };
    const result = combineSoak(measured, complete, 13);
    expect(result.run.skipped).toEqual(measured.skipped);
    expect(result.failure).toBeUndefined();
    const missed = { ...complete, skipped: [{ case: "working", reason: "stream finished" }] };
    const both = combineSoak(measured, missed, 13);
    expect(both.failure).toContain("working");
    expect(both.run.skipped?.map((skip) => skip.reason)).toEqual([
      "stream ended during CPU timing",
      "in the soak: stream finished",
    ]);
  });
  it("accepts a plateau, including a final partial interval", () => {
    expect(soakFailure({ soak }, 13)).toBeUndefined();
  });
  it("rejects non-finite measurements and fractional workload counts", () => {
    for (const [key, value] of [
      ["heapMB", Number.NaN],
      ["domNodes", Number.POSITIVE_INFINITY],
      ["listeners", Number.NEGATIVE_INFINITY],
    ] as const) {
      const invalid = soak.map((s) => (s.iteration === 10 ? { ...s, [key]: value } : s));
      expect(soakFailure({ soak: invalid }, 13)).toContain("Incomplete");
    }
    const fractional = soak.map((s) => (s.iteration === 13 ? { ...s, iteration: 12.5 } : s));
    expect(soakFailure({ soak: fractional }, 12.5)).toContain("Incomplete");
  });
  it("names each metric still growing after warm-up", () => {
    const growing = soak.map(({ iteration }) => ({
      iteration,
      heapMB: 50 + iteration,
      domNodes: 1000 + iteration * 10,
      listeners: 200 + iteration * 2,
    }));
    expect(soakFailure({ soak: growing }, 13)).toBe(
      "Sustained growth after GC: heapMB, domNodes, listeners",
    );
  });
  it("does not pass unrun cases, short runs or missing samples", () => {
    expect(
      soakFailure({ soak, skipped: [{ case: "browser", reason: "unavailable" }] }, 13),
    ).toContain("browser");
    expect(soakFailure({}, 12)).toContain("Incomplete");
    expect(soakFailure({ soak: soak.slice(0, 4) }, 6)).toContain("Incomplete");
    expect(soakFailure({ soak: soak.filter((sample) => sample.iteration !== 8) }, 13)).toContain(
      "Incomplete",
    );
    expect(soakFailure({ soak: soak.slice(0, -1) }, 13)).toContain("Incomplete");
  });
});
