import { assert, describe, it } from "@effect/vitest";

import {
  addProgress,
  downloadTransferProperties,
  type DownloadTransfer,
} from "./updateDownloadTransfer.ts";

const FULL = 300_000_000;

/** Progress as electron-updater reports it: `[seconds, total, transferred, delta]`. */
function download(
  events: ReadonlyArray<readonly [number, unknown, unknown, unknown]>,
  options: {
    packageKind?: "zip" | "deb";
    packageSizes?: ReadonlyArray<number>;
    completed?: boolean;
    sourceKind?: "github" | "administrator";
  } = {},
) {
  let transfer: DownloadTransfer | undefined;
  for (const [seconds, total, transferred, delta] of events)
    transfer = addProgress(
      transfer,
      { total, transferred, delta },
      BigInt(Math.round(seconds * 1e9)),
    );
  return downloadTransferProperties({
    transfer,
    packageKind: options.packageKind ?? "zip",
    packageSizes: options.packageSizes ?? [FULL, 310_000_000],
    startedAtNanos: 0n,
    completed: options.completed ?? true,
    sourceKind: options.sourceKind ?? "github",
  });
}

describe("download transfer", () => {
  it.each([
    {
      name: "a whole package",
      events: [
        [10, FULL, 100_000_000, 100_000_000],
        [30, FULL, FULL, 200_000_000],
      ],
      expected: { downloadMode: "full", downloadedBytes: FULL, bytesPerSecond: 10_000_000 },
    },
    {
      name: "differential ranges, whose delta repeats until the next timed report",
      events: [
        [1, 24_000_000, 4_000_000, 4_000_000],
        [2, 24_000_000, 14_000_000, 14_000_000],
        [4, 24_000_000, 24_000_000, 24_000_000],
      ],
      expected: {
        downloadMode: "differential",
        downloadedBytes: 24_000_000,
        bytesPerSecond: 6_000_000,
      },
    },
    {
      name: "a differential attempt that fell back to the whole package",
      events: [
        [2, 24_000_000, 8_000_000, 8_000_000],
        [4, FULL, 12_000_000, 12_000_000],
        [44, FULL, FULL, 288_000_000],
      ],
      expected: { downloadMode: "full", downloadedBytes: 308_000_000, bytesPerSecond: 7_000_000 },
    },
    {
      // The resumed transfer starts at the 160 MB on disk, 10 MB past the last report.
      name: "a stalled package that resumed, counting no byte twice",
      events: [
        [10, FULL, 150_000_000, 150_000_000],
        [80, FULL, 170_000_000, 10_000_000],
        [100, FULL, FULL, 130_000_000],
      ],
      expected: { downloadMode: "full", downloadedBytes: FULL, bytesPerSecond: 3_000_000 },
    },
    {
      name: "a package a server restarted from zero, counting both transfers",
      events: [
        [10, FULL, 150_000_000, 150_000_000],
        [20, FULL, 50_000_000, 50_000_000],
        [45, FULL, FULL, 250_000_000],
      ],
      expected: { downloadMode: "full", downloadedBytes: 450_000_000, bytesPerSecond: 10_000_000 },
    },
    {
      // Bytes from a stalled first try no report covered, or from before this attempt.
      name: "no size or speed for a transfer first reported with bytes already held",
      events: [
        [10, FULL, 250_000_000, 20_000_000],
        [20, FULL, FULL, 50_000_000],
      ],
      expected: { downloadMode: "full" },
    },
    {
      name: "an unknown mode when a completed differential never finished: it fell back unseen",
      events: [[2, 24_000_000, 8_000_000, 8_000_000]],
      expected: { downloadMode: "unknown" },
    },
  ] as const)("$name", ({ events, expected }) => {
    assert.deepEqual(download(events), expected);
  });
});
