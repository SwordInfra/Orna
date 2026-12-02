#!/usr/bin/env bash
set -euo pipefail
[[ $(uname -s) == Darwin ]] || { echo 'macOS runner required' >&2; exit 1; }
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SIGNING=${RELEASE_SIGNING:-notarized}
case "$SIGNING" in adhoc|notarized) ;; *) echo "Invalid release signing mode" >&2; exit 1;; esac
mkdir -p "${1:?Output directory required}"
OUT=$(cd "$1" && pwd)
VERSION=$(cat "$ROOT/version.txt")
[[ $VERSION =~ ^[0-9]+(\.[0-9]+){2}$ ]]
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
APP="$WORK/image/Orna.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$APP/Contents/Helpers"
cp "$ROOT/extension-public-key.txt" "$APP/Contents/Resources/ExtensionPublicKey.txt"
cp "$ROOT/update-public-key.txt" "$APP/Contents/Resources/UpdatePublicKey.txt"
cp "$ROOT/assets/swordlab.png" "$APP/Contents/Resources/swordlab.png"
mkdir -p "$APP/Contents/Resources/setup"
cp "$ROOT"/assets/setup/*.png "$APP/Contents/Resources/setup/"
mkdir "$WORK/Orna.iconset"
for SIZE in 16 32 128 256 512; do
  sips -z "$SIZE" "$SIZE" "$ROOT/assets/icon-128.png" --out "$WORK/Orna.iconset/icon_${SIZE}x${SIZE}.png" >/dev/null
  sips -z "$((SIZE*2))" "$((SIZE*2))" "$ROOT/assets/icon-128.png" --out "$WORK/Orna.iconset/icon_${SIZE}x${SIZE}@2x.png" >/dev/null
done
iconutil -c icns "$WORK/Orna.iconset" -o "$APP/Contents/Resources/Orna.icns"
for ARCH in arm64 x86_64; do
  xcrun swiftc -O -target "$ARCH-apple-macosx12.0" -sdk "$(xcrun --sdk macosx --show-sdk-path)" "$ROOT/Sources/InstallerCore.swift" "$ROOT/Sources/OrnaActionButton.swift" "$ROOT/Sources/BrowserSetupState.swift" "$ROOT/Sources/SetupWindow.swift" "$ROOT/Sources/UpdateClient.swift" "$ROOT/Sources/ExtensionArchive.swift" "$ROOT/Sources/NativeActivation.swift" "$ROOT/Sources/main.swift" -o "$WORK/manager-$ARCH"
  xcrun swiftc -O -target "$ARCH-apple-macosx12.0" -sdk "$(xcrun --sdk macosx --show-sdk-path)" "$ROOT/Sources/InstallerCore.swift" "$ROOT/Sources/NativeActivation.swift" "$ROOT/Sources/NativeUpdate.swift" "$ROOT/Sources/UpdateClient.swift" "$ROOT/Sources/ExtensionArchive.swift" "$ROOT/Sources/NativeHost/main.swift" -o "$WORK/host-$ARCH"
done
xcrun lipo -create "$WORK/manager-arm64" "$WORK/manager-x86_64" -output "$APP/Contents/MacOS/Orna"
xcrun lipo "$APP/Contents/MacOS/Orna" -verify_arch arm64 x86_64
xcrun lipo -create "$WORK/host-arm64" "$WORK/host-x86_64" -output "$APP/Contents/Helpers/OrnaNativeHost"
xcrun lipo "$APP/Contents/Helpers/OrnaNativeHost" -verify_arch arm64 x86_64
python3 - "$APP/Contents/Info.plist" "$VERSION" <<'PY'
import plistlib,sys
with open(sys.argv[1],'wb') as f:
    plistlib.dump(dict(CFBundleIdentifier='dev.swordlab.orna',CFBundleName='Orna',CFBundleExecutable='Orna',CFBundlePackageType='APPL',CFBundleIconFile='Orna.icns',CFBundleVersion=sys.argv[2],CFBundleShortVersionString=sys.argv[2],LSMinimumSystemVersion='12.0',NSHighResolutionCapable=True),f)
PY
if [[ "${RELEASE_BUILD:-0}" == 1 && "$SIGNING" == notarized ]]; then
  : "${MACOS_SIGN_IDENTITY:?Developer ID Application identity required}"
  : "${NOTARY_KEYCHAIN_PROFILE:?Notary keychain profile required}"
  codesign --force --options runtime --timestamp --sign "$MACOS_SIGN_IDENTITY" "$APP/Contents/Helpers/OrnaNativeHost"
  codesign --force --options runtime --timestamp --sign "$MACOS_SIGN_IDENTITY" "$APP"
else
  codesign --force --sign - "$APP/Contents/Helpers/OrnaNativeHost"
  codesign --force --sign - "$APP"
fi
INSTALLER="$WORK/image/Orna Installer.app"
mkdir -p "$INSTALLER/Contents/MacOS" "$INSTALLER/Contents/Resources" "$INSTALLER/Contents/Helpers"
/usr/bin/ditto "$APP" "$INSTALLER/Contents/Helpers/Orna.app"
cp "$APP/Contents/Resources/Orna.icns" "$INSTALLER/Contents/Resources/Orna.icns"
cp "$APP/Contents/Resources/swordlab.png" "$INSTALLER/Contents/Resources/swordlab.png"
/usr/bin/ditto "$APP/Contents/Resources/setup" "$INSTALLER/Contents/Resources/setup"
for ARCH in arm64 x86_64; do
  bash "$ROOT/scripts/compile-installer.sh" "$ARCH" "$WORK/setup-$ARCH"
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

if [[ "${RELEASE_BUILD:-0}" == 1 ]]; then
  DMG="$OUT/Orna-Installer-macOS-$VERSION.dmg"
else
  DMG="$OUT/Orna-Installer-macOS-$VERSION-test.dmg"
fi
codesign --verify --deep --strict --verbose=2 "$APP"
rm -rf "$APP"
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

# A separate small setup experience reuses the already compiled universal
# executable and signed companion. The legacy installer remains downloadable.
SETUP="$WORK/web-image/Orna Setup.app"
mkdir -p "$WORK/web-image"
/usr/bin/ditto "$INSTALLER" "$SETUP"
/usr/libexec/PlistBuddy -c 'Set :CFBundleIdentifier dev.swordlab.orna.websetup' "$SETUP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c 'Set :CFBundleName Orna Setup' "$SETUP/Contents/Info.plist"
# The web wizard owns the illustrations, not the bootstrap window.
rm -rf "$SETUP/Contents/Resources/setup"
if [[ "${RELEASE_BUILD:-0}" == 1 && "$SIGNING" == notarized ]]; then
  codesign --force --options runtime --timestamp --sign "$MACOS_SIGN_IDENTITY" "$SETUP"
else
  codesign --force --sign - "$SETUP"
fi
codesign --verify --deep --strict "$SETUP"
SUFFIX=-test
if [[ "${RELEASE_BUILD:-0}" == 1 ]]; then SUFFIX=; fi
WEB="$OUT/Orna-Setup-macOS-$VERSION$SUFFIX.dmg"
hdiutil create -volname 'Orna Setup' -srcfolder "$WORK/web-image" -format UDZO "$WEB"
if [[ "${RELEASE_BUILD:-0}" == 1 && "$SIGNING" == notarized ]]; then
  codesign --timestamp --sign "$MACOS_SIGN_IDENTITY" "$WEB"
  xcrun notarytool submit "$WEB" --keychain-profile "$NOTARY_KEYCHAIN_PROFILE" --keychain "${NOTARY_KEYCHAIN:?}" --wait
  xcrun stapler staple "$WEB"
  xcrun stapler validate "$WEB"
  spctl --assess --type open --context context:primary-signature "$WEB"
fi
(cd "$OUT" && shasum -a 256 "$(basename "$WEB")" > "$(basename "$WEB").sha256")
hdiutil verify "$WEB"
