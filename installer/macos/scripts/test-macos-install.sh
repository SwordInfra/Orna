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
COMPANION="$MOUNT/Orna Installer.app/Contents/Helpers/Orna.app"
test ! -e "$MOUNT/Orna.app"
test ! -e "$COMPANION/Contents/Resources/Extension"
test -f "$COMPANION/Contents/Resources/UpdatePublicKey.txt"
test -f "$COMPANION/Contents/Resources/ExtensionPublicKey.txt"
test -f "$COMPANION/Contents/Resources/swordlab.png"
for resources in "$COMPANION/Contents/Resources" "$MOUNT/Orna Installer.app/Contents/Resources"; do
  test -f "$resources/swordlab.png"
  for image in developer-chrome developer-edge drag-chrome drag-edge drag-folder; do
    test -s "$resources/setup/$image.png"
  done
done
HOST="$COMPANION/Contents/Helpers/OrnaNativeHost"
test -x "$HOST"
codesign --verify --strict "$HOST"
xcrun lipo "$HOST" -verify_arch arm64 x86_64
# Invalid or incomplete native requests must exit immediately without any GUI.
python3 - "$HOST" <<'PYHOST'
import subprocess, sys
host = sys.argv[1]
for args in [[], ["chrome-extension://wrong/"], ["chrome-extension://ilpahamkhcndfjpjjoolljlidffdfgof/"]]:
    p = subprocess.run([host, *args], input=b"", capture_output=True, timeout=5)
    assert p.returncode == 1 and not p.stdout, (args, p.returncode, p.stdout)
PYHOST
codesign --verify --deep --strict "$MOUNT/Orna Installer.app"
codesign --verify --deep --strict "$COMPANION"
test "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$MOUNT/Orna Installer.app/Contents/Info.plist")" = dev.swordlab.orna.installer
test "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$COMPANION/Contents/Info.plist")" = dev.swordlab.orna
test "$("$INSTALLER" --status-only "$APP" "$DEST")" = install
if [[ $DMG == *-test.dmg ]]; then
  "$INSTALLER" --setup-smoke "$APP" "$DEST" "$PAYLOAD"
  # The real signed feed and archive are fetched by an independently downloaded
  # native installer; nothing from the fixture is used for this installation.
  ONLINE_APP="$ROOT/Online/Applications/Orna.app"
  ONLINE_EXT="$ROOT/Online/Extension"
  "$INSTALLER" --online-smoke "$ONLINE_APP" "$ONLINE_EXT"
  test -f "$ONLINE_EXT/manifest.json"
  test ! -e "$ONLINE_APP/Contents/Resources/Extension"
  codesign --verify --deep --strict "$ONLINE_APP"
else
  # Production does not contain the fixture installation entry point.
  mkdir -p "$(dirname "$APP")" "$(dirname "$DEST")"
  ditto "$COMPANION" "$APP"
  ditto "$PAYLOAD" "$DEST"
fi
diff -qr "$PAYLOAD" "$DEST"
test ! -e "$APP/Contents/Resources/Extension"
codesign --verify --deep --strict "$APP"
test "$("$INSTALLER" --status-only "$APP" "$DEST")" = open
rm -rf "$DEST"
test "$("$INSTALLER" --status-only "$APP" "$DEST")" = repair
ditto "$PAYLOAD" "$DEST"
hdiutil detach "$MOUNT"
test -f "$APP/Contents/Info.plist"
test -f "$DEST/manifest.json"
test "$("$APP/Contents/MacOS/Orna" --mode-only)" = manager
"$APP/Contents/MacOS/Orna" --ui-smoke "$APP"
COPY="$ROOT/Translocated/Orna.app"
mkdir -p "$(dirname "$COPY")"
ditto "$APP" "$COPY"
"$COPY/Contents/MacOS/Orna" --ui-smoke "$APP"
diff -qr "$PAYLOAD" "$DEST"
codesign --verify --deep --strict "$APP"
