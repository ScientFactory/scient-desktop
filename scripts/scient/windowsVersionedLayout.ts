// SCIENT-FORK:START — the Windows installer puts the app straight into its release folder,
// `$INSTDIR\releases\app-${VERSION}\`, and the stable launcher in front of it as `$INSTDIR\Scient.exe`.
// Shortcuts, taskbar pins and associations name only the launcher, and no other copy is made.

// Everything a release needs to start and to update itself. The packager refuses a build without them.
const requiredFiles = [
  "${APP_EXECUTABLE_FILENAME}",
  "resources\\app.asar",
  "resources\\server.asar",
  "resources\\app-update.yml",
  "resources\\windows-launcher\\scient-win-launcher.exe",
];

/**
 * NSIS for the installer and uninstaller. `scientReleaseOutDir` runs just before the template
 * unpacks the app (see `customInstallPhase` in installTiming.ts) and the template's own
 * `customFiles_*` hooks just after, before it writes the uninstaller and the shortcuts.
 */
export function renderWindowsVersionedLayoutMacros(): string {
  return [
    "!ifndef BUILD_UNINSTALLER",
    // The template unpacks into the output folder, with its own retries for files in use.
    "!macro scientReleaseOutDir",
    '  SetOutPath "$INSTDIR\\releases\\app-${VERSION}"',
    "!macroend",
    "",
    // Each step can be repeated. The order matters if the installer is killed: the launcher starts
    // a marked release even without a pointer, and the pointer says that the install is complete.
    "!macro scientActivateRelease",
    "  Push $0",
    "  Push $1",
    "  Push $2",
    // Also where the template writes the uninstaller next.
    "  SetOutPath $INSTDIR",
    "  StrCpy $2 0",
    "  ${Do}",
    "    IntOp $2 $2 + 1",
    "    StrCpy $1 1",
    ...requiredFiles.flatMap((file) => [
      `    \${IfNot} \${FileExists} "$INSTDIR\\releases\\app-\${VERSION}\\${file}"`,
      "      StrCpy $1 0",
      "    ${EndIf}",
    ]),
    // Recovery never picks a release without this mark, such as a partly written one.
    "    ${If} $1 <> 0",
    "      ClearErrors",
    '      FileOpen $0 "$INSTDIR\\releases\\app-${VERSION}\\.scient-activated" w',
    "      ${If} ${Errors}",
    "        StrCpy $1 0",
    "      ${Else}",
    '        FileWrite $0 "${VERSION}"',
    "        FileClose $0",
    "      ${EndIf}",
    "    ${EndIf}",
    // Win32 calls, because NSIS's Rename cannot replace a file. MOVEFILE_REPLACE_EXISTING = 1.
    "    ${If} $1 <> 0",
    '      System::Call \'kernel32::CopyFileW(w "$INSTDIR\\releases\\app-${VERSION}\\resources\\windows-launcher\\scient-win-launcher.exe", w "$INSTDIR\\${APP_EXECUTABLE_FILENAME}.launcher.tmp", i 0) i .r1\'',
    "    ${EndIf}",
    "    ${If} $1 <> 0",
    '      System::Call \'kernel32::MoveFileExW(w "$INSTDIR\\${APP_EXECUTABLE_FILENAME}.launcher.tmp", w "$INSTDIR\\${APP_EXECUTABLE_FILENAME}", i 1) i .r1\'',
    "    ${EndIf}",
    "    ${If} $1 <> 0",
    "      ClearErrors",
    '      FileOpen $0 "$INSTDIR\\current.json.tmp" w',
    "      ${If} ${Errors}",
    "        StrCpy $1 0",
    "      ${Else}",
    '        FileWrite $0 \'{"schemaVersion":1,"activeVersion":"${VERSION}","activatedAt":0,"launcherVersion":1,"uninstallRegistryKey":"${UNINSTALL_APP_KEY}","installScope":"$installMode"}\'',
    "        FileClose $0",
    '        System::Call \'kernel32::MoveFileExW(w "$INSTDIR\\current.json.tmp", w "$INSTDIR\\current.json", i 1) i .r1\'',
    "      ${EndIf}",
    "    ${EndIf}",
    "    ${If} $1 <> 0",
    "      ${ExitDo}",
    "    ${EndIf}",
    // Security software can hold a file that was just written.
    "    ${If} $2 >= 5",
    '      MessageBox MB_OK|MB_ICONEXCLAMATION "${PRODUCT_NAME} could not finish installing because another program is using its files. Run this installer again." /SD IDOK',
    "      SetErrorLevel 2",
    "      Quit",
    "    ${EndIf}",
    "    Sleep 1000",
    "  ${Loop}",
    // Electron points the Start Menu shortcut, and so a pin copied from it, at the running release's
    // own executable, which this install has just replaced. The template keeps existing shortcuts.
    ...["$newStartMenuLink", "$QUICKLAUNCH\\User Pinned\\TaskBar\\${SHORTCUT_NAME}.lnk"].flatMap(
      (link) => [
        `  \${If} \${FileExists} "${link}"`,
        `    CreateShortCut "${link}" "$appExe" "" "$appExe" 0 "" "" "\${APP_DESCRIPTION}"`,
        "  ${EndIf}",
      ],
    ),
    "  ClearErrors",
    "  Pop $2",
    "  Pop $1",
    "  Pop $0",
    "!macroend",
    ...["ia32", "x64", "arm64"].flatMap((arch) => [
      `!macro customFiles_${arch}`,
      "  !insertmacro scientActivateRelease",
      "!macroend",
    ]),
    "",
    // Pushes a file under the pushed folder that another program holds so that it cannot be moved,
    // or "". DELETE access with all sharing, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT.
    "!macro scientHeldFileFunction",
    "Function scientFindHeldFile",
    "  Exch $R0",
    "  Push $R1",
    "  Push $R2",
    "  Push $R3",
    "  Push $R4",
    '  StrCpy $R3 ""',
    '  FindFirst $R1 $R2 "$R0\\*.*"',
    '  ${DoWhile} $R2 != ""',
    '    ${If} $R2 != "."',
    '    ${AndIf} $R2 != ".."',
    '      ${If} ${FileExists} "$R0\\$R2\\*.*"',
    '        Push "$R0\\$R2"',
    "        Call scientFindHeldFile",
    "        Pop $R3",
    "      ${Else}",
    "        System::Call 'kernel32::CreateFileW(w \"$R0\\$R2\", i 0x00010000, i 7, p 0, i 3, i 0x00200000, p 0) p .R4'",
    "        ${If} $R4 = -1",
    '          StrCpy $R3 "$R0\\$R2"',
    "        ${Else}",
    "          System::Call 'kernel32::CloseHandle(p R4)'",
    "        ${EndIf}",
    "      ${EndIf}",
    "    ${EndIf}",
    '    ${If} $R3 != ""',
    "      ${ExitDo}",
    "    ${EndIf}",
    "    FindNext $R1 $R2",
    "  ${Loop}",
    "  FindClose $R1",
    "  StrCpy $R0 $R3",
    "  Pop $R4",
    "  Pop $R3",
    "  Pop $R2",
    "  Pop $R1",
    "  Exch $R0",
    "FunctionEnd",
    "!macroend",
    "",
    // Before the old version's uninstaller, which moves every file here. 0.6.46's deletes its
    // releases first, so one it cannot move would leave no app that starts, and after any failed
    // uninstall the template waits for an answer even in a silent update. Same tries and question
    // as the template's for an app that does not close.
    "!macro scientRequireFreeFiles",
    '  ${If} ${FileExists} "$INSTDIR\\${UNINSTALL_FILENAME}"',
    "    Push $0",
    "    Push $1",
    "    StrCpy $1 0",
    "    ${Do}",
    "      IntOp $1 $1 + 1",
    '      Push "$INSTDIR"',
    "      Call scientFindHeldFile",
    "      Pop $0",
    '      ${If} $0 == ""',
    "        ${ExitDo}",
    "      ${EndIf}",
    "      ${If} $1 >= 5",
    '      ${AndIf} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)$\\r$\\n$\\r$\\n$0" /SD IDCANCEL IDCANCEL`',
    "        SetErrorLevel 2",
    "        Quit",
    "      ${EndIf}",
    "      Sleep 1000",
    "    ${Loop}",
    "    ClearErrors",
    "    Pop $1",
    "    Pop $0",
    "  ${EndIf}",
    "!macroend",
    "!else",
    // Not the releases themselves: on an update the template moves all of `$INSTDIR` aside and puts
    // it back when a file is in use. An unfinished download is never put back into use, and its
    // longer paths could stop that move.
    "!macro scientVersionedLayoutUninstall",
    '  RMDir /r "$INSTDIR\\releases\\staging"',
    "!macroend",
    "!endif",
    "",
  ].join("\n");
}
// SCIENT-FORK:END
