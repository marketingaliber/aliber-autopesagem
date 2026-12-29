; Instalador simples do Aliber Autopesagem (NSIS puro, sem wine).
; Uso: makensis -DVERSAO=0.1.0 -DORIGEM=instalador/win-unpacked ferramentas/instalador.nsi
Unicode true
!include "MUI2.nsh"
Name "Aliber Autopesagem ${VERSAO}"
OutFile "..\instalador\AliberAutopesagem-Instalador-${VERSAO}.exe"
VIProductVersion "${VERSAO}.0"
VIAddVersionKey "ProductName" "Aliber Autopesagem"
VIAddVersionKey "ProductVersion" "${VERSAO}"
VIAddVersionKey "FileVersion" "${VERSAO}"
VIAddVersionKey "CompanyName" "Aliber Informatica / Sistemas"
VIAddVersionKey "FileDescription" "Instalador do Aliber Autopesagem"
InstallDir "$LOCALAPPDATA\Programs\Aliber Autopesagem"
RequestExecutionLevel user
SetCompressor /SOLID lzma
!define MUI_ICON "..\build\icon.ico"
!define MUI_UNICON "..\build\icon.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\AliberAutopesagem.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Abrir o Aliber Autopesagem"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "PortugueseBR"

; 0.3.8: atalhos e "Programas instalados" usam app\assets\icon.ico (o build\ não vai no pacote: antes o atalho
; apontava para um arquivo que não existia e o Windows mostrava o ícone do Electron)
Section "Instalar"
  ; fecha a versão aberta (configuração e fila ficam em %APPDATA%\Aliber Autopesagem e NUNCA são apagadas)
  nsExec::Exec 'taskkill /F /IM AliberAutopesagem.exe'
  Sleep 1500
  SetOutPath "$INSTDIR"
  File /r "..\${ORIGEM}\*.*"
  WriteUninstaller "$INSTDIR\Desinstalar.exe"
  CreateShortCut "$DESKTOP\Aliber Autopesagem.lnk" "$INSTDIR\AliberAutopesagem.exe" "" "$INSTDIR\resources\app\app\assets\icon.ico"
  CreateDirectory "$SMPROGRAMS\Aliber"
  CreateShortCut "$SMPROGRAMS\Aliber\Aliber Autopesagem.lnk" "$INSTDIR\AliberAutopesagem.exe" "" "$INSTDIR\resources\app\app\assets\icon.ico"
  ; abre junto com o Windows (o quiosque precisa estar sempre ligado)
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Aliber Autopesagem" '"$INSTDIR\AliberAutopesagem.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AliberAutopesagem" "DisplayName" "Aliber Autopesagem"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AliberAutopesagem" "DisplayVersion" "${VERSAO}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AliberAutopesagem" "Publisher" "Aliber Informática / Sistemas"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AliberAutopesagem" "DisplayIcon" "$INSTDIR\resources\app\app\assets\icon.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AliberAutopesagem" "UninstallString" '"$INSTDIR\Desinstalar.exe"'
  ; troca de versão pelo painel (modo silencioso /S): abre o programa de novo ao terminar
  IfSilent 0 +2
    Exec '"$INSTDIR\AliberAutopesagem.exe"'
SectionEnd

Section "Uninstall"
  nsExec::Exec 'taskkill /F /IM AliberAutopesagem.exe'
  Sleep 1000
  Delete "$DESKTOP\Aliber Autopesagem.lnk"
  Delete "$SMPROGRAMS\Aliber\Aliber Autopesagem.lnk"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Aliber Autopesagem"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AliberAutopesagem"
  RMDir /r "$INSTDIR"
SectionEnd
