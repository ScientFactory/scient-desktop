// SCIENT-FORK:START — the Windows installer leaves its own times for the next launch to report
// (apps/desktop/src/scient/installTiming). Nothing here can fail or stop an install: it starts no
// process, waits for nothing, and ignores every error.
import { WINDOWS_INSTALL_TIMING_FILE } from "@t3tools/shared/scientInstallerTimes";

/**
 * NSIS for the installer. `preInit` runs first in .onInit and keeps the start time in memory;
 * `customInstall` ends with `scientInstallTimingInstall`, after the files are in place and before
 * the app is started.
 */
export function renderWindowsInstallTimingMacros() {
  return [
    "!ifndef BUILD_UNINSTALLER",
    "Var /GLOBAL scientInstallStartedAt",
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
    "!macro scientInstallTimingInstall",
    "  Push $0",
    "  Push $1",
    "  Push $2",
    "  !insertmacro scientInstallTimingNow",
    '  StrCpy $2 "fresh"',
    // What .onInit found registered, before this install replaced it.
    '  ${If} $PerUserInstallationFolder != ""',
    '    StrCpy $2 "update"',
    "  ${EndIf}",
    "  ClearErrors",
    `  FileOpen $1 "$LOCALAPPDATA\\${WINDOWS_INSTALL_TIMING_FILE}" w`,
    "  ${IfNot} ${Errors}",
    `    FileWrite $1 '{"version":1,"kind":"$2","startedAt":"$scientInstallStartedAt","endedAt":"$0"}'`,
    "    FileClose $1",
    "  ${EndIf}",
    "  ClearErrors",
    "  Pop $2",
    "  Pop $1",
    "  Pop $0",
    "!macroend",
    "!endif",
    "",
  ].join("\n");
}
// SCIENT-FORK:END
