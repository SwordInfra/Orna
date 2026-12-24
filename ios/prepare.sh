#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v xcodegen >/dev/null; then
  echo 'Install XcodeGen first (brew install xcodegen).' >&2
  exit 1
fi
if [[ ! -d node_modules/pdfjs-dist || ! -d node_modules/esbuild ]]; then
  echo 'Run npm ci at the repository root first.' >&2
  exit 1
fi

# Keep the folder reference intact so relative worker, CMap and font URLs resolve.
rm -rf ios/Generated/OrnaReader
node ios/Reader/build.mjs ios/Generated/OrnaReader
cd ios
xcodegen generate --spec project.yml
