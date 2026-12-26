!macro terminateLegacyServerArtifacts
  DetailPrint "Stopping AdvertisingScreenServer.exe if it is still running"
  nsExec::ExecToLog 'taskkill /F /IM AdvertisingScreenServer.exe /T'
  Pop $0

  DetailPrint "Removing stale AdvertisingScreenServer auto-start registry entry"
  nsExec::ExecToLog 'reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "AdvertisingScreenServer" /f'
  Pop $0

  Sleep 1500
!macroend

!macro ensureServerFirewallRules
  DetailPrint "Ensuring Windows Firewall rules for ScreenHub Server"
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="ScreenHub Server HTTP 3000"'
  Pop $0
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="ScreenHub Server HTTP 3000" dir=in action=allow protocol=TCP localport=3000'
  Pop $0
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="ScreenHub Server WS 3001"'
  Pop $0
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="ScreenHub Server WS 3001" dir=in action=allow protocol=TCP localport=3001'
  Pop $0
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="ScreenHub Server UDP 8888"'
  Pop $0
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="ScreenHub Server UDP 8888" dir=in action=allow protocol=UDP localport=8888'
  Pop $0
!macroend

!macro removeServerFirewallRules
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="ScreenHub Server HTTP 3000"'
  Pop $0
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="ScreenHub Server WS 3001"'
  Pop $0
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="ScreenHub Server UDP 8888"'
  Pop $0
!macroend

!macro customInit
  !insertmacro terminateLegacyServerArtifacts
!macroend

!macro customInstall
  !insertmacro ensureServerFirewallRules
!macroend

!macro customUnInstall
  !insertmacro terminateLegacyServerArtifacts
  !insertmacro removeServerFirewallRules
!macroend
