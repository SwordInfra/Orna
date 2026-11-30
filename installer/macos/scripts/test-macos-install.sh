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
INSTALLER="$MOUNT/Orna.app/Contents/MacOS/OrnaInstaller"
"$INSTALLER" --install-only "$APP" "$DEST"
diff -qr "$PAYLOAD" "$DEST"
diff -qr "$PAYLOAD" "$APP/Contents/Resources/Extension"
codesign --verify --deep --strict "$APP"
printf obsolete > "$DEST/obsolete-test.js"
"$INSTALLER" --install-only "$APP" "$DEST"
diff -qr "$PAYLOAD" "$DEST"
hdiutil detach "$MOUNT"
test -f "$APP/Contents/Info.plist"
test -f "$DEST/manifest.json"
"$APP/Contents/MacOS/OrnaInstaller" --install-only "$APP" "$DEST"
diff -qr "$PAYLOAD" "$DEST"
codesign --verify --deep --strict "$APP"
