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

The Windows-native UI follows the macOS installer and companion action layout:
Install / Update / Repair / Open Orna (based on installed files and version),
then one multi-browser setup wizard for initial or repaired installation.
Select one or more installed browsers. Each selected browser advances through
Developer mode, Install Orna extension and Verify installation automatically
based on read-only standard Chromium preferences and a matching native ACK.
The Developer mode step uses the same illustrated instructions as macOS:
Chrome top-right corner, Edge left sidebar. The user enables the switch; the
installer detects the change automatically.
The installer floats alongside the browser and opens its Extensions page once
when the drag step becomes active. Drag the actual managed folder from the
purple guide into the real browser window. The collapsed Load unpacked fallback
offers Copy folder path and Show in Explorer. Open Orna requires every selected
browser to be verified; Set up later explicitly opens the companion without
marking unfinished browsers ready. Closing the wizard does not open the app.

The companion automatically checks for updates when opened, then offers Update
now only when a newer release is available. The compact window groups Software
Update, Browsers (Manage / Set up / Activate), and collapsed Advanced (Uninstall).
It waits for running browser activation after replacement and distinguishes
closed-browser next-launch activation. Retry activation resets the bounded
extension-side reload budget. Uninstall defaults to Cancel and retains the
extension files unless explicitly selected; browser and cloud data are untouched.
No browser preferences are modified or enterprise restrictions bypassed.
Custom browser user-data directories are not supported.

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
activation protocol, browser registration and setup transitions. It also opens native Windows forms with injected browser observations to verify explicit finish/later and collapsed Advanced, and uploads UI snapshots in CI. GitHub Actions runs the Windows native build and
publishes immutable R2 artifacts only after verification. Windows ARM64,
custom browser profiles, real-browser interactive installation validation
and Authenticode signing are not covered by this initial implementation.

Release artifacts use `Orna-Installer-Windows-<native-version>.exe`. The existing signed immutable updater URL and independent native version remain unchanged, so installed clients continue to work.

An existing or updated native application is not proof of browser setup: if
a detected browser is not verified, reopening the installer offers the setup
wizard instead of opening the companion directly. Finish rechecks selected
browsers. The shared approved setup illustrations are maintained under
`installer/macos/assets/setup/` and packaged into both platforms.
See [desktop acceptance](../../docs/installer-desktop-acceptance.md) for the
real-browser verification checklist; fixture-based native UI tests alone do
not establish drag-and-drop compatibility.
