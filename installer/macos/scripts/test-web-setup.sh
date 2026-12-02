#!/usr/bin/env bash
set -euo pipefail
DMG=$1
PAYLOAD=$2
ROOT=$(mktemp -d)
MOUNT="$ROOT/mount"
mkdir -p "$MOUNT"
trap 'hdiutil detach "$MOUNT" >/dev/null 2>&1 || true; rmdir "$MOUNT" && rm -rf "$ROOT" || true' EXIT
hdiutil attach "$DMG" -readonly -nobrowse -mountpoint "$MOUNT"
APP="$MOUNT/Orna Setup.app"
test ! -e "$MOUNT/Orna Installer.app"
test "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$APP/Contents/Info.plist")" = dev.swordlab.orna.websetup
codesign --verify --deep --strict "$APP"
test -x "$APP/Contents/Helpers/Orna.app/Contents/Helpers/OrnaNativeHost"
if [[ "$DMG" == *-test.dmg ]]; then
  HOME_FIXTURE="$ROOT/home"
  mkdir -p "$HOME_FIXTURE"
  "$APP/Contents/MacOS/OrnaInstaller" --web-setup-smoke "$HOME_FIXTURE" "$PAYLOAD"
  BASE="$HOME_FIXTURE/Library/Application Support/SwordLab/Orna"
  diff -qr "$PAYLOAD" "$BASE/Extension"
  test -x "$BASE/NativeHost/Contents/Helpers/OrnaNativeHost"
  for browser in 'Google/Chrome' 'Microsoft Edge'; do
    python3 - "$HOME_FIXTURE/Library/Application Support/$browser/NativeMessagingHosts/dev.swordlab.orna.json" "$BASE/NativeHost/Contents/Helpers/OrnaNativeHost" <<'PY'
import json,sys
with open(sys.argv[1]) as f: m=json.load(f)
assert m['path']==sys.argv[2]
assert m['allowed_origins']==['chrome-extension://ilpahamkhcndfjpjjoolljlidffdfgof/']
PY
  done
fi
