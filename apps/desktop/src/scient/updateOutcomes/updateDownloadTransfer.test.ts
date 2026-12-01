import { assert, describe, it } from "@effect/vitest";

import {
  addProgress,
  downloadTransferProperties,
  offeredPackageSizes,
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
      name: "no size or speed after a fallback first reported with bytes already held",
      events: [
        [2, 24_000_000, 8_000_000, 8_000_000],
        [9, FULL, 20_000_000, 8_000_000],
        [44, FULL, FULL, 280_000_000],
      ],
      expected: { downloadMode: "full" },
    },
    {
      name: "no size or speed when a completed package's last bytes were never reported",
      events: [[10, FULL, 290_000_000, 290_000_000]],
      expected: { downloadMode: "full" },
    },
    {
      name: "an unknown mode when a completed differential never finished: it fell back unseen",
      events: [[2, 24_000_000, 8_000_000, 8_000_000]],
      expected: { downloadMode: "unknown" },
    },
    {
      name: "an update whose changed blocks were all on disk",
      events: [[1, 0, 0, 0]],
      expected: { downloadMode: "differential", downloadedBytes: 0 },
    },
    {
      name: "no speed when no time passed",
      events: [[0, FULL, FULL, FULL]],
      expected: { downloadMode: "full", downloadedBytes: FULL },
    },
    {
      name: "garbled reports",
      events: [
        [1, FULL, -5, 10],
        [2, "big", 10, 10],
        [3, FULL, Number.NaN, Number.POSITIVE_INFINITY],
      ],
      expected: { downloadMode: "unknown" },
    },
  ] as const)("$name", ({ events, expected }) => {
    assert.deepEqual(download(events), expected);
  });

  it("says how far a failed whole package got, but not a failed differential", () => {
    assert.deepEqual(download([[10, FULL, 50_000_000, 50_000_000]], { completed: false }), {
      downloadMode: "full",
      downloadedBytes: 50_000_000,
      bytesPerSecond: 5_000_000,
    });
    // The updater falls back to the whole package, which failed before its first report.
    for (const transferred of [8_000_000, 24_000_000])
      assert.deepEqual(
        download([[2, 24_000_000, transferred, transferred]], { completed: false }),
        { downloadMode: "unknown" },
      );
  });

  it("gives no size or speed from an administrator's feed, which can hide a differential", () => {
    assert.deepEqual(download([[10, FULL, FULL, FULL]], { sourceKind: "administrator" }), {
      downloadMode: "full",
    });
    assert.deepEqual(
      download([[2, 24_000_000, 24_000_000, 24_000_000]], { sourceKind: "administrator" }),
      { downloadMode: "unknown" },
    );
  });

  it("leaves the mode unknown when the package size cannot tell", () => {
    const smaller = [[1, 24_000_000, 24_000_000, 24_000_000]] as const;
    assert.equal(download(smaller, { packageSizes: [] }).downloadMode, "unknown");
    // A deb is always downloaded whole.
    assert.equal(
      download(smaller, { packageKind: "deb", packageSizes: [FULL] }).downloadMode,
      "unknown",
    );
    assert.equal(download([[1, FULL * 2, FULL, FULL]]).downloadMode, "unknown");
  });
});

describe("offeredPackageSizes", () => {
  it("reads only readable sizes of the updater's own package kind", () => {
    const offer = {
      files: [
        { url: "Scient-0.6.36-arm64.zip", size: 303_675_731 },
        { url: "Scient-0.6.36-arm64.dmg", size: 314_009_646 },
        { url: "Scient-0.6.36-x64.zip", size: 313_569_497 },
        { url: "Scient-0.6.36-x64.zip", size: "313569497" },
        { url: "Scient-0.6.36-x86_64.AppImage", size: 329_000_000 },
        null,
      ],
    };
    assert.deepEqual(offeredPackageSizes(offer, "zip"), [303_675_731, 313_569_497]);
    assert.deepEqual(offeredPackageSizes(offer, "appimage"), [329_000_000]);
    assert.deepEqual(offeredPackageSizes(offer, undefined), []);
    assert.deepEqual(offeredPackageSizes({ version: "0.6.36" }, "zip"), []);
    assert.deepEqual(offeredPackageSizes(null, "zip"), []);
  });
});
