; Snapleaf NSIS hooks for Tauri 2.
;
; The previous Electron installer used the same app id and installed into
; $PROGRAMFILES64\Snapleaf for this machine. Tauri's installer stores its
; install path under a different registry key, so detect the legacy uninstaller
; explicitly and remove it before copying the Tauri build over the same folder.
; Electron's user data lives in %APPDATA%\Snapleaf and is deliberately untouched.

!define LEGACY_UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\e9c29514-c4fa-5ad8-af7e-572bd70c8938"

; Stops Snapleaf without asking the user. Silent installers, Store validation
; runs and in-app updates cannot show a "close the app first" prompt, so kill
; every running Snapleaf process and wait for the executable handle to release
; before copying files over it.
!macro SnapleafStopRunningApp
  !define UniqueID ${__LINE__}
  StrCpy $R7 0
  snapleaf_stop_loop_${UniqueID}:
    nsis_tauri_utils::FindProcess "${MAINBINARYNAME}.exe"
    Pop $R0
    ${If} $R0 <> 0
      Goto snapleaf_stopped_${UniqueID}
    ${EndIf}
    DetailPrint "Closing running ${PRODUCTNAME} process..."
    nsExec::Exec 'taskkill /F /IM "${MAINBINARYNAME}.exe" /T'
    Pop $0
    Sleep 350
    IntOp $R7 $R7 + 1
    ${If} $R7 < 12
      Goto snapleaf_stop_loop_${UniqueID}
    ${EndIf}
  snapleaf_stopped_${UniqueID}:
  !undef UniqueID
!macroend

!macro NSIS_HOOK_PREINSTALL
  StrCpy $R9 ""
  ReadRegStr $R9 HKLM "${LEGACY_UNINSTALL_KEY}" "UninstallString"
  ${If} $R9 == ""
    ReadRegStr $R9 HKCU "${LEGACY_UNINSTALL_KEY}" "UninstallString"
  ${EndIf}
  ${If} $R9 != ""
    ;; SnapleafStopRunningApp already ended the running app before this hook.
    ExecWait '$R9 /S' $0
    ; The legacy uninstaller removes its own directory. Recreate the output
    ; path so the Tauri files can be copied into the same location.
    CreateDirectory "$INSTDIR"
    SetOutPath "$INSTDIR"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Electron-builder placed its Start Menu shortcut directly in Programs.
  ; Tauri uses a Snapleaf folder, so remove the old root shortcut explicitly.
  Delete "$SMPROGRAMS\Snapleaf.lnk"
  ; `_?=` keeps the legacy uninstaller alive during PREINSTALL so it can run
  ; from the install directory; remove it once the Tauri files are in place.
  Delete "$INSTDIR\Uninstall Snapleaf.exe"

  ; Give the AppUserModelID an explicit display name and icon so Start, search
  ; and taskbar pinning do not fall back to a generic identity.
  WriteRegStr SHELL_CONTEXT "Software\Classes\AppUserModelId\${BUNDLEID}" DisplayName "${PRODUCTNAME}"
  WriteRegStr SHELL_CONTEXT "Software\Classes\AppUserModelId\${BUNDLEID}" IconUri "$INSTDIR\${MAINBINARYNAME}.exe"

  ; Preserve an existing login item while pointing it at the new binary. The
  ; app rewrites this value on first launch, but doing it here helps a per-user
  ; legacy install whose old path was removed by the uninstaller.
  ReadRegStr $R8 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "tools.snapleaf.app"
  ${If} $R8 != ""
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "tools.snapleaf.app" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" --hidden"
  ${EndIf}

  ; The legacy app was uninstalled above. Clean up its key if its uninstaller
  ; could not run (for example when a policy blocked the child process).
  DeleteRegKey HKLM "${LEGACY_UNINSTALL_KEY}"
  DeleteRegKey HKCU "${LEGACY_UNINSTALL_KEY}"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey SHELL_CONTEXT "Software\Classes\AppUserModelId\${BUNDLEID}"
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "tools.snapleaf.app"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Snapleaf"
  ${EndIf}
  ; Tauri's default cleanup removes ${BUNDLEID}; Snapleaf's data lives under
  ; the product name used by Electron and by this build. Only remove it when
  ; the user explicitly selects "delete app data".
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    RMDir /r "$APPDATA\Snapleaf"
    RMDir /r "$LOCALAPPDATA\Snapleaf\WebView2"
  ${EndIf}
!macroend
