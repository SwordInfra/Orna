# Independent extension release (Linux)

Follow-up to [#68](https://github.com/SwordInfra/Orna/issues/68). This is the
first migration step; the existing macOS DMG/update feed remains unchanged
until a compatible native client is available.

The browser extension version comes from manifest.json. The Linux workflow
runs the existing extension validation before production publication, builds
the stable-ID direct-distribution payload, then packages it as a root-relative
ZIP. It never invokes a macOS runner. The archive has deterministic entry order,
timestamps and permissions, and is checked for unsafe names, duplicate paths,
symlinks, size limits, manifest version and pinned extension key before signing.

## Reproduce a ZIP

    npm ci
    node scripts/build-installer-payload.mjs /tmp/orna-extension
    version=$(node -p "require('./manifest.json').version")
    python3 scripts/build-extension-zip.py /tmp/orna-extension "/tmp/Orna-Extension-$version.zip"
    python3 scripts/build-extension-zip.py --verify "/tmp/Orna-Extension-$version.zip" "$version"

Use fresh output paths. The ZIP has manifest.json at its root and retains
installed-version.json and the stable manifest key. Do not remove a registered
browser extension during an upgrade.

## Release contract

R2 bucket: swordlab-downloads (private). The new keys are:

- orna/extension/releases/<sha256>/Orna-Extension-<version>.zip
- orna/extension/update.json

The signed feed contains base64 payload and signature fields, with an Ed25519
signature over the exact UTF-8 JSON payload containing kind (extension),
version, sha256 and size. Reuse the existing pinned update public key and
ORNA_UPDATE_SIGNING_KEY; do not rotate the key without a migration.
Clients must require the extension kind, verify the signature, check archive
size/hash and safely extract into a staging directory, then validate the
extension manifest before replacing the managed payload.

The signed feed is the only mutable pointer: upload the immutable archive
first and replace the no-store feed last. Content-Disposition on the feed
records its version for R2 preflight. The workflow serializes release runs,
skips an already published version and refuses older versions. A failed
archive upload never updates the feed. A failed release can be retried on main
without changing its version. PRs build an artifact but never publish.

Production publishing uses the existing CLOUDFLARE_API_TOKEN,
CLOUDFLARE_ACCOUNT_ID and ORNA_UPDATE_SIGNING_KEY settings.

## Migration order

1. Publish independent signed ZIPs from Linux (this change).
2. Expose the two narrowly scoped read-only routes at assets.swordlab.dev
   in swordlab-website, preserving the existing DMG routes.
3. Implement native download, independent versions, staged installation and
   compatibility migration from legacy DMGs; validate on macOS.
4. Switch native release routing to native changes only and stop embedding
   the extension in normal DMGs. Keep the legacy-compatible bridge available
   to installed legacy clients.
5. The official download page must display the latest extension version from
   the extension feed, not the native installer version. Its download link
   still points to the latest compatible native DMG; the displayed version
   must advance when only an extension ZIP is released.

Until the native migration is complete, the legacy DMG workflow is still
required and continues to run. Do not claim that macOS consumption is zero
until the native workflow is changed and extension-only CI is verified.
