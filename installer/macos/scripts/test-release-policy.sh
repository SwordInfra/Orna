#!/usr/bin/env bash
set -euo pipefail
ROOT=$(cd "$(dirname "$0")" && pwd)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir "$TMP/bin"
for command in hdiutil xcrun spctl npx; do
  printf '#!/bin/bash\nprintf "%%s\\n" "%s" >> "$CALLS"\n' "$command" > "$TMP/bin/$command"
  chmod +x "$TMP/bin/$command"
done
export PATH="$TMP/bin:$PATH" CALLS="$TMP/calls"
DMG="$TMP/Orna-Installer-macOS-0.0.2.dmg"
printf payload > "$DMG"
(cd "$TMP" && shasum -a 256 "$(basename "$DMG")" > "$(basename "$DMG").sha256")
RELEASE_SIGNING=adhoc bash "$ROOT/publish-r2.sh" "$DMG" --verify-only
grep -qx hdiutil "$CALLS"
if grep -Eq '^(xcrun|spctl|npx)$' "$CALLS"; then exit 1; fi
: > "$CALLS"
RELEASE_SIGNING=notarized bash "$ROOT/publish-r2.sh" "$DMG" --verify-only
for command in hdiutil xcrun spctl; do grep -qx "$command" "$CALLS"; done
if grep -qx npx "$CALLS"; then exit 1; fi
if RELEASE_SIGNING=invalid bash "$ROOT/publish-r2.sh" "$DMG" --verify-only; then exit 1; fi
cp "$DMG" "$TMP/Orna-Installer-macOS-0.0.2-test.dmg"
if RELEASE_SIGNING=adhoc bash "$ROOT/publish-r2.sh" "$TMP/Orna-Installer-macOS-0.0.2-test.dmg" --verify-only; then exit 1; fi
printf corrupt >> "$DMG"
if RELEASE_SIGNING=adhoc bash "$ROOT/publish-r2.sh" "$DMG" --verify-only; then exit 1; fi
echo "PASS: release signing modes, test-package rejection and checksum gate"
