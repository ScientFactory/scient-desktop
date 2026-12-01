/**
 * What an update download transferred, from electron-updater's progress events. One download can
 * be several transfers: a differential attempt that falls back to the whole package, or a stalled
 * one that resumes. Nothing here reads a file or the network.
 */
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { UpdatePackageKind } from "./DesktopUpdateOutcomes.ts";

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
  /** The current transfer's last report. */
  readonly total: number;
  readonly transferred: number;
  readonly reportedAtNanos: bigint;
}

/**
 * Adds one progress event. Only growth counts: `delta` repeats across a differential download's
 * ranges, and a resumed transfer's `transferred` starts at the bytes it already had. A changed
 * total or a drop in `transferred` is another transfer, whose first `delta` is what it received.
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
      return {
        bytes: (previous?.bytes ?? 0) + (continues ? transferred - previous.transferred : delta),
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
 * A transfer of a whole offered package is full; a smaller one is differential, except a deb,
 * which is always whole. The last transfer decides, so a fallback counts as full. Without
 * progress (a cached package, a failure in the first second, or a feed that serves several ranges
 * per request) the mode is unknown and the rest is absent.
 */
export function downloadTransferProperties(input: {
  readonly transfer: DownloadTransfer | undefined;
  readonly packageKind: UpdatePackageKind | undefined;
  readonly packageSizes: ReadonlyArray<number>;
  readonly startedAtNanos: bigint;
}): DownloadTransferProperties {
  const { transfer, packageSizes } = input;
  if (transfer === undefined) return { downloadMode: "unknown" };
  const elapsedSeconds = Number(transfer.reportedAtNanos - input.startedAtNanos) / 1e9;
  return {
    downloadMode: packageSizes.includes(transfer.total)
      ? "full"
      : input.packageKind !== "deb" && transfer.total < Math.max(0, ...packageSizes)
        ? "differential"
        : "unknown",
    downloadedBytes: transfer.bytes,
    // To the last bytes reported, so checking the finished package does not slow the average.
    ...(transfer.bytes > 0 && elapsedSeconds > 0
      ? { bytesPerSecond: transfer.bytes / elapsedSeconds }
      : {}),
  };
}
