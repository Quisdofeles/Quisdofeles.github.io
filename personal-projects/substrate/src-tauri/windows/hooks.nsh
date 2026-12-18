; Installer hooks for Tauri's NSIS installer (tauri.conf.json → bundle.windows.nsis.installerHooks).

; The user doesn't want a desktop shortcut: remove the one the installer just made. Runs on
; every install, updates included. The Start menu shortcut stays.
!macro NSIS_HOOK_POSTINSTALL
  Delete "$DESKTOP\${PRODUCTNAME}.lnk"
!macroend
