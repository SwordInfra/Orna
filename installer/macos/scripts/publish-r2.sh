#!/usr/bin/env bash
set -euo pipefail
DMG=${1:?Release DMG required}
MODE=${RELEASE_SIGNING:-notarized}
NAME=$(basename "$DMG")
[[ $NAME =~ ^Orna-Installer-macOS-[0-9]+(\.[0-9]+){0,3}\.dmg$ && -f "$DMG" ]]
case "$MODE" in adhoc|notarized) ;; *) echo "Invalid release signing mode" >&2; exit 1;; esac
if [[ "${2:-}" == --verify-only ]]; then
  if [[ "$MODE" == notarized ]]; then
    xcrun stapler validate "$DMG"; spctl --assess --type open --context context:primary-signature "$DMG"
  fi
  hdiutil verify "$DMG"
  (cd "$(dirname "$DMG")" && shasum -a 256 -c "$NAME.sha256")
  exit 0
fi
# Only the Linux publishing job may use a previously native-verified CI artifact.
[[ "${2:-}" == --publish-verified && $# == 2 && $(uname -s) == Linux ]]
(cd "$(dirname "$DMG")" && shasum -a 256 -c "$NAME.sha256")
VERSION=$(cat "$(dirname "$0")/../version.txt")
WEB="$(dirname "$DMG")/Orna-Setup-macOS-$VERSION.dmg"
[[ -s "$WEB" ]]
(cd "$(dirname "$WEB")" && shasum -a 256 -c "$(basename "$WEB").sha256")
[[ $NAME == "Orna-Installer-macOS-$VERSION.dmg" ]]
: "${CLOUDFLARE_API_TOKEN:?R2 API token required}"
: "${CLOUDFLARE_ACCOUNT_ID:?Cloudflare account ID required}"
BUCKET=swordlab-downloads
HASH=$(shasum -a 256 "$DMG" | cut -d ' ' -f1)
# The updater URL is a stable protocol used by installed clients.
# Keep the immutable object key unchanged; only the downloadable filename changes.
KEY="orna/macos/releases/$HASH/Orna-Installer-$VERSION.dmg"
put() {
  npx --yes wrangler@4.169.1 r2 object put "$BUCKET/$1" --remote --file "$2" --content-type "$3" --cache-control "$4" --content-disposition "$5"
}
FEED=$(mktemp); trap 'rm -f "$FEED"' EXIT
node "$(dirname "$0")/../../../scripts/sign-update.mjs" "$DMG" "$FEED"
put "$KEY" "$DMG" application/x-apple-diskimage 'public, max-age=31536000, immutable' "attachment; filename=$NAME"
put "$KEY.sha256" "$DMG.sha256" text/plain 'public, max-age=31536000, immutable' "attachment; filename=$NAME.sha256"
# Publish the signed feed before the website latest pointer so a failure is retryable.
# Publish the verified setup artifact before advancing the native feed.
# A failed bootstrap upload cannot advance the version gate.
WEB_HASH=$(shasum -a 256 "$WEB" | cut -d ' ' -f1)
WEB_NAME=$(basename "$WEB")
put "orna/macos/setup/releases/$WEB_HASH/$WEB_NAME" "$WEB" application/x-apple-diskimage 'public, max-age=31536000, immutable' "attachment; filename=$WEB_NAME"
put orna/macos/setup/latest.dmg "$WEB" application/x-apple-diskimage 'no-store' "attachment; filename=$WEB_NAME"
put orna/macos/update.json "$FEED" application/json 'no-store' 'inline'
put orna/macos/latest.dmg "$DMG" application/x-apple-diskimage 'no-store' "attachment; filename=$NAME"
