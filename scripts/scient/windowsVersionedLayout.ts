// SCIENT-FORK:START — NSIS migration macros for `$INSTDIR\releases\app-${VERSION}\` + `current.json`.
// Preserves shortcuts, taskbar pins, associations, protected ACLs, flat fallback, and clean uninstall.

export function renderWindowsVersionedLayoutMacros(): string {
  return [
    "!ifndef BUILD_UNINSTALLER",
    "!macro scientVersionedLayoutInstall",
    "  Push $0",
    "  Push $1",
    "  Push $2",
    "  Push $3",
    // Only engage versioned layout when the stable launcher binary was packaged alongside the app.
    '  ${If} ${FileExists} "$INSTDIR\\resources\\windows-launcher\\scient-win-launcher.exe"',
    '    CreateDirectory "$INSTDIR\\releases"',
    '    CreateDirectory "$INSTDIR\\releases\\app-${VERSION}"',
    // Copy the single Electron executable via Win32 CopyFileW (never CopyFiles to a file target).
    '    System::Call \'kernel32::CopyFileW(w "$INSTDIR\\${APP_EXECUTABLE_FILENAME}", w "$INSTDIR\\releases\\app-${VERSION}\\${APP_EXECUTABLE_FILENAME}", i 0) i .r1\'',
    "    ${If} $1 <> 0",
    // Copy directories and runtime wildcards into the existing release directory.
    '      CopyFiles /SILENT "$INSTDIR\\resources" "$INSTDIR\\releases\\app-${VERSION}"',
    '      CopyFiles /SILENT "$INSTDIR\\locales" "$INSTDIR\\releases\\app-${VERSION}"',
    '      CopyFiles /SILENT "$INSTDIR\\*.dll" "$INSTDIR\\releases\\app-${VERSION}"',
    '      CopyFiles /SILENT "$INSTDIR\\*.pak" "$INSTDIR\\releases\\app-${VERSION}"',
    '      CopyFiles /SILENT "$INSTDIR\\*.bin" "$INSTDIR\\releases\\app-${VERSION}"',
    '      CopyFiles /SILENT "$INSTDIR\\*.dat" "$INSTDIR\\releases\\app-${VERSION}"',
    '      CopyFiles /SILENT "$INSTDIR\\*.json" "$INSTDIR\\releases\\app-${VERSION}"',
    // Verify complete versioned payload arrived intact (including server.asar when present) before
    // replacing top-level Scient.exe with the stable launcher. If anything is missing, leave the
    // flat Electron installation untouched as a safe fallback.
    "      StrCpy $2 1",
    '      ${If} ${FileExists} "$INSTDIR\\resources\\server.asar"',
    '        ${IfNot} ${FileExists} "$INSTDIR\\releases\\app-${VERSION}\\resources\\server.asar"',
    "          StrCpy $2 0",
    "        ${EndIf}",
    "      ${EndIf}",
    "      ${If} $2 = 1",
    '      ${AndIf} ${FileExists} "$INSTDIR\\releases\\app-${VERSION}\\${APP_EXECUTABLE_FILENAME}"',
    '      ${AndIf} ${FileExists} "$INSTDIR\\releases\\app-${VERSION}\\resources\\app.asar"',
    '      ${AndIf} ${FileExists} "$INSTDIR\\releases\\app-${VERSION}\\resources\\app-update.yml"',
    // Mark this versioned release directory as committed so recovery never picks uncommitted stages.
    "        ClearErrors",
    '        FileOpen $0 "$INSTDIR\\releases\\app-${VERSION}\\.scient-activated" w',
    "        ${IfNot} ${Errors}",
    '          FileWrite $0 "${VERSION}"',
    "          FileClose $0",
    "        ${EndIf}",
    // Stage the stable launcher to a temp sibling via CopyFileW before atomic MoveFileExW replace.
    '        System::Call \'kernel32::CopyFileW(w "$INSTDIR\\resources\\windows-launcher\\scient-win-launcher.exe", w "$INSTDIR\\${APP_EXECUTABLE_FILENAME}.launcher.tmp", i 0) i .r1\'',
    "        ${If} $1 <> 0",
    // Write current.json.tmp with Uninstall registry key & install scope metadata first.
    "          ClearErrors",
    '          FileOpen $0 "$INSTDIR\\current.json.tmp" w',
    "          ${IfNot} ${Errors}",
    '            FileWrite $0 \'{"schemaVersion":1,"activeVersion":"${VERSION}","activatedAt":0,"launcherVersion":1,"uninstallRegistryKey":"${UNINSTALL_APP_KEY}","installScope":"$installMode"}\'',
    "            FileClose $0",
    // Atomically replace current.json with MOVEFILE_REPLACE_EXISTING (1) — never Delete-then-Rename.
    '            System::Call \'kernel32::MoveFileExW(w "$INSTDIR\\current.json.tmp", w "$INSTDIR\\current.json", i 1) i .r3\'',
    "            ${If} $3 <> 0",
    // Atomically replace top-level Scient.exe with MOVEFILE_REPLACE_EXISTING (1) so Scient.exe is never absent.
    '              System::Call \'kernel32::MoveFileExW(w "$INSTDIR\\${APP_EXECUTABLE_FILENAME}.launcher.tmp", w "$INSTDIR\\${APP_EXECUTABLE_FILENAME}", i 1) i .r1\'',
    "              ${If} $1 = 0",
    // Launcher swap failed (e.g. file locked): keep existing flat Scient.exe intact and clean up temp/pointer.
    '                Delete "$INSTDIR\\${APP_EXECUTABLE_FILENAME}.launcher.tmp"',
    '                Delete "$INSTDIR\\current.json"',
    "              ${EndIf}",
    "            ${Else}",
    '              Delete "$INSTDIR\\current.json.tmp"',
    '              Delete "$INSTDIR\\${APP_EXECUTABLE_FILENAME}.launcher.tmp"',
    "            ${EndIf}",
    "          ${Else}",
    '            Delete "$INSTDIR\\${APP_EXECUTABLE_FILENAME}.launcher.tmp"',
    "          ${EndIf}",
    "        ${EndIf}",
    "      ${EndIf}",
    "    ${EndIf}",
    "  ${EndIf}",
    "  Pop $3",
    "  Pop $2",
    "  Pop $1",
    "  Pop $0",
    "!macroend",
    "!else",
    "!macro scientVersionedLayoutUninstall",
    '  RMDir /r "$INSTDIR\\releases"',
    '  Delete "$INSTDIR\\current.json"',
    '  Delete "$INSTDIR\\current.json.bak"',
    '  Delete "$INSTDIR\\current.json.tmp"',
    '  Delete "$INSTDIR\\${APP_EXECUTABLE_FILENAME}.launcher.tmp"',
    "!macroend",
    "!endif",
    "",
  ].join("\n");
}
// SCIENT-FORK:END
