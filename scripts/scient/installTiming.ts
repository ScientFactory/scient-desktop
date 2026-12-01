// SCIENT-FORK:START — the Windows installer leaves its own times for the next launch to report
// (apps/desktop/src/scient/installTiming). It starts no process and ignores every error. Its one
// small write goes to the folder the template has just copied the whole installer into.
import { WINDOWS_INSTALL_TIMING_FILE } from "@t3tools/shared/scientInstallerTimes";

/**
 * NSIS for the installer. `preInit` runs first in .onInit and keeps the start time in memory;
 * `customInit` runs once it has read the registered install; `customInstall` ends with `scientInstallTimingInstall`, after the files are in place and before
 * the app is started.
 */
export function renderWindowsInstallTimingMacros() {
  return [
    "!ifndef BUILD_UNINSTALLER",
    "Var /GLOBAL scientInstallStartedAt",
    "Var /GLOBAL scientInstallKind",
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
    // isUpdated leaves its answer in $R9.
    "  Push $R9",
    "  !insertmacro scientInstallTimingNow",
    '  StrCpy $1 "false"',
    "  ${If} ${isUpdated}",
    '    StrCpy $1 "true"',
    "  ${EndIf}",
    "  ClearErrors",
    `  FileOpen $2 "$LOCALAPPDATA\\${WINDOWS_INSTALL_TIMING_FILE}" w`,
    "  ${IfNot} ${Errors}",
    `    FileWrite $2 '{"version":1,"appVersion":"\${VERSION}","kind":"$scientInstallKind","fromUpdater":$1,"startedAt":"$scientInstallStartedAt","endedAt":"$0"}'`,
    "    FileClose $2",
    "  ${EndIf}",
    "  ClearErrors",
    "  Pop $R9",
    "  Pop $2",
    "  Pop $1",
    "  Pop $0",
    "!macroend",
    "!endif",
    "",
  ].join("\n");
}
// SCIENT-FORK:END
