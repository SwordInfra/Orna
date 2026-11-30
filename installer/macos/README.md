# Orna Installer for macOS

The universal installer supports macOS 12+ (Intel and Apple silicon). It installs
the production extension into ~/Library/Application Support/SwordLab/Orna/Extension
without administrator access. Open the DMG, double-click Orna Installer, and
click Install. Once the files are deployed, the installer opens a setup panel:

1. Click Open Chrome or Open Edge to open the Extensions page in that browser.
2. Enable Developer mode and drag the Orna extension folder from the installer
   onto the Extensions page. If drag and drop is unavailable, click Load
   unpacked, press Command-Shift-G, and paste the folder path copied by the
   installer. Show in Finder is also available.
3. Close the installer and eject the DMG. The browser continues to use the
   deployed files, not the disk image.

For an upgrade, run the new installer and reload the existing extension in
each browser profile; do not uninstall it. The installer replaces the entire
runtime in the same directory, preserving its pinned extension ID. Browser
data remains in the existing browser profile. Users with a
different extension ID need backup/restore or sync migration; the fixed direct
release public key must never change. Store builds do not receive this key.

The macOS workflow builds a non-production DMG on PRs, mounts it, runs the
actual bundled installer with `--install-only`, checks the copied runtime and
same-version repair, and verifies the deployed files survive DMG ejection.
On every push to main the workflow also runs the complete extension validation.
Only after both jobs succeed, the serialized production release job compares the
manifest version with R2's actual latest installer metadata. It publishes only
newer versions; an unchanged version is skipped and a downgrade is refused.
The workflow can be dispatched on main with publish enabled to retry a failed
release without changing the version. PRs never publish.

The default production signing mode is `adhoc`: the application is ad-hoc
signed, but the disk image is not Apple-notarized. macOS may require the user
to approve opening the downloaded application. This mode requires only the
CLOUDFLARE_API_TOKEN repository secret (R2 write) and CLOUDFLARE_ACCOUNT_ID
repository variable. Set the repository variable `MACOS_RELEASE_SIGNING` to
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
versioned objects and checksum files are kept for release auditing. The public
download uses the latest object's Content-Disposition to display its version;
the release job verifies that the updated R2 metadata matches the manifest.

Local payload: npm ci; node scripts/build-installer-payload.mjs /tmp/orna-extension
(on a fresh directory). macOS build: bash installer/macos/scripts/build-macos.sh
/tmp/orna-extension /tmp/orna-output. Test the real installer on both Mac
architectures and Chrome/Edge before publishing a release.
