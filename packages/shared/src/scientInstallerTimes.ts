/**
 * The Windows installer's own times (scripts/scient/installTiming.ts writes them) and what they
 * say. Pure, so the Windows packaging check reads a real installer's file with it too.
 */
import * as Schema from "effect/Schema";

/** In %LOCALAPPDATA%: the installer writes it, and the next launch reads and deletes it. */
export const WINDOWS_INSTALL_TIMING_FILE = "com.scientfactory.scient.install-timing.json";

/** Anything longer is not one install: an app opened days later, or a clock that moved. */
const MAX_ELAPSED_MS = 60 * 60_000;

/** Times are text, so one the installer could not read leaves only its own fields out. */
export const decodeInstallerTimes = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(1),
      /** The version it installed: another version's app must not report its times. */
      appVersion: Schema.String,
      kind: Schema.Literals(["fresh", "update"]),
      /** Whether the app's updater started it, rather than the person. */
      fromUpdater: Schema.Boolean,
      startedAt: Schema.String,
      endedAt: Schema.String,
    }),
  ),
);
type InstallerTimes = {
  readonly kind: "fresh" | "update";
  readonly fromUpdater: boolean;
  readonly startedAt: string;
  readonly endedAt: string;
};

function elapsed(start: number | undefined, end: number | undefined): number | undefined {
  if (start === undefined || end === undefined) return undefined;
  const ms = end - start;
  return ms <= MAX_ELAPSED_MS ? ms : undefined;
}

/**
 * How long each part took; undefined where its times are missing or too far apart. Times out of
 * order contradict each other (a clock that moved, or another install), so none is used.
 */
export function installerDurations(input: {
  readonly times: InstallerTimes;
  /** When the person chose Restart now for the update this launch finished. */
  readonly restartConfirmedAt: number | undefined;
  readonly processStartedAt: number;
}) {
  const epochMs = (text: string) => (/^\d{13}$/u.test(text) ? Number(text) : undefined);
  const startedAt = epochMs(input.times.startedAt);
  const endedAt = epochMs(input.times.endedAt);
  // An installer the person ran is not the one a restart handed off to.
  const restartConfirmedAt =
    input.times.kind === "update" && input.times.fromUpdater ? input.restartConfirmedAt : undefined;
  const known = [restartConfirmedAt, startedAt, endedAt, input.processStartedAt].filter(
    (time) => time !== undefined,
  );
  if (known.some((time, index) => index > 0 && time < known[index - 1]!)) {
    return {
      installerRunMs: undefined,
      restartToInstallerMs: undefined,
      installerToLaunchMs: undefined,
    };
  }
  return {
    installerRunMs: elapsed(startedAt, endedAt),
    restartToInstallerMs: elapsed(restartConfirmedAt, startedAt),
    installerToLaunchMs: elapsed(endedAt, input.processStartedAt),
  };
}
