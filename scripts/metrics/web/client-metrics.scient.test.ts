import { describe, expect, it } from "vite-plus/test";
import { soakFailure } from "./scient-soak.ts";

const soak = [0, 2, 4, 6, 8, 10, 12, 13].map((iteration) => ({
  iteration,
  heapMB: 50 + Math.min(iteration, 6),
  domNodes: 1000,
  listeners: 200,
}));

describe("client retention gate", () => {
  it("accepts a plateau, including a final partial interval", () => {
    expect(soakFailure({ soak }, 13)).toBeUndefined();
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
