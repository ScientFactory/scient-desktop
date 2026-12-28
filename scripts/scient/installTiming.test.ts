import { assert, describe, it } from "@effect/vitest";
import * as Option from "effect/Option";

import { decodeInstallerTimes } from "@t3tools/shared/scientInstallerTimes";
import { renderWindowsInstallTimingMacros } from "./installTiming.ts";

// The behavior itself runs on Windows runners: scripts/qualify-windows-install-timing.mjs.
describe("Windows install timing", () => {
  const macros = renderWindowsInstallTimingMacros();

  it("writes what the app reads", () => {
    const line = /FileWrite \$2 '(.*)'/u.exec(macros)?.[1] ?? "";
    const text = line
      .replace("${VERSION}", "0.6.36-beta.1")
      .replace("$scientInstallKind", "update")
      .replace("$1", "true")
      .replace("$scientInstallStartedAt", "1764500000000")
      .replace("$0", "1764500018000")
      .replace("$3", "powershell")
      .replace("$scientPhase_processCheck", "452")
      .replace("$scientPhase_uninstall", "1374")
      .replace("$scientPhase_archiveCopy", "514")
      .replace("$scientPhase_decompress", "8984")
      .replace("$scientPhase_payloadCopy", "5430")
      .replace("$scientPhase_installerCopy", "784");
    assert.isAtMost(Buffer.byteLength(text), 1_024);
    assert.deepEqual(Option.getOrUndefined(decodeInstallerTimes(text)), {
      version: 1,
      appVersion: "0.6.36-beta.1",
      kind: "update",
      fromUpdater: true,
      startedAt: "1764500000000",
      endedAt: "1764500018000",
    });
  });
});
