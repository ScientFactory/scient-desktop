/**
 * What an update download transferred, from electron-updater's progress events. One download can
 * be several transfers: a differential attempt that falls back to the whole package, or a stalled
 * one that resumes. Nothing here reads a file or the network.
 */
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { UpdatePackageKind, UpdateSourceKind } from "./DesktopUpdateOutcomes.ts";

const Bytes = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const decodeProgress = Schema.decodeUnknownOption(
  Schema.Struct({ total: Bytes, transferred: Bytes, delta: Bytes }),
);
const decodeFeedFiles = Schema.decodeUnknownOption(
  Schema.Struct({ files: Schema.Array(Schema.Unknown) }),
);
const decodeFeedFile = Schema.decodeUnknownOption(
  Schema.Struct({ url: Schema.String, size: Schema.Finite.check(Schema.isGreaterThan(0)) }),
);

const PACKAGE_EXTENSIONS: Record<UpdatePackageKind, string> = {
  zip: ".zip",
  nsis: ".exe",
  appimage: ".appimage",
  deb: ".deb",
};

/** Sizes of the offered packages this updater could download: one per architecture on macOS. */
export function offeredPackageSizes(
  updateInfo: unknown,
  packageKind: UpdatePackageKind | undefined,
): ReadonlyArray<number> {
  if (packageKind === undefined) return [];
  return Option.match(decodeFeedFiles(updateInfo), {
    onNone: () => [],
    onSome: ({ files }) =>
      files.flatMap((raw) =>
        Option.match(decodeFeedFile(raw), {
          onNone: () => [],
          onSome: (file) =>
            file.url.toLowerCase().endsWith(PACKAGE_EXTENSIONS[packageKind]) ? [file.size] : [],
        }),
      ),
  });
}

export interface DownloadTransfer {
  /** Bytes received across this download's transfers. */
  readonly bytes: number;
  /** Whether `bytes` covers every transfer from its start. */
  readonly accounted: boolean;
  /** Observations across the attempt, not a guess at why a transfer changed. */
  readonly firstReportNanos: bigint;
  /** Absent until two reports arrive, even when both would have the same timestamp. */
  readonly longestGapNanos: bigint | undefined;
  readonly totalChanged: boolean;
  readonly counterReset: boolean;
  /** The current transfer's last report. */
  readonly total: number;
  readonly transferred: number;
  readonly reportedAtNanos: bigint;
}

/**
 * Only growth counts: `delta` repeats across differential ranges, and a resumed `transferred`
 * starts at the bytes already held. A first report above its `delta` hides earlier bytes.
 */
export function addProgress(
  previous: DownloadTransfer | undefined,
  progress: unknown,
  nowNanos: bigint,
): DownloadTransfer | undefined {
  return Option.match(decodeProgress(progress), {
    onNone: () => previous,
    onSome: ({ total, transferred, delta }) => {
      const continues =
        previous !== undefined && previous.total === total && transferred >= previous.transferred;
      const gap = previous && nowNanos - previous.reportedAtNanos;
      const longest = previous?.longestGapNanos;
      return {
        bytes: (previous?.bytes ?? 0) + (continues ? transferred - previous.transferred : delta),
        longestGapNanos:
          gap !== undefined && (longest === undefined || gap > longest) ? gap : longest,
        accounted: (previous?.accounted ?? true) && (continues || transferred === delta),
        firstReportNanos: previous?.firstReportNanos ?? nowNanos,
        totalChanged: previous !== undefined && (previous.totalChanged || previous.total !== total),
        counterReset:
          previous !== undefined &&
          (previous.counterReset ||
            (previous.total === total && transferred < previous.transferred)),
        total,
        transferred,
        reportedAtNanos: nowNanos,
      };
    },
  });
}

export type DownloadTransferProperties = {
  readonly downloadMode: "differential" | "full" | "unknown";
  readonly downloadedBytes?: number;
  readonly bytesPerSecond?: number;
};

/**
 * The last transfer decides the mode, but an unfinished differential one fell back unreported.
 * Size and speed need reports covering the download. An administrator's feed can hide ranges, or
 * a whole package sent without a length, which Scient's mirror and GitHub always send.
 */
export function downloadTransferProperties(input: {
  readonly transfer: DownloadTransfer | undefined;
  readonly packageKind: UpdatePackageKind | undefined;
  readonly packageSizes: ReadonlyArray<number>;
  readonly startedAtNanos: bigint;
  readonly completed: boolean;
  readonly sourceKind: UpdateSourceKind | undefined;
}): DownloadTransferProperties {
  const { transfer, packageSizes } = input;
  if (transfer === undefined) return { downloadMode: "unknown" };
  const administrator = input.sourceKind === "administrator";
  const full = packageSizes.includes(transfer.total);
  const finished = input.completed && transfer.transferred === transfer.total;
  const downloadMode = full
    ? "full"
    : finished &&
        !administrator &&
        input.packageKind !== "deb" &&
        transfer.total < Math.max(0, ...packageSizes)
      ? "differential"
      : "unknown";
  const covered = finished || (full && !input.completed);
  if (!covered || !transfer.accounted || administrator) return { downloadMode };
  const elapsedSeconds = Number(transfer.reportedAtNanos - input.startedAtNanos) / 1e9;
  return {
    downloadMode,
    downloadedBytes: transfer.bytes,
    // To the last bytes reported, so checking the finished package does not slow the average.
    ...(transfer.bytes > 0 && elapsedSeconds > 0
      ? { bytesPerSecond: transfer.bytes / elapsedSeconds }
      : {}),
  };
}
