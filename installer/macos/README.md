# Orna Installer for macOS

The universal installer supports macOS 12+ (Intel and Apple silicon). It installs
the production extension into ~/Library/Application Support/SwordLab/Orna/Extension
without administrator access. On first install enable Developer mode and Load
unpacked in Chrome or Edge, using the folder path copied by the installer.
For an upgrade, run the new installer and reload the existing extension; do not
uninstall it. Browser data remains in the existing browser profile. Users with a
different extension ID need backup/restore or sync migration; the fixed direct
release public key must never change. Store builds do not receive this key.

The macOS workflow builds and tests a non-production DMG on PRs. To publish,
run the workflow manually on main with publish enabled. The release job requires
Developer ID Application credentials (MACOS_CERTIFICATE: base64 PKCS#12,
MACOS_CERTIFICATE_PASSWORD), APPLE_ID, APPLE_TEAM_ID, APPLE_APP_PASSWORD,
MACOS_SIGN_IDENTITY repository variable, CLOUDFLARE_API_TOKEN (R2 write),
and CLOUDFLARE_ACCOUNT_ID repository variable. No unsigned artifact is uploaded.
The R2 bucket swordlab-downloads remains private. The website streams the single
latest object via a dedicated public download route. Immutable content-hash
versioned objects and checksum files are kept for release auditing.

Local payload: npm ci; node scripts/build-installer-payload.mjs /tmp/orna-extension
(on a fresh directory). macOS build: bash installer/macos/scripts/build-macos.sh
/tmp/orna-extension /tmp/orna-output. Test the real installer on both Mac
architectures and Chrome/Edge before publishing a signed release.
