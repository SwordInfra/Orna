#!/bin/bash
# Run the actual @MainActor model against deterministic service and Keychain
# doubles. Keep its startup cleanup confined to this test's scratch directory.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d "${TMPDIR:-/tmp}/orna-model.XXXXXX")
trap 'rm -rf "$work"' EXIT
{ echo 'import Foundation'; sed '/^import SwiftUI$/d; /^import UIKit$/d' App/MobileModel.swift; } > "$work/MobileModel.swift"
sed '/^import Security$/d; /^enum Vault /,$d' App/Vault.swift > "$work/Session.swift"
# Compile the app against its real transport too, so the test double cannot
# hide an incompatible production signature.
swiftc -swift-version 5 -typecheck Core/*.swift "$work"/*.swift ModelTests/Platform.swift
sed '/class NoRedirect/,$d; /^final class MobileService/,$d' Core/Transport.swift > "$work/ServiceTypes.swift"
sources=()
for source in Core/*.swift; do
    if [[ "$source" != Core/Transport.swift ]]; then sources+=("$source"); fi
done
swiftc -swift-version 5 "${sources[@]}" "$work"/*.swift ModelTests/*.swift -o "$work/test"
TMPDIR="$work" "$work/test"
