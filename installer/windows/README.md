# Orna Installer for Windows

Windows 10/11 x64, no administrator privileges or separate .NET runtime required.
The installer and installed companion are the same self-contained executable,
with independent native version `version.txt`. It downloads the shared signed
extension ZIP, validates Ed25519, size, SHA-256 and the pinned extension key,
then stages and swaps the extension at
`%LOCALAPPDATA%\SwordLab\Orna\Extension`. There is one payload for Chrome
and Edge. The executable is installed at
`%LOCALAPPDATA%\SwordLab\Orna\Orna.exe` with a Start menu shortcut and a
per-user Windows uninstall entry.

Open the installer, click Install Orna, open the desired browser's Extensions
page, turn on Developer mode, select Load unpacked and select the managed
Extension folder. Browser UI interaction is intentional: Orna does not change
browser preferences, bypass enterprise restrictions or silently install.
Explicitly select Open Orna to launch the companion; closing the installer
does not launch it. The companion checks signed releases, repairs the extension,
and uninstalls the app. The managed extension directory is retained by default;
browser profile data and cloud records are not touched. Browser removal may
delete browser-local reading records.

The HKCU native messaging manifest permits only the fixed Orna extension ID.
The same executable switches to a headless, bounded stdio protocol before any
WinForms initialization when Chromium supplies that origin. Activation reports
contain only browser, random profile ID, version and time; last verified is
not proof that the browser is currently running. The native host uses the
same protocol as macOS. Extension activation is retried by the extension,
not forced by editing browser preferences.

Native updates are separately signed as `windows-installer`, and downloaded
to a temporary executable which waits for the companion to exit before
replacing it. The initial release is unsigned by Authenticode; Windows
SmartScreen may warn. The update feeds are cryptographically signed, which
is independent from Windows application signing. Temporary update/uninstall
executables can remain in the user temp directory until Windows cleans it.

## Build and verification

On Windows with .NET 8 SDK:

    pwsh -File installer/windows/build.ps1 -Output ./release

The build runs the native self-tests, including signature, wrong release kind,
traversal rejection, failed-swap rollback, stable manifest identity and the
activation protocol. GitHub Actions runs the Windows native build and
publishes immutable R2 artifacts only after verification. Windows ARM64,
custom browser profiles, real-browser interactive installation validation
and Authenticode signing are not covered by this initial implementation.

Release artifacts use `Orna-Installer-Windows-<native-version>.exe`. The existing signed immutable updater URL and independent native version remain unchanged, so installed clients continue to work.
