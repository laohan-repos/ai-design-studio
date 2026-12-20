; Private per-user release candidate. Keep the same paths and uninstall key as 1.0.0.
Unicode true
RequestExecutionLevel user
!include MUI2.nsh
!include x64.nsh
!include LogicLib.nsh
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Chutu"
!define MUI_ICON "chutu.ico"
!define MUI_UNICON "chutu.ico"
Name "出图 ${VERSION} · ${ARCH}"
OutFile "Chutu-setup.exe"
InstallDir "$LOCALAPPDATA\Programs\Chutu"
SetCompressor /SOLID lzma
SetCompressorDictSize 16
VIProductVersion "1.1.0.1"
VIAddVersionKey "ProductName" "出图"
VIAddVersionKey "FileDescription" "出图 ${VERSION} · Windows ${ARCH}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "出图"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"
Var stage
Var previous

Function .onInit
  !if "${ARCH}" == "arm64"
    ${IfNot} ${IsNativeARM64}
  !else
    ${IfNot} ${IsNativeAMD64}
  !endif
    MessageBox MB_OK|MB_ICONSTOP "此安装包仅适用于 Windows ${ARCH}。请下载与处理器匹配的版本。" /SD IDOK
    SetErrorLevel 1633
    Abort
  ${EndIf}
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Chutu"
  StrCpy $previous "$INSTDIR.before-m5"
FunctionEnd

; Only remove files that this installer shipped. Never delete the user profile.
!macro clearPayload
  !include "files.nsh"
  Delete "$INSTDIR\Uninstall Chutu.exe"
  RMDir "$INSTDIR"
!macroend

Section "Install"
  SetShellVarContext current
  IfFileExists "$INSTDIR\*.*" 0 stage
  IfFileExists "$INSTDIR\Chutu.exe" 0 blocked
  IfFileExists "$INSTDIR\resources\app\package.json" 0 blocked
  IfFileExists "$previous\*.*" blocked
  stage:
    CreateDirectory "$LOCALAPPDATA\Programs"
    ClearErrors
    GetTempFileName $stage "$LOCALAPPDATA\Programs"
    IfErrors blocked
    Delete "$stage"
    CreateDirectory "$stage"
    IfErrors blocked
    SetOutPath "$stage"
    File /r "payload\*.*"
    WriteUninstaller "$stage\Uninstall Chutu.exe"
    SetOutPath "$LOCALAPPDATA\Programs"
    IfErrors failed
    IfFileExists "$INSTDIR\*.*" 0 commit
    Rename "$INSTDIR" "$previous"
    IfErrors failed
  commit:
    Rename "$stage" "$INSTDIR"
    IfErrors rollback
    CreateShortcut "$SMPROGRAMS\出图.lnk" "$INSTDIR\Chutu.exe" "" "$INSTDIR\resources\chutu.ico"
    WriteRegStr HKCU "${KEY}" "DisplayName" "出图"
    WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
    WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\resources\chutu.ico"
    WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall Chutu.exe"'
    WriteRegStr HKCU "${KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall Chutu.exe" /S'
    Goto done
  rollback:
    IfFileExists "$previous\*.*" 0 failed
    Rename "$previous" "$INSTDIR"
  failed:
    StrCpy $INSTDIR "$stage"
    !insertmacro clearPayload
  blocked:
    MessageBox MB_OK|MB_ICONSTOP "无法安装。请先退出出图，检查磁盘空间和 Programs 中的 Chutu 及 Chutu.before-m5 目录。" /SD IDOK
    SetErrorLevel 1603
    Abort
  done:
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  ; Running a saved 1.1.0 installer backup must not remove a newer installation.
  ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
  StrCmp $INSTDIR $0 0 done
  Delete "$SMPROGRAMS\出图.lnk"
  DeleteRegKey HKCU "${KEY}"
  !insertmacro clearPayload
  done:
SectionEnd
