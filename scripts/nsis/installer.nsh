; Latham Windows per-user NSIS uninstaller hooks.
; Cleans up HKCU native messaging host registrations on uninstall while
; preserving %APPDATA%\Latham and %LOCALAPPDATA%\Latham by default so user
; settings, DPAPI credentials, and downloaded voice models are never deleted
; silently.

!macro customUnInstall
  DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\com.latham.host"
  DeleteRegKey HKCU "Software\Chromium\NativeMessagingHosts\com.latham.host"
  DeleteRegKey HKCU "Software\Microsoft\Edge\NativeMessagingHosts\com.latham.host"
!macroend
