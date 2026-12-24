import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { mSource } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  changeProjectSources,
  projectKeys,
  removedSnapshotCount,
  removedSourceCount,
} from "./libraryActions";

const mocks = vi.hoisted(() => ({ organizeScientSources: vi.fn() }));
vi.mock("./client", () => ({ organizeScientSources: mocks.organizeScientSources }));

const environmentId = "environment-1" as EnvironmentId;

describe("changeProjectSources", () => {
  it("removes many sources in one request and counts each as the server answered it", async () => {
    mocks.organizeScientSources.mockReset();
    mocks.organizeScientSources.mockResolvedValue({
      outcome: "updated",
      pinChanges: [
        { outcome: "unpinned", pin: { citationKey: "kept2020", sourceId: "src_kept" } },
        { outcome: "unpinned", pin: { citationKey: "gone2020", sourceId: "src_gone" } },
        { outcome: "not-pinned" },
        { outcome: "refused" },
      ],
    });
    const records = [
      { citationKey: "kept2020" },
      { citationKey: "gone2020", fromSnapshot: true },
      { citationKey: "moved2020", fromSnapshot: true },
      { citationKey: "odd2020", fromSnapshot: true },
    ];
    const changes = records.map((record) => ({
      action: "unpin" as const,
      citationKey: record.citationKey,
    }));

    const outcome = await changeProjectSources({
      environmentId,
      root: "/project",
      changes,
      m: mSource,
    });

    expect(mocks.organizeScientSources).toHaveBeenCalledTimes(1);
    expect(mocks.organizeScientSources).toHaveBeenCalledWith(environmentId, {
      root: "/project",
      change: { action: "change-pins", changes },
    });
    expect(outcome).toEqual({
      changed: 2,
      failed: 1,
      error: null,
      succeeded: changes.slice(0, 2),
    });
    // Only the snapshot whose unpin landed is gone from this computer.
    expect(removedSnapshotCount(records, outcome)).toBe(1);
  });

  it("removes a source cited under two keys by both, and counts it once", () => {
    const merged = { citationKey: "lovelace2026", alsoCitedAs: ["lovelace2026a"] };
    const changes = projectKeys(merged).map((citationKey) => ({
      action: "unpin" as const,
      citationKey,
    }));
    expect(changes.map((change) => change.citationKey)).toEqual(["lovelace2026", "lovelace2026a"]);
    expect(
      removedSourceCount([merged, { citationKey: "other2020" }], {
        changed: 2,
        failed: 0,
        error: null,
        succeeded: changes,
      }),
    ).toBe(1);
  });

  it("counts every change failed when the request itself fails", async () => {
    mocks.organizeScientSources.mockReset();
    mocks.organizeScientSources.mockRejectedValue(new Error("The Library is not available."));
    const outcome = await changeProjectSources({
      environmentId,
      root: "/project",
      changes: [
        { action: "pin", sourceId: "src_a" },
        { action: "pin", sourceId: "src_b" },
      ],
      m: mSource,
    });
    expect(outcome).toEqual({
      changed: 0,
      failed: 2,
      error: "The Library is not available.",
      succeeded: [],
    });
  });
});
