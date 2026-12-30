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
  test -s "$1/PlugIns/OrnaShare.appex/OrnaShare"
  python3 - "$1" <<'PY'
from pathlib import Path
import plistlib, sys
root = Path(sys.argv[1])
app = plistlib.loads((root / 'Info.plist').read_bytes())
share = plistlib.loads((root / 'PlugIns/OrnaShare.appex/Info.plist').read_bytes())
assert share['CFBundleIdentifier'] == app['CFBundleIdentifier'] + '.Share'
for key in ('CFBundleVersion', 'CFBundleShortVersionString'):
    assert share[key] == app[key]
extension = share['NSExtension']
assert extension['NSExtensionPointIdentifier'] == 'com.apple.share-services'
assert extension['NSExtensionPrincipalClass'] == 'OrnaShare.ShareViewController'
assert 'com.adobe.pdf' in extension['NSExtensionAttributes']['NSExtensionActivationRule']
PY
  for file in index.html reader.js mobile.css reader/view.css vendor/pdf.worker.mjs \
              vendor/cmaps/Adobe-GB1-UCS2.bcmap vendor/standard_fonts/FoxitSerif.pfb vendor/LICENSE; do
    test -s "$1/OrnaReader/$file" || { echo "Missing $1/OrnaReader/$file" >&2; return 1; }
  done
}

xcodebuild "${build[@]}" -configuration Release -destination 'generic/platform=iOS' build
check_bundle "$work/Build/Products/Release-iphoneos/Orna.app"
python3 -I scripts/ios-testflight/distribute.py --check-bundle "$work/Build/Products/Release-iphoneos/Orna.app"

xcodebuild "${build[@]}" -configuration Debug -destination 'generic/platform=iOS Simulator' build-for-testing
app="$work/Build/Products/Debug-iphonesimulator/Orna.app"
check_bundle "$app"
for family in iPhone iPad; do
  spec=$(xcrun simctl list devices available --json | python3 -c '
import json, re, sys
family = sys.argv[1]
devices = json.load(sys.stdin)["devices"]
# Specialized runtimes (e.g. ...iOS-27-2-iPhone19-4) sort ahead of
# their base runtime, even when a standard iPhone is available.
candidates = []
for runtime, items in devices.items():
    version = re.search(r"\.iOS-(\d+(?:-\d+)*)(.*)$", runtime)
    if not version:
        continue
    for item in items:
        name = item["name"]
        if not name.startswith(family) or not item["isAvailable"]:
            continue
        standard = bool(re.fullmatch(r"iPhone \d+", name)) if family == "iPhone" else "11-inch" in name
        rank = (tuple(map(int, version[1].split("-"))), not version[2], standard)
        candidates.append((rank, item["deviceTypeIdentifier"], runtime))
if not candidates:
    sys.exit("Install an available simulator for " + family)
print(*max(candidates, key=lambda c: c[0])[1:])
' "$family")
  read -r kind runtime <<< "$spec"
  echo "Testing $kind on $runtime"
  device=$(xcrun simctl create "Orna test $family" "$kind" "$runtime")
  python3 - "$device" "$app" "$family" <<'PYBOOT'
import os, subprocess, sys, time

device, app, family = sys.argv[1:]
bundle = "dev.swordlab.orna"

def simctl(action, *args, timeout, capture=False):
    print(f"{family} simctl {action} (limit {timeout}s)", flush=True)
    return subprocess.run(["xcrun", "simctl", action, device, *args], check=True, timeout=timeout,
                          text=True, stdout=subprocess.PIPE if capture else None)

# A wedged cold simulator should not consume the whole verification job.
# Only retry infrastructure timeouts on this temporary device. A launch
# error, a process exit or a failed test remains a hard failure.
for attempt in range(2):
    try:
        simctl("bootstatus", "-b", timeout=600 if not attempt else 240)
        simctl("install", app, timeout=120)
        launch = simctl("launch", bundle, timeout=90, capture=True).stdout.strip()
        break
    except subprocess.TimeoutExpired as failure:
        if attempt:
            raise
        print(f"{failure}. Restarting temporary {family} once.", flush=True)
        simctl("shutdown", timeout=90)

print(f"{family} {launch}", flush=True)
pid = int(launch.split(": ")[-1])
if pid <= 0:
    raise RuntimeError("Invalid simulator process ID")
time.sleep(6)
os.kill(pid, 0)
simctl("terminate", bundle, timeout=90)

# Keep the first-boot launch check. On hosted runners, separate the
# simulator's initial migration and install from the WebKit tests. The
# same temporary device retains the app, with no Reader process warmed up.
if os.environ.get("GITHUB_ACTIONS") == "true":
    simctl("shutdown", timeout=240)
    simctl("bootstatus", "-b", timeout=240)
PYBOOT
  xcodebuild "${build[@]}" -configuration Debug -destination "platform=iOS Simulator,id=$device" \
    -parallel-testing-enabled NO test-without-building
  # All content comes from the Debug simulator fixture. Never capture a signed-in library.
  if [[ -n "${ORNA_PREVIEWS:-}" ]]; then
    mkdir -p "$ORNA_PREVIEWS"
    xcrun simctl bootstatus "$device" -b
    xcrun simctl ui "$device" appearance light
    xcrun simctl launch --terminate-running-process "$device" dev.swordlab.orna -testShelf -testManyShelves
    sleep 4
    xcrun simctl io "$device" screenshot "$ORNA_PREVIEWS/$family.png"
    xcrun simctl ui "$device" appearance dark
    sleep 2
    xcrun simctl io "$device" screenshot "$ORNA_PREVIEWS/$family-Dark.png"
  fi
  xcrun simctl shutdown "$device"
  xcrun simctl delete "$device"
  device=''
done

# Retain the unsigned device build only after both simulator suites pass.
if [[ -n "${ORNA_IPA_DIR:-}" ]]; then
  mkdir -p "$ORNA_IPA_DIR" "$work/Payload"
  mv "$work/Build/Products/Release-iphoneos/Orna.app" "$work/Payload/"
  version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$work/Payload/Orna.app/Info.plist")
  ipa="Orna-iOS-$version-unsigned.ipa"
  (cd "$work" && zip -qry "$ORNA_IPA_DIR/$ipa" Payload)
  (cd "$ORNA_IPA_DIR" && unzip -tq "$ipa" && shasum -a 256 "$ipa" | tee "$ipa.sha256")
fi
