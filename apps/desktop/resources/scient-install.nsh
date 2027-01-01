; SCIENT-FORK:START — Install beside the running release. Never invoke the old
; uninstaller on update. In particular, 0.6.46 deletes the only launchable
; release before it learns that a file is in use.

; Delete the ownership marker last. A reader or an interruption may
; leave a partial extraction which the next attempt must be able to remove.
!macro scientClearStaging
  ${If} ${FileExists} "$INSTDIR\.scient-installing\.scient-installing"
    FindFirst $0 $1 "$INSTDIR\.scient-installing\stage-*"
    ${DoWhile} $1 != ""
      RMDir /r "$INSTDIR\.scient-installing\$1"
      FindNext $0 $1
    ${Loop}
    FindClose $0
    ${IfNot} ${FileExists} "$INSTDIR\.scient-installing\stage-*"
      Delete "$INSTDIR\.scient-installing\.scient-installing"
    ${EndIf}
  ${EndIf}
  RMDir "$INSTDIR\.scient-installing"
!macroend

!macro scientCleanLegacyStaging
  InitPluginsDir
  File "/oname=$PLUGINSDIR\scient-install-helper.exe" "${BUILD_RESOURCES_DIR}\windows-launcher\scient-win-launcher.exe"
  ${If} ${FileExists} "$INSTDIR\releases\staging\*.*"
    nsExec::Exec /TIMEOUT=60000 '"$PLUGINSDIR\scient-install-helper.exe" "--clean-staging=$INSTDIR"'
    Pop $0
  ${EndIf}
!macroend

!ifndef BUILD_UNINSTALLER
Var /GLOBAL scientLegacy
Var /GLOBAL scientKeepRelease

!macro scientReplace FROM TO
  StrCpy $1 5
  ${Do}
    ; MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH. Never delete first.
    System::Call 'kernel32::MoveFileExW(w "${FROM}", w "${TO}", i 9) i .r0'
    ${If} $0 <> 0
      ${ExitDo}
    ${EndIf}
    IntOp $1 $1 - 1
    StrCmp $1 0 scientInstallFailed
    Sleep 500
  ${Loop}
!macroend

!macro customExtractPackage ARCHIVE
  ; Remember ownership before the template writes InstallLocation. Keep
  ; the cleanup record through a reboot or a lock on an old loose file.
  ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $0 == $INSTDIR
  ${AndIf} ${FileExists} "$INSTDIR\${UNINSTALL_FILENAME}"
  ${AndIf} ${FileExists} "$INSTDIR\resources\app.asar"
  ${AndIf} ${FileExists} "$INSTDIR\resources\app-update.yml"
    StrCpy $scientLegacy 1
  ${EndIf}
  ; Use the same pinned extractor as the app. The NSIS plugin does not
  ; report a failed extraction and its last-resort copy ignores errors.
  SetOutPath "$PLUGINSDIR"
  !insertmacro scientCleanLegacyStaging
  File "${BUILD_RESOURCES_DIR}\windows-launcher\7z.exe"
  File "${BUILD_RESOURCES_DIR}\windows-launcher\7z.dll"
  StrCpy $2 "$INSTDIR\.scient-installing"
  StrCpy $3 "$INSTDIR\app-${VERSION}"
  StrCpy $4 "$INSTDIR\.scient-repair-${VERSION}"
  !insertmacro scientClearStaging
  System::Call 'kernel32::CreateDirectoryW(w r2, p 0) i .r0'
  StrCmp $0 0 scientInstallFailed
  ClearErrors
  FileOpen $0 "$2\.scient-installing" w
  IfErrors scientInstallFailed
  FileClose $0
  ; A killed installer can leave 7-Zip running. Its old output path must
  ; never be the next installer's payload, even on an immediate retry.
  ${GetFileName} "$PLUGINSDIR" $0
  StrCpy $2 "$2\stage-$0"
  ; nsExec resets its inactivity timeout when 7-Zip reports progress.
  nsExec::Exec /TIMEOUT=240000 '"$PLUGINSDIR\7z.exe" x -y -bsp1 -o"$2" "${ARCHIVE}"'
  Pop $0
  StrCmp $0 0 +2
    Goto scientInstallFailed
  !insertmacro customInstallPhase decompress

  ; Both files are prepared on the destination volume. A short write,
  ; including a disk filling up after extraction, must stop here.
  ClearErrors
  FileOpen $0 "$2\.scient-activated" w
  IfErrors scientInstallFailed
  FileWrite $0 "${VERSION}"
  FileClose $0
  IfErrors scientInstallFailed
  FileOpen $0 "$2\current.json" w
  IfErrors scientInstallFailed
  FileWrite $0 '{"schemaVersion":1,"activeVersion":"${VERSION}","activatedAt":0,"launcherVersion":1,"uninstallRegistryKey":"${UNINSTALL_APP_KEY}","installScope":"$installMode"}'
  FileClose $0
  IfErrors scientInstallFailed
  System::Call 'kernel32::CopyFileW(w "$2\resources\windows-launcher\scient-win-launcher.exe", w "$2\launcher.exe", i 1) i .r0'
  StrCmp $0 0 scientInstallFailed

  ${If} $scientLegacy == 1
    FileOpen $0 "$INSTDIR\.scient-legacy" w
    IfErrors scientInstallFailed
    FileClose $0
  ${EndIf}

  ; A repair can have the same version. The launcher also recognizes the
  ; old directory under its temporary name between these two renames.
  ${If} ${FileExists} "$3\*.*"
    System::Call 'kernel32::GetFileAttributesW(w r3) i .r0'
    IntOp $0 $0 & 0x400
    StrCmp $0 0 +2
      Goto scientInstallFailed
    ${If} ${FileExists} "$3\.scient-activated"
      !insertmacro scientRetire "$4"
      ClearErrors
      Rename "$3" "$4"
    ${Else}
      ; Supersede a prepared release without making it a launchable backup.
      IfFileExists "$3\stage-receipt.json" +1 scientInstallFailed
      IfFileExists "$3\Scient.exe" +1 scientInstallFailed
      IfFileExists "$3\resources\app.asar" +1 scientInstallFailed
      ClearErrors
      Rename "$3" "$INSTDIR\.scient-installing\stage-prepared"
    ${EndIf}
    IfErrors scientInstallFailed
  ${EndIf}
  ClearErrors
  Rename "$2" "$3"
  IfErrors scientInstallFailed
  !insertmacro scientClearStaging

  ; A flat app stays intact up to this rename. From then on the new
  ; launcher can recover the marked directory even without current.json.
  !insertmacro scientReplace "$3\launcher.exe" "$appExe"
  !insertmacro scientReplace "$3\current.json" "$INSTDIR\current.json"
  !insertmacro customInstallPhase payloadCopy
  ; The template writes its signed uninstaller relative to OUTDIR.
  SetOutPath "$3"
  Goto scientInstalled

  scientInstallFailed:
    ; Return the staging space even when extraction filled the volume.
    !insertmacro scientClearStaging
    ${If} ${isUpdated}
      ; The old app defers to a live install session. Release it first.
      nsExec::Exec /TIMEOUT=15000 '"$PLUGINSDIR\scient-install-helper.exe" "--failed-update=${VERSION}"'
      Pop $0
      ${If} ${isForceRun}
      ${AndIf} ${FileExists} "$appExe"
        ${StdUtils.ExecShellAsUser} $0 "$appExe" "open" ""
      ${EndIf}
    ${EndIf}
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(decompressionFailed)" /SD IDOK
    SetErrorLevel 2
    Quit
  scientInstalled:
!macroend

; Electron 44 on 0.6.46 wrote a disposable path into the user's Start
; menu. A pin is a copy and may be renamed or already dangling. Read
; the raw target without asking Windows to search for the missing file.
!include "Win\COM.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
; $2 is the path, $3 the IShellLink and $4 its IPersistFile.
Function scientRepairLink
  ${IShellLink::GetPath} $3 '(.r6,${NSIS_MAX_STRLEN},0,4).r5'
  StrCmp $5 0 +2
    Return
  ; Electron records the release as the working directory even when the
  ; target is the launcher. A pin copies both fields.
  ${If} $6 == "$INSTDIR\${PRODUCT_FILENAME}.exe"
    ${IShellLink::GetWorkingDirectory} $3 '(.r7,${NSIS_MAX_STRLEN}).r5'
    StrCmp $5 0 +2
      Return
  ${Else}
    ${GetParent} "$6" $7
    StrCmp $6 "$7\${PRODUCT_FILENAME}.exe" +2
      Return
  ${EndIf}
  ${GetFileName} "$7" $8
  StrCpy $8 $8 4
  StrCmp $8 "app-" +2
    Return
  ${GetParent} "$7" $8
  ${If} $8 != "$INSTDIR\releases"
    StrCmp $8 "$INSTDIR" +2
      Return
    IfFileExists "$7\.scient-activated" +2
      Return
  ${EndIf}
  ${If} $6 != "$INSTDIR\${PRODUCT_FILENAME}.exe"
    ${IShellLink::SetPath} $3 '("$INSTDIR\${PRODUCT_FILENAME}.exe")'
    ${IShellLink::SetIconLocation} $3 '("$INSTDIR\${PRODUCT_FILENAME}.exe",0)'
  ${EndIf}
  ${IShellLink::SetWorkingDirectory} $3 '("$INSTDIR")'
  ${IPersistFile::Save} $4 '(r2,1).r5'
  ; Do not retire the target under a shortcut Windows would not let us save.
  ${If} $5 <> 0
    ${If} $scientKeepRelease == ""
      StrCpy $scientKeepRelease "$7"
    ${ElseIf} $scientKeepRelease != "$7"
      StrCpy $scientKeepRelease "*"
    ${EndIf}
  ${EndIf}
FunctionEnd

!macro scientRepairLinks FOLDER
  FindFirst $0 $1 "${FOLDER}\*.lnk"
  ${DoWhile} $1 != ""
    StrCpy $2 "${FOLDER}\$1"
    !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r3 ""
    ${If} $3 P<> 0
      ${IUnknown::QueryInterface} $3 '("${IID_IPersistFile}",.r4)'
      ${If} $4 P<> 0
        ${IPersistFile::Load} $4 '(r2,0).r5'
        ${If} $5 = 0
          Call scientRepairLink
        ${Else}
          ; Defer retirement for an unreadable pin, not for malformed links.
          ClearErrors
          FileOpen $5 "$2" r
          ${If} ${Errors}
            StrCpy $scientKeepRelease "*"
          ${Else}
            FileClose $5
          ${EndIf}
        ${EndIf}
        ${IUnknown::Release} $4 ""
      ${EndIf}
      ${IUnknown::Release} $3 ""
    ${EndIf}
    FindNext $0 $1
  ${Loop}
  FindClose $0
!macroend

!macro scientVersionedLayoutInstall
  SetOutPath "$INSTDIR"
  !insertmacro scientReplace "$INSTDIR\app-${VERSION}\${UNINSTALL_FILENAME}" "$INSTDIR\${UNINSTALL_FILENAME}"
  ; Reopen through the launcher, independently of shell shortcut state.
  StrCpy $launchLink "$appExe"
  ; 0.6.46 registered its disposable path for browser sign-in. Migrate
  ; only that registration, including for a silent install without launch.
  ReadRegStr $0 HKCU "Software\Classes\scient\shell\open\command" ""
  ${GetParent} "$0" $1
  ${GetParent} "$1" $2
  ${GetFileName} "$1" $3
  StrCpy $3 $3 4
  ${If} $2 == '"$INSTDIR\releases'
  ${AndIf} $3 == "app-"
  ${AndIf} $0 == '$1\${APP_EXECUTABLE_FILENAME}" "%1"'
    WriteRegStr HKCU "Software\Classes\scient\shell\open\command" "" '"$appExe" "%1"'
  ${EndIf}
  !insertmacro scientRepairLinks "$SMPROGRAMS"
  !insertmacro scientRepairLinks "$DESKTOP"
  !insertmacro scientRepairLinks "$QUICKLAUNCH\User Pinned\TaskBar"
  Delete "$INSTDIR\current.json.bak"
  !insertmacro scientRemoveObsolete
!macroend
!endif

; 0.6.21 through 0.6.46 left Electron's files loose at the root.
; Explicit names only. A shared install folder can have unrelated files.
!macro scientRemoveLegacy
  ${If} ${FileExists} "$INSTDIR\.scient-legacy"
    Delete "$INSTDIR\LICENSE.electron.txt"
    Delete "$INSTDIR\LICENSES.chromium.html"
    Delete "$INSTDIR\chrome_100_percent.pak"
    Delete "$INSTDIR\chrome_200_percent.pak"
    Delete "$INSTDIR\d3dcompiler_47.dll"
    Delete "$INSTDIR\dxcompiler.dll"
    Delete "$INSTDIR\dxil.dll"
    Delete "$INSTDIR\ffmpeg.dll"
    Delete "$INSTDIR\icudtl.dat"
    Delete "$INSTDIR\resources.pak"
    Delete "$INSTDIR\snapshot_blob.bin"
    Delete "$INSTDIR\v8_context_snapshot.bin"
    Delete "$INSTDIR\vk_swiftshader.dll"
    Delete "$INSTDIR\vk_swiftshader_icd.json"
    Delete "$INSTDIR\vulkan-1.dll"
    RMDir /r "$INSTDIR\locales"
    RMDir /r "$INSTDIR\resources"
    ${IfNot} ${FileExists} "$INSTDIR\resources\*.*"
    ${AndIfNot} ${FileExists} "$INSTDIR\locales\*.*"
      Delete "$INSTDIR\.scient-legacy"
    ${EndIf}
  ${EndIf}
!macroend

; Rename first so a reader blocking deletion cannot leave a partially
; deleted release eligible for launcher recovery. The next repair or
; uninstall removes any residue with the release that owns it.
!macro scientRetire FOLDER
  ${If} ${FileExists} "${FOLDER}\.scient-activated"
    !ifdef BUILD_UNINSTALLER
      RMDir /r "${FOLDER}"
    !else
      ${If} $scientKeepRelease != "*"
      ${AndIf} $scientKeepRelease != "${FOLDER}"
        ClearErrors
        Rename "${FOLDER}" "$INSTDIR\app-${VERSION}\.retired"
        ${IfNot} ${Errors}
          RMDir /r "$INSTDIR\app-${VERSION}\.retired"
        ${EndIf}
      ${EndIf}
    !endif
  ${EndIf}
!macroend

!macro scientRemoveObsolete
  !insertmacro scientRemoveLegacy
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\releases") i .r0'
  IntOp $0 $0 & 0x400
  ${If} $0 = 0
    FindFirst $0 $1 "$INSTDIR\releases\app-*"
    ${DoWhile} $1 != ""
      !insertmacro scientRetire "$INSTDIR\releases\$1"
      FindNext $0 $1
    ${Loop}
    FindClose $0
    RMDir "$INSTDIR\releases"
  ${EndIf}
  FindFirst $0 $1 "$INSTDIR\app-*"
  ${DoWhile} $1 != ""
    ${If} $1 != "app-${VERSION}"
      !insertmacro scientRetire "$INSTDIR\$1"
    ${EndIf}
    FindNext $0 $1
  ${Loop}
  FindClose $0
  FindFirst $0 $1 "$INSTDIR\.scient-repair-*"
  ${DoWhile} $1 != ""
    !insertmacro scientRetire "$INSTDIR\$1"
    FindNext $0 $1
  ${Loop}
  FindClose $0
  ClearErrors
!macroend

!ifdef BUILD_UNINSTALLER
; A shared destination may contain files we have never installed.
!macro customRemoveFiles
  SetOutPath "$TEMP"
  !insertmacro scientCleanLegacyStaging
  ReadRegStr $0 HKCU "Software\Classes\scient\shell\open\command" ""
  ${If} $0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
    DeleteRegKey HKCU "Software\Classes\scient"
  ${EndIf}
  !insertmacro scientRemoveObsolete
  ${If} ${FileExists} "$INSTDIR\app-${VERSION}\.scient-activated"
    RMDir /r "$INSTDIR\app-${VERSION}"
  ${EndIf}
  !insertmacro scientClearStaging
  Delete "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  Delete "$INSTDIR\${UNINSTALL_FILENAME}"
  Delete "$INSTDIR\current.json"
  Delete "$INSTDIR\current.json.bak"
  RMDir "$INSTDIR"
!macroend
!endif
; SCIENT-FORK:END
