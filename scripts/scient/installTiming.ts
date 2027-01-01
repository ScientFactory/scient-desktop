// SCIENT-FORK:START — the Windows installer leaves its own times for the next launch to report
// (apps/desktop/src/scient/installTiming). It starts no process and ignores every error. Its one
// small write goes to the folder the template has just copied the whole installer into.
import { WINDOWS_INSTALL_TIMING_FILE } from "@t3tools/shared/scientInstallerTimes";

// Local diagnostics only. decodeInstallerTimes drops these fields before the app reports
// durations. The Windows qualification reads the original file before the app consumes it.
const phases = [
  "processCheck",
  "uninstall", // Includes the previous version's independent process check.
  "archiveCopy", // Embedded archive to the temporary directory.
  "decompress",
  "payloadCopy", // Staged files to the install folder, including retries and last-resort extraction.
  "installerCopy", // Installer to the updater's differential cache.
];
const localMs = Object.fromEntries(phases.map((phase) => [phase, `$scientPhase_${phase}`]));

/**
 * `preInit` and `customInstall` bracket the install. `customInit` reads the registered
 * install, and the app-builder-lib hooks mark individual phases on the successful path.
 */
export function renderWindowsInstallTimingMacros() {
  return [
    "!ifndef BUILD_UNINSTALLER",
    "Var /GLOBAL scientInstallStartedAt",
    "Var /GLOBAL scientInstallKind",
    "Var /GLOBAL scientPhaseStarted",
    ...phases.map((phase) => `Var /GLOBAL scientPhase_${phase}`),
    "",
    // Each mark also starts the next interval. The 32-bit subtraction works across a
    // tick-count wrap. Leave the caller's registers and stack intact, even around extraction.
    "!macro customInstallPhase PHASE",
    "  Push $0",
    "  System::Call 'kernel32::GetTickCount() i .r0'",
    '  !if "${PHASE}" != "start"',
    "    IntOp $scientPhase_${PHASE} $0 - $scientPhaseStarted",
    "  !endif",
    "  StrCpy $scientPhaseStarted $0",
    "  Pop $0",
    // The template has no hook of its own between extracting the archive and unpacking it, which
    // is where the output folder has to change (windowsVersionedLayout.ts).
    '  !if "${PHASE}" == "archiveCopy"',
    "    !ifmacrodef scientReleaseOutDir",
    "      !insertmacro scientReleaseOutDir",
    "    !endif",
    "  !endif",
    "!macroend",
    "",
    // Unix milliseconds in $0, from the FILETIME clock (100 ns steps since 1601).
    "!macro scientInstallTimingNow",
    "  System::Call 'kernel32::GetSystemTimeAsFileTime(*l .r0)'",
    "  System::Int64Op $0 / 10000",
    "  Pop $0",
    "  System::Int64Op $0 - 11644473600000",
    "  Pop $0",
    "!macroend",
    "",
    "!macro preInit",
    "  Push $0",
    "  !insertmacro scientInstallTimingNow",
    "  StrCpy $scientInstallStartedAt $0",
    "  Pop $0",
    "!macroend",
    "",
    // Before the old app is removed: a registration can outlive a deleted app.
    "!macro customInit",
    '  StrCpy $scientInstallKind "fresh"',
    '  ${If} $PerUserInstallationFolder != ""',
    '  ${AndIf} ${FileExists} "$PerUserInstallationFolder\\${APP_EXECUTABLE_FILENAME}"',
    '    StrCpy $scientInstallKind "update"',
    "  ${EndIf}",
    "!macroend",
    "",
    "!macro scientInstallTimingInstall",
    "  Push $0",
    "  Push $1",
    "  Push $2",
    "  Push $3",
    // isUpdated leaves its answer in $R9.
    "  Push $R9",
    "  !insertmacro scientInstallTimingNow",
    '  StrCpy $1 "false"',
    "  ${If} ${isUpdated}",
    '    StrCpy $1 "true"',
    "  ${EndIf}",
    '  StrCpy $3 "powershell"',
    "  ${If} $IsPowerShellAvailable != 0",
    '    StrCpy $3 "tasklist"',
    "  ${EndIf}",
    "  ClearErrors",
    `  FileOpen $2 "$LOCALAPPDATA\\${WINDOWS_INSTALL_TIMING_FILE}" w`,
    "  ${IfNot} ${Errors}",
    `    FileWrite $2 '{"version":1,"appVersion":"\${VERSION}","kind":"$scientInstallKind","fromUpdater":$1,"startedAt":"$scientInstallStartedAt","endedAt":"$0","localProcessProbe":"$3","localMs":${JSON.stringify(localMs)}}'`,
    "    FileClose $2",
    "  ${EndIf}",
    "  ClearErrors",
    "  Pop $R9",
    "  Pop $3",
    "  Pop $2",
    "  Pop $1",
    "  Pop $0",
    "!macroend",
    "!endif",
    "",
  ].join("\n");
}
// SCIENT-FORK:END
