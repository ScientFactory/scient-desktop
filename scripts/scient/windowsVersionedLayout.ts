// SCIENT-FORK:START — NSIS migration macros for `$INSTDIR\releases\app-${VERSION}\` + `current.json`.
// Preserves shortcuts, taskbar pins, associations, protected ACLs, and clean uninstall.

export function renderWindowsVersionedLayoutMacros(): string {
  return [
    "!ifndef BUILD_UNINSTALLER",
    "!macro scientVersionedLayoutInstall",
    "  Push $0",
    "  Push $1",
    "  Push $2",
    // Only engage versioned layout when the stable launcher binary was packaged alongside the app.
    '  ${If} ${FileExists} "$INSTDIR\\resources\\windows-launcher\\scient-win-launcher.exe"',
    '    CreateDirectory "$INSTDIR\\releases"',
    '    CreateDirectory "$INSTDIR\\releases\\app-${VERSION}"',
    // Stage current Electron executable and runtime files into releases\app-${VERSION}\.
    '    CopyFiles /SILENT "$INSTDIR\\${APP_EXECUTABLE_FILENAME}" "$INSTDIR\\releases\\app-${VERSION}\\${APP_EXECUTABLE_FILENAME}"',
    '    CopyFiles /SILENT "$INSTDIR\\resources" "$INSTDIR\\releases\\app-${VERSION}\\resources"',
    '    CopyFiles /SILENT "$INSTDIR\\locales" "$INSTDIR\\releases\\app-${VERSION}\\locales"',
    '    CopyFiles /SILENT "$INSTDIR\\*.dll" "$INSTDIR\\releases\\app-${VERSION}"',
    '    CopyFiles /SILENT "$INSTDIR\\*.pak" "$INSTDIR\\releases\\app-${VERSION}"',
    '    CopyFiles /SILENT "$INSTDIR\\*.bin" "$INSTDIR\\releases\\app-${VERSION}"',
    '    CopyFiles /SILENT "$INSTDIR\\*.dat" "$INSTDIR\\releases\\app-${VERSION}"',
    '    CopyFiles /SILENT "$INSTDIR\\*.json" "$INSTDIR\\releases\\app-${VERSION}"',
    // Verify the versioned payload arrived intact before replacing top-level Scient.exe with the stable launcher.
    '    ${If} ${FileExists} "$INSTDIR\\releases\\app-${VERSION}\\${APP_EXECUTABLE_FILENAME}"',
    '    ${AndIf} ${FileExists} "$INSTDIR\\releases\\app-${VERSION}\\resources\\app.asar"',
    '      CopyFiles /SILENT "$INSTDIR\\resources\\windows-launcher\\scient-win-launcher.exe" "$INSTDIR\\${APP_EXECUTABLE_FILENAME}.launcher.tmp"',
    '      ${If} ${FileExists} "$INSTDIR\\${APP_EXECUTABLE_FILENAME}.launcher.tmp"',
    '        Delete "$INSTDIR\\${APP_EXECUTABLE_FILENAME}"',
    '        Rename "$INSTDIR\\${APP_EXECUTABLE_FILENAME}.launcher.tmp" "$INSTDIR\\${APP_EXECUTABLE_FILENAME}"',
    // Write current.json atomically so the stable launcher resolves releases\app-${VERSION}\Scient.exe.
    "        ClearErrors",
    '        FileOpen $0 "$INSTDIR\\current.json.tmp" w',
    "        ${IfNot} ${Errors}",
    '          FileWrite $0 \'{"schemaVersion":1,"activeVersion":"${VERSION}","activatedAt":0,"launcherVersion":1}\'',
    "          FileClose $0",
    '          Delete "$INSTDIR\\current.json"',
    '          Rename "$INSTDIR\\current.json.tmp" "$INSTDIR\\current.json"',
    "        ${EndIf}",
    "      ${EndIf}",
    "    ${EndIf}",
    "  ${EndIf}",
    "  Pop $2",
    "  Pop $1",
    "  Pop $0",
    "!macroend",
    "!else",
    "!macro scientVersionedLayoutUninstall",
    '  RMDir /r "$INSTDIR\\releases"',
    '  Delete "$INSTDIR\\current.json"',
    '  Delete "$INSTDIR\\current.json.tmp"',
    "!macroend",
    "!endif",
    "",
  ].join("\n");
}
// SCIENT-FORK:END
