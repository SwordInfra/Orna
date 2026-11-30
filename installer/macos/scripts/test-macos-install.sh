#!/usr/bin/env bash
set -euo pipefail
DMG=$1
PAYLOAD=$2
ROOT=$(mktemp -d)
DEST="$ROOT/Application Support/SwordLab/Orna/Extension"
APP="$ROOT/Applications/Orna.app"
MOUNT="$ROOT/mount"
mkdir -p "$MOUNT"
cleanup() {
  hdiutil detach "$MOUNT" >/dev/null 2>&1 || true
  if rmdir "$MOUNT" 2>/dev/null || [[ ! -e "$MOUNT" ]]; then rm -rf "$ROOT"; fi
}
trap cleanup EXIT
hdiutil attach "$DMG" -readonly -nobrowse -mountpoint "$MOUNT"
INSTALLER="$MOUNT/Orna Installer.app/Contents/MacOS/OrnaInstaller"
COMPANION="$MOUNT/Orna.app"
stat -f '%Sf' "$COMPANION" | grep -qw hidden
codesign --verify --deep --strict "$MOUNT/Orna Installer.app"
codesign --verify --deep --strict "$COMPANION"
test "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$MOUNT/Orna Installer.app/Contents/Info.plist")" = dev.swordlab.orna.installer
test "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$COMPANION/Contents/Info.plist")" = dev.swordlab.orna
test "$("$INSTALLER" --status-only "$APP" "$DEST")" = install
# Clean installation must actually install and present the browser setup panel.
FRESH_APP="$ROOT/Fresh/Applications/Orna.app"
FRESH_DEST="$ROOT/Fresh/Extension"
"$INSTALLER" --setup-smoke "$FRESH_APP" "$FRESH_DEST"
diff -qr "$PAYLOAD" "$FRESH_DEST"
codesign --verify --deep --strict "$FRESH_APP"
# Legacy extension already exists: first install of the app is still Install.
mkdir -p "$(dirname "$DEST")"
ditto "$PAYLOAD" "$DEST"
test "$("$INSTALLER" --status-only "$APP" "$DEST")" = install
"$INSTALLER" --setup-smoke "$APP" "$DEST"
diff -qr "$PAYLOAD" "$DEST"
diff -qr "$PAYLOAD" "$APP/Contents/Resources/Extension"
codesign --verify --deep --strict "$APP"
test "$("$INSTALLER" --status-only "$APP" "$DEST")" = open
# Same-version opening must not deploy a second time.
if "$INSTALLER" --install-only "$APP" "$DEST"; then exit 1; fi
rm -rf "$DEST"
test "$("$INSTALLER" --status-only "$APP" "$DEST")" = repair
"$INSTALLER" --install-only "$APP" "$DEST"
diff -qr "$PAYLOAD" "$DEST"
test "$("$INSTALLER" --status-only "$APP" "$DEST")" = open
hdiutil detach "$MOUNT"
test -f "$APP/Contents/Info.plist"
test -f "$DEST/manifest.json"
test "$("$APP/Contents/MacOS/Orna" --mode-only)" = manager
"$APP/Contents/MacOS/Orna" --ui-smoke "$APP"
# Simulate App Translocation: launch identical code from another bundle path.
COPY="$ROOT/Translocated/Orna.app"
mkdir -p "$(dirname "$COPY")"
ditto "$APP" "$COPY"
"$COPY/Contents/MacOS/Orna" --ui-smoke "$APP"
diff -qr "$PAYLOAD" "$DEST"
codesign --verify --deep --strict "$APP"
