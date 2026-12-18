; Custom NSIS hooks for Legwan installer
; Ensures user-space installation so Windows never requests elevation,
; preventing the UAC restart loop that causes the installer to open/close
; multiple times before the actual installation begins.

!macro customInstallDir
  ; Force install to user AppData\Local\Programs - always writable without elevation
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Legwan"
!macroend

!macro customInit
  ; Ensure per-user shell context so shortcuts go to the current user only
  SetShellVarContext current
!macroend
