#!/usr/bin/env bash
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
ARCH=$1
OUTPUT=$2
# macOS ships Bash 3.2: nounset rejects an empty array expansion.
# Start with a nonempty positional argument list instead.
set -- -O
if [[ "${RELEASE_BUILD:-0}" != 1 ]]; then set -- "$@" -D ORNA_PREVIEW; fi
xcrun swiftc "$@" -target "$ARCH-apple-macosx12.0" -sdk "$(xcrun --sdk macosx --show-sdk-path)" \
  "$ROOT/Sources/InstallerCore.swift" "$ROOT/Sources/OrnaActionButton.swift" "$ROOT/Sources/BrowserSetupState.swift" "$ROOT/Sources/SetupWindow.swift" \
  "$ROOT/Sources/UpdateClient.swift" "$ROOT/Sources/ExtensionArchive.swift" "$ROOT/Sources/NativeActivation.swift" "$ROOT/Sources/Installer/main.swift" -o "$OUTPUT"
