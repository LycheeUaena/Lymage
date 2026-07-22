Unicode true
RequestExecutionLevel user

!ifndef STAGE_DIR
  !error "STAGE_DIR is required"
!endif
!ifndef OUTPUT_DIR
  !error "OUTPUT_DIR is required"
!endif
!ifndef APP_VERSION
  !define APP_VERSION "1.0.0"
!endif

Name "Lymage"
OutFile "${OUTPUT_DIR}\Lymage-Setup-${APP_VERSION}-win-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\Lymage"
InstallDirRegKey HKCU "Software\Lymage" "InstallDir"
SetCompressor /SOLID lzma

VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey /LANG=2052 "ProductName" "Lymage"
VIAddVersionKey /LANG=2052 "FileDescription" "Lymage private media library"
VIAddVersionKey /LANG=2052 "FileVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=2052 "ProductVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=2052 "LegalCopyright" "Copyright 2026 Lymage"

LicenseData "${STAGE_DIR}\LICENSE"
Page license
Page directory
Page instfiles

Section "Lymage" SEC_MAIN
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File /r "${STAGE_DIR}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\Lymage" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Lymage" "DisplayName" "Lymage"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Lymage" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Lymage" "Publisher" "Lymage"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Lymage" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Lymage" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Lymage" "NoRepair" 1
  CreateDirectory "$SMPROGRAMS\Lymage"
  CreateShortcut "$SMPROGRAMS\Lymage\Lymage.lnk" "$INSTDIR\Lymage.exe"
  CreateShortcut "$SMPROGRAMS\Lymage\Uninstall Lymage.lnk" "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\Lymage.lnk" "$INSTDIR\Lymage.exe"
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  ExecWait '$\"$INSTDIR\Lymage.exe$\" --quit'
  Sleep 1000
  Delete "$DESKTOP\Lymage.lnk"
  RMDir /r "$SMPROGRAMS\Lymage"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Lymage"
  DeleteRegKey HKCU "Software\Lymage"
SectionEnd
