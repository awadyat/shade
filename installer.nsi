; Shade — one-click installer for Windows (per-user, no admin needed)
Unicode true
SetCompressor /SOLID lzma
!define APP "Shade"
!ifndef VERSION
  !define VERSION "1.3.0"
!endif
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Shade"

Name "${APP}"
Caption "Install ${APP}"
OutFile "dist\Shade-Setup-${VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\Shade"
RequestExecutionLevel user
Icon "icon.ico"
UninstallIcon "icon.ico"
BrandingText "Shade ${VERSION}"
ShowInstDetails nevershow
ShowUninstDetails nevershow
AutoCloseWindow true
XPStyle on
ManifestDPIAware true

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Shade"
VIAddVersionKey "FileDescription" "Shade installer"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "CompanyName" "Shade"
VIAddVersionKey "LegalCopyright" ""

Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Section "Install"
  ; close a running Shade so its files can be replaced
  nsExec::Exec 'taskkill /F /IM Shade.exe'
  Sleep 600
  SetOutPath "$INSTDIR"
  File /r "dist\win-unpacked\*.*"
  WriteUninstaller "$INSTDIR\Uninstall Shade.exe"

  CreateShortCut "$DESKTOP\Shade.lnk" "$INSTDIR\Shade.exe" "" "$INSTDIR\Shade.exe" 0
  CreateShortCut "$SMPROGRAMS\Shade.lnk" "$INSTDIR\Shade.exe" "" "$INSTDIR\Shade.exe" 0

  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "Shade"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "Shade"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\Shade.exe"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall Shade.exe"'
  WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall Shade.exe" /S'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" 260000

  ; start Shade right away (as the normal user, not elevated)
  Exec '"$INSTDIR\Shade.exe"'
SectionEnd

Section "Uninstall"
  nsExec::Exec 'taskkill /F /IM Shade.exe'
  Sleep 600
  Delete "$DESKTOP\Shade.lnk"
  Delete "$SMPROGRAMS\Shade.lnk"
  ; stop starting with Windows
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Shade"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.shade.screen"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.Shade"
  DeleteRegKey HKCU "${UNINST_KEY}"
  RMDir /r "$INSTDIR"
  RMDir /r "$APPDATA\Shade"
SectionEnd
