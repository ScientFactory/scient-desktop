// @effect-diagnostics nodeBuiltinImport:off -- Reads the checked-in installer include.
import * as NodeFS from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import * as Option from "effect/Option";

import { decodeInstallerTimes } from "@t3tools/shared/scientInstallerTimes";
import { renderWindowsInstallFolderMacros } from "./installFolderProtection.ts";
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
      .replace("$0", "1764500018000");
    assert.deepEqual(Option.getOrUndefined(decodeInstallerTimes(text)), {
      version: 1,
      appVersion: "0.6.36-beta.1",
      kind: "update",
      fromUpdater: true,
      startedAt: "1764500000000",
      endedAt: "1764500018000",
    });
  });

  it("cannot stop, wait in or change the rest of the install", () => {
    assert.notMatch(
      macros,
      /\b(?:Abort|Quit|MessageBox|Sleep|Exec\w*|nsExec|SetErrorLevel|SetOutPath)\b|powershell/iu,
    );
    // Every register comes back as it was, and no error flag is left for the template to read.
    const install = macros.slice(macros.indexOf("!macro scientInstallTimingInstall"));
    assert.match(
      install,
      /^!macro \w+\n(?: {2}Push \$\d\n){3} {2}Push \$R9\n[^]*ClearErrors\n {2}Pop \$R9\n {2}Pop \$2\n {2}Pop \$1\n {2}Pop \$0\n!macroend/u,
    );
    // Unused in the uninstaller's build, where NSIS's warning would fail it.
    assert.match(macros, /^!ifndef BUILD_UNINSTALLER\nVar [^]*\n!endif\n$/u);
  });

  it("calls it an update only when the registered app is there, before it is replaced", () => {
    const init = /!macro customInit\n([^]*?)!macroend/u.exec(macros)?.[1] ?? "";
    assert.match(
      init,
      /\$PerUserInstallationFolder != ""\n[^]*FileExists\} "\$PerUserInstallationFolder\\\$\{APP_EXECUTABLE_FILENAME\}"/u,
    );
  });

  it("is the only preInit and customInit, and the last step of customInstall", () => {
    const installer = NodeFS.readFileSync(
      new URL("../../apps/desktop/resources/installer.nsh", import.meta.url),
      "utf8",
    );
    assert.notMatch(
      installer + renderWindowsInstallFolderMacros(),
      /!macro (?:preInit|customInit)\b/u,
    );
    assert.deepEqual(
      installer.match(/!insertmacro scient\w+/gu)?.at(-1),
      "!insertmacro scientInstallTimingInstall",
    );
  });
});
