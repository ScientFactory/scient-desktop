import { expect, it } from "@effect/vitest";
import { runCheckpoint } from "./RunCheckpoint.ts";
it("counts observed endings before transport, and periodically reports dirty totals only", () => {
  const tally = runCheckpoint();
  const cancelled = { signal: "terminal", result: "cancelled", started: true };
  expect(tally.count({ ...cancelled, started: false })).toBeUndefined();
  expect(tally.count({ ...cancelled, signal: "drained" })).toBeUndefined();
  for (let i = 1; i <= 14; i++) expect(tally.count(cancelled)).toBe(i);
  expect(tally.snapshot()).toBeUndefined();
  expect(tally.snapshot(true)).toMatchObject({ cancelled: 14, completed: 0 });
  expect(tally.snapshot(true)).toBeUndefined();
  for (let i = 1; i <= 25; i++)
    expect(tally.count({ ...cancelled, result: "failed", started: false })).toBe(i);
  expect(tally.snapshot()).toMatchObject({ cancelled: 14, failed: 25 });
  expect(runCheckpoint().snapshot(true)).toBeUndefined();
});
