#!/usr/bin/env bash
set -euo pipefail
DMG=${1:?DMG required}
PAYLOAD=${2:?Payload required}
DEST="$HOME/Library/Application Support/SwordLab/Orna/Extension"
[[ ! -e "$DEST" && ! -L "$DEST" ]] || { echo "Refusing to touch an existing installation" >&2; exit 1; }
MOUNT=$(mktemp -d)
cleanup() {
  hdiutil detach "$MOUNT" >/dev/null 2>&1 || true
  rmdir "$MOUNT" 2>/dev/null || true
  rm -rf "$DEST"
}
trap cleanup EXIT
hdiutil attach "$DMG" -readonly -nobrowse -mountpoint "$MOUNT"
INSTALLER="$MOUNT/Orna Installer.app/Contents/MacOS/OrnaInstaller"
"$INSTALLER" --install-only
diff -qr "$PAYLOAD" "$DEST"
# The installed path is stable, replacement removes obsolete files, and the
# same version can be repaired without asking the browser to uninstall.
printf obsolete > "$DEST/obsolete-test.js"
"$INSTALLER" --install-only
diff -qr "$PAYLOAD" "$DEST"
hdiutil detach "$MOUNT"
test -f "$DEST/manifest.json"
diff -qr "$PAYLOAD" "$DEST"
