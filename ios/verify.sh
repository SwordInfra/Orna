#!/bin/bash
# Run on a Mac with both simulator families installed. Never install on a device
# or sign a distribution build. Use temporary simulators, leaving user ones alone.
set -euo pipefail
cd "$(dirname "$0")/.."
# CI runs these tests in their own time-bounded step. A single worker
# reports each test separately without competing for simulator resources.
if [[ "${1:-}" != --app-only ]]; then
  swift test --package-path ios --parallel --num-workers 1
fi
bash ios/prepare.sh
work=$(mktemp -d "${TMPDIR:-/tmp}/orna-tests.XXXXXX")
device=''
cleanup() {
  if [[ -n "$device" ]]; then
    xcrun simctl shutdown "$device" >/dev/null 2>&1 || true
    xcrun simctl delete "$device" || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT
build=(-project ios/Orna.xcodeproj -scheme Orna -derivedDataPath "$work" CODE_SIGNING_ALLOWED=NO)
check_bundle() {
  local file
  test -s "$1/Orna"
  for file in index.html reader.js mobile.css reader/view.css vendor/pdf.worker.mjs \
              vendor/cmaps/Adobe-GB1-UCS2.bcmap vendor/standard_fonts/FoxitSerif.pfb vendor/LICENSE; do
    test -s "$1/OrnaReader/$file" || { echo "Missing $1/OrnaReader/$file" >&2; return 1; }
  done
}

xcodebuild "${build[@]}" -configuration Release -destination 'generic/platform=iOS' build
check_bundle "$work/Build/Products/Release-iphoneos/Orna.app"

xcodebuild "${build[@]}" -configuration Debug -destination 'generic/platform=iOS Simulator' build-for-testing
app="$work/Build/Products/Debug-iphonesimulator/Orna.app"
check_bundle "$app"
for family in iPhone iPad; do
  spec=$(xcrun simctl list devices available --json | python3 -c '
import json, sys
devices = json.load(sys.stdin)["devices"]
for runtime in sorted(devices, reverse=True):
    if ".iOS-" not in runtime:
        continue
    for item in devices[runtime]:
        if item["name"].startswith(sys.argv[1]) and item["isAvailable"]:
            print(item["deviceTypeIdentifier"], runtime)
            sys.exit(0)
sys.exit("Install an available simulator for " + sys.argv[1])
' "$family")
  read -r kind runtime <<< "$spec"
  echo "Testing $kind on $runtime"
  device=$(xcrun simctl create "Orna test $family" "$kind" "$runtime")
  xcrun simctl bootstatus "$device" -b
  xcrun simctl install "$device" "$app"
  launch=$(xcrun simctl launch "$device" dev.swordlab.orna)
  echo "$family $launch"
  pid=${launch##*: }
  [[ "$pid" =~ ^[0-9]+$ ]]
  sleep 6
  kill -0 "$pid"
  xcrun simctl terminate "$device" dev.swordlab.orna
  xcodebuild "${build[@]}" -configuration Debug -destination "platform=iOS Simulator,id=$device" \
    -parallel-testing-enabled NO test-without-building
  xcrun simctl shutdown "$device"
  xcrun simctl delete "$device"
  device=''
done
