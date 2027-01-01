#!/bin/bash
# This standalone sender is installed on verify.sh's disposable simulator only.
set -euo pipefail
device=${1:?simulator UDID}
app="${2:?temporary build directory}/ShareProbe.app"
mkdir -p "$app"
cat > "$app/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>dev.swordlab.shareprobe</string>
  <key>CFBundleName</key><string>ShareProbe</string>
  <key>CFBundleExecutable</key><string>ShareProbe</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleSupportedPlatforms</key><array><string>iPhoneSimulator</string></array>
  <key>MinimumOSVersion</key><string>17.0</string>
  <key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array>
  <key>UILaunchScreen</key><dict/>
  <key>UIApplicationSceneManifest</key><dict>
    <key>UIApplicationSupportsMultipleScenes</key><false/>
    <key>UISceneConfigurations</key><dict/>
  </dict>
</dict></plist>
PLIST
xcrun --sdk iphonesimulator swiftc -parse-as-library -module-name ShareProbe \
  -target "$(uname -m)-apple-ios17.0-simulator" -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" \
  "$(dirname "$0")/main.swift" -o "$app/ShareProbe"
xcrun simctl install "$device" "$app"
