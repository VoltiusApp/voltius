!macro NSIS_HOOK_POSTINSTALL
  nsExec::Exec '"$INSTDIR\voltius-cli.exe" __path add "$INSTDIR"'
  Pop $0
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  nsExec::Exec '"$INSTDIR\voltius-cli.exe" __path remove "$INSTDIR"'
  Pop $0
  ; ssh:// links (Settings > Hosts): give the handler back to what Voltius replaced, or drop
  ; ours, so links don't point at a removed exe. Another program's handler is left alone.
  ${If} $UpdateMode <> 1
    ReadRegStr $1 HKCU "Software\Classes\ssh\shell\open\command" ""
    ${If} $1 == '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
      ReadRegStr $2 HKCU "Software\Classes\ssh\shell\open\command" "VoltiusPreviousCommand"
      ${If} $2 != ""
        WriteRegStr HKCU "Software\Classes\ssh\shell\open\command" "" $2
        DeleteRegValue HKCU "Software\Classes\ssh\shell\open\command" "VoltiusPreviousCommand"
      ${Else}
        DeleteRegKey HKCU "Software\Classes\ssh"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

; Tauri's MSI takes this value as its install folder, so a later MSI would land in the old per-user folder.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue SHCTX "${MANUPRODUCTKEY}" ""
    DeleteRegKey /ifempty SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"
  ${EndIf}
!macroend
