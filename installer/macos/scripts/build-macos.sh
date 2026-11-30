#!/usr/bin/env bash
set -euo pipefail
[[ $(uname -s) == Darwin ]] || { echo 'macOS runner required' >&2; exit 1; }
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SIGNING=${RELEASE_SIGNING:-notarized}
case "$SIGNING" in adhoc|notarized) ;; *) echo "Invalid release signing mode" >&2; exit 1;; esac
PAYLOAD=$(cd "${1:?Payload directory required}" && pwd)
mkdir -p "${2:?Output directory required}"
OUT=$(cd "$2" && pwd)
VERSION=$(python3 - "$PAYLOAD" <<'PY'
import sys,json,pathlib,re,base64
p=pathlib.Path(sys.argv[1]); m=json.loads((p/'manifest.json').read_text())
assert m['manifest_version']==3
assert re.fullmatch(r'[0-9]+(?:\.[0-9]+){0,3}',m['version'])
assert base64.b64decode(m['key'],validate=True)
for f in p.rglob('*'):
    assert not f.is_symlink()
    assert f.suffix.lower() not in ('.map','.pem','.p12','.pfx','.key','.ts')
print(m['version'])
PY
)
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
APP="$WORK/image/Orna.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
/usr/bin/ditto "$PAYLOAD" "$APP/Contents/Resources/Extension"
cp "$ROOT/update-public-key.txt" "$APP/Contents/Resources/UpdatePublicKey.txt"
mkdir "$WORK/Orna.iconset"
for SIZE in 16 32 128 256 512; do
  sips -z "$SIZE" "$SIZE" "$PAYLOAD/src/assets/icon-128.png" --out "$WORK/Orna.iconset/icon_${SIZE}x${SIZE}.png" >/dev/null
  sips -z "$((SIZE*2))" "$((SIZE*2))" "$PAYLOAD/src/assets/icon-128.png" --out "$WORK/Orna.iconset/icon_${SIZE}x${SIZE}@2x.png" >/dev/null
done
iconutil -c icns "$WORK/Orna.iconset" -o "$APP/Contents/Resources/Orna.icns"
for ARCH in arm64 x86_64; do
  xcrun swiftc -O -target "$ARCH-apple-macosx12.0" -sdk "$(xcrun --sdk macosx --show-sdk-path)" "$ROOT/Sources/InstallerCore.swift" "$ROOT/Sources/BrowserReload.swift" "$ROOT/Sources/SetupWindow.swift" "$ROOT/Sources/UpdateClient.swift" "$ROOT/Sources/main.swift" -o "$WORK/manager-$ARCH"
done
xcrun lipo -create "$WORK/manager-arm64" "$WORK/manager-x86_64" -output "$APP/Contents/MacOS/Orna"
xcrun lipo "$APP/Contents/MacOS/Orna" -verify_arch arm64 x86_64
python3 - "$APP/Contents/Info.plist" "$VERSION" <<'PY'
import plistlib,sys
with open(sys.argv[1],'wb') as f:
    plistlib.dump(dict(CFBundleIdentifier='dev.swordlab.orna',CFBundleName='Orna',CFBundleExecutable='Orna',CFBundlePackageType='APPL',CFBundleIconFile='Orna.icns',CFBundleVersion=sys.argv[2],CFBundleShortVersionString=sys.argv[2],LSMinimumSystemVersion='12.0',NSHighResolutionCapable=True),f)
PY
if [[ "${RELEASE_BUILD:-0}" == 1 && "$SIGNING" == notarized ]]; then
  : "${MACOS_SIGN_IDENTITY:?Developer ID Application identity required}"
  : "${NOTARY_KEYCHAIN_PROFILE:?Notary keychain profile required}"
  codesign --force --options runtime --timestamp --sign "$MACOS_SIGN_IDENTITY" "$APP"
else
  codesign --force --sign - "$APP"
fi
INSTALLER="$WORK/image/Orna Installer.app"
mkdir -p "$INSTALLER/Contents/MacOS" "$INSTALLER/Contents/Resources" "$INSTALLER/Contents/Helpers"
/usr/bin/ditto "$APP" "$INSTALLER/Contents/Helpers/Orna.app"
cp "$APP/Contents/Resources/Orna.icns" "$INSTALLER/Contents/Resources/Orna.icns"
for ARCH in arm64 x86_64; do
  xcrun swiftc -O -target "$ARCH-apple-macosx12.0" -sdk "$(xcrun --sdk macosx --show-sdk-path)" "$ROOT/Sources/InstallerCore.swift" "$ROOT/Sources/BrowserReload.swift" "$ROOT/Sources/SetupWindow.swift" "$ROOT/Sources/Installer/main.swift" -o "$WORK/setup-$ARCH"
done
xcrun lipo -create "$WORK/setup-arm64" "$WORK/setup-x86_64" -output "$INSTALLER/Contents/MacOS/OrnaInstaller"
xcrun lipo "$INSTALLER/Contents/MacOS/OrnaInstaller" -verify_arch arm64 x86_64
python3 - "$INSTALLER/Contents/Info.plist" "$VERSION" <<'PYPLIST'
import plistlib,sys
with open(sys.argv[1],'wb') as f:
    plistlib.dump(dict(CFBundleIdentifier='dev.swordlab.orna.installer',CFBundleName='Orna Installer',CFBundleExecutable='OrnaInstaller',CFBundlePackageType='APPL',CFBundleIconFile='Orna.icns',CFBundleVersion=sys.argv[2],CFBundleShortVersionString=sys.argv[2],LSMinimumSystemVersion='12.0',NSHighResolutionCapable=True),f)
PYPLIST
if [[ "${RELEASE_BUILD:-0}" == 1 && "$SIGNING" == notarized ]]; then
  codesign --force --options runtime --timestamp --sign "$MACOS_SIGN_IDENTITY" "$INSTALLER"
else
  codesign --force --sign - "$INSTALLER"
fi
codesign --verify --deep --strict --verbose=2 "$INSTALLER"
# Keep the root app accessible by exact path for older updaters; Finder shows
# only the installer. The installed copy clears the hidden flag.
chflags hidden "$APP"
if [[ "${RELEASE_BUILD:-0}" == 1 ]]; then
  DMG="$OUT/Orna-Installer-$VERSION.dmg"
else
  DMG="$OUT/Orna-Installer-$VERSION-test.dmg"
fi
codesign --verify --strict --verbose=2 "$APP"
hdiutil create -volname 'Orna Installer' -srcfolder "$WORK/image" -format UDZO "$DMG"
if [[ "${RELEASE_BUILD:-0}" == 1 && "$SIGNING" == notarized ]]; then
  codesign --timestamp --sign "$MACOS_SIGN_IDENTITY" "$DMG"
  xcrun notarytool submit "$DMG" --keychain-profile "$NOTARY_KEYCHAIN_PROFILE" --keychain "${NOTARY_KEYCHAIN:?Notary keychain required}" --wait
  xcrun stapler staple "$DMG"
  xcrun stapler validate "$DMG"
  spctl --assess --type open --context context:primary-signature "$DMG"
fi
(cd "$OUT" && shasum -a 256 "$(basename "$DMG")" > "$(basename "$DMG").sha256")
hdiutil verify "$DMG"
