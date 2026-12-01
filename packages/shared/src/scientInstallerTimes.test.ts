import { assert, describe, it } from "@effect/vitest";
import * as Option from "effect/Option";

import { decodeInstallerTimes, installerDurations } from "./scientInstallerTimes.ts";

const START = 1_764_500_000_000;
const all = {
  kind: "update" as const,
  startedAt: String(START),
  endedAt: String(START + 18_000),
  restartConfirmedAt: (START - 5_000) as number | undefined,
  processStartedAt: START + 19_500.25,
};

describe("installerDurations", () => {
  it.each([
    ["an update restart", {}, [18_000, 5_000, 1_500.25]],
    [
      "an update the person ran themselves",
      { restartConfirmedAt: undefined },
      [18_000, undefined, 1_500.25],
    ],
    [
      "a fresh install, which no restart led to",
      { kind: "fresh" as const },
      [18_000, undefined, 1_500.25],
    ],
    [
      "an install before the restart",
      { restartConfirmedAt: START + 1 },
      [18_000, undefined, 1_500.25],
    ],
    [
      "an app opened a day later",
      { processStartedAt: START + 86_400_000 },
      [18_000, 5_000, undefined],
    ],
    [
      "a clock moved back during the install",
      { endedAt: String(START - 1) },
      [undefined, 5_000, 19_501.25],
    ],
    [
      "a clock moved far ahead",
      { endedAt: String(START + 10 ** 10) },
      [undefined, 5_000, undefined],
    ],
    ["no start time", { startedAt: "" }, [undefined, undefined, 1_500.25]],
    ["garbled times", { startedAt: "-1", endedAt: "1e12" }, [undefined, undefined, undefined]],
  ])("%s", (_name, change, expected) => {
    const { restartConfirmedAt, processStartedAt, ...times } = { ...all, ...change };
    const durations = installerDurations({ times, restartConfirmedAt, processStartedAt });
    assert.deepEqual(
      [durations.installerRunMs, durations.restartToInstallerMs, durations.installerToLaunchMs],
      expected,
    );
  });
});

describe("decodeInstallerTimes", () => {
  it.each([
    "",
    "not json",
    "null",
    '{"version":1,"kind":"upd',
    '{"version":2,"kind":"fresh","startedAt":"1","endedAt":"2"}',
    '{"version":1,"kind":"repair","startedAt":"1","endedAt":"2"}',
    '{"version":1,"kind":"fresh","startedAt":1,"endedAt":2}',
  ])("reads nothing from %s", (text) => {
    assert.isTrue(Option.isNone(decodeInstallerTimes(text)));
  });
});
