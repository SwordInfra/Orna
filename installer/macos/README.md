# Orna Installer for macOS

> Transitional documentation: the old bundled DMG production workflow is retired in #68. The native preview remains until the replacement online installer is ready. Legacy client upgrade compatibility is not required.

Orna.app supports macOS 12+ (Intel and Apple silicon). Open the DMG and
launch Orna Installer.app. The installer has its own bundle ID and executable;
the companion does not execute installation logic. Choose Install if the
companion is missing (even when the legacy extension exists), Update only if
an older companion exists, Open Orna if the same or a newer version exists,
or Repair if the same version has missing/outdated extension files.
Install/Update/Repair display progress and completion in the same window.
Open Orna explicitly launches the installed application; Done closes the installer.
A hidden root companion copy maintains compatibility with 0.0.4's updater. The companion is copied to /Applications/Orna.app, or
~/Applications/Orna.app if the shared Applications directory is not writable.
The extension remains at ~/Library/Application Support/SwordLab/Orna/Extension.

On first installation, the installer automatically opens the browser setup panel.
Choose Chrome or Edge to open its Extensions page. Enable Developer mode and drag the extension folder onto the page, or
use Load unpacked and paste its path. Click Done after adding Orna. Closing the
setup window without Done leaves setup pending, so the permanent app offers it
again. The DMG can then be ejected.

Open the installed Orna.app from Applications or Spotlight. If macOS launches a
translocated copy, Orna resolves the matching permanent installed bundle and
operates on it rather than the transient copy. Check for updates
loads the signed release feed; Update now downloads the corresponding DMG,
checks its Ed25519 signature-bound SHA-256 and size, verifies the disk image
and application code signature, then replaces the companion and extension.
The two directory replacements are individually atomic; on a caught error
during the second replacement, the first is rolled back. An interrupted
installation can be retried. The app restarts with a visible Reload Browser Extension action. The installer
also presents this action as the primary completion step for upgrades.
Starting with 0.0.8, a direct-distribution extension checks a local installed
version marker on its existing reading alarm and requests its own reload once
per newer version. An older extension without this watcher needs one manual
reload. If automatic reload cannot complete, use the app's reload action
to open the browser's Extensions page and click Reload on Orna. The updater
never force-quits browsers or modifies browser profiles. The companion checks
for updates on launch and exposes Check for Updates, Reload Browser Extension,
and Uninstall in both the window and app menu. Do not uninstall the extension: the fixed
extension ID and location preserve browser data and credentials.

Uninstall is available from the companion window. By default it removes only
Orna.app and leaves the browser extension working. Select "Also remove browser
extension files" to remove the managed extension directory too. Neither action
deletes browser profiles, reading storage or cloud records directly. Removing
the extension through Chrome/Edge may delete its local records; export a backup
first. Browser registration is managed by the browser, not by Orna.app.
The uninstall serializes with updates and rolls back staged file moves if the
application cannot be removed.

The updater uses the public, cookie-free assets.swordlab.dev origin, not the
Access-protected account site. The private R2 bucket is exposed only through
the signed update feed and immutable release paths. The pinned update key in
update-public-key.txt is separate from the stable extension ID key. The
release pipeline uses the corresponding ORNA_UPDATE_SIGNING_KEY repository
secret (Ed25519 PKCS#8 PEM). Never replace this key without a compatible
migration plan for existing installations. The app refuses unsigned feeds,
invalid packages, redirects and downgrades.

The macOS workflow builds a non-production DMG on PRs, mounts it, runs the
actual bundled installer with `--install-only`, checks the installed app,
legacy migration, same-version open/repair, independent executable identities and runtime after DMG ejection, and exercises a verified
DMG upgrade plus signature, tamper, and rollback tests.
Native preview CI now runs only for native-related changes or manual dispatch.
The legacy bundled DMG publication job has been removed; the next production
release will use the independent online-installer workflow in #68.
PRs never publish.

The default production signing mode is `adhoc`: the application is ad-hoc
signed, but the disk image is not Apple-notarized. macOS may require the user
to approve opening the downloaded application. This mode requires the CLOUDFLARE_API_TOKEN repository secret (R2 write),
CLOUDFLARE_ACCOUNT_ID repository variable and ORNA_UPDATE_SIGNING_KEY secret. Set the repository variable `MACOS_RELEASE_SIGNING` to
`notarized` to require Developer ID signing and Apple notarization. That
mode additionally requires MACOS_CERTIFICATE (base64 PKCS#12),
MACOS_CERTIFICATE_PASSWORD, APPLE_ID, APPLE_TEAM_ID, APPLE_APP_PASSWORD,
and the MACOS_SIGN_IDENTITY repository variable. It never falls back to
ad-hoc signing if Apple credentials are missing or notarization fails.

Both release modes verify the DMG and its SHA-256 checksum, validate the
packaged installation and reject test-named artifacts before R2 publication.
The PR build also exercises the non-notarized production package without
uploading to R2. A failed validation leaves the previous download intact.
The R2 bucket swordlab-downloads remains private. The website streams the single
latest object via a dedicated public download route. Immutable content-hash
versioned objects and checksum files are kept for release auditing. The signed
update feed is published before the latest DMG pointer, after immutable files. The public
download uses the latest object's Content-Disposition to display its version;
the release job verifies that the updated R2 metadata matches the manifest.

Local payload: npm ci; node scripts/build-installer-payload.mjs /tmp/orna-extension
(on a fresh directory). macOS build: bash installer/macos/scripts/build-macos.sh
/tmp/orna-extension /tmp/orna-output. Test the real installer on both Mac
architectures and Chrome/Edge before publishing a release.
