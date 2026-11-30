# Independent extension release (Linux)

Follow-up to [#68](https://github.com/SwordInfra/Orna/issues/68). This is the
first implementation step. The old bundled DMG production workflow is
retired; there is no legacy client migration or compatibility bridge.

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

## Rollout order

1. Publish independent signed ZIPs from Linux and retire the legacy bundled DMG
   publication workflow (this change). Native preview CI is scoped to native
   changes.
2. Expose the two narrowly scoped read-only routes at assets.swordlab.dev
   in swordlab-website.
3. Implement the new online installer, independent native version, staged
   installation, and native-only update workflow. No compatibility bridge or
   upgrade path from pre-split installers is required.
4. Replace the official download with the new native DMG after its CI passes.
   The download page displays the latest extension version from the extension
   feed, not the native installer version. Its visible version must advance
   when only an extension ZIP is released.

The last published DMG may remain downloadable until the new installer is
released, but no new legacy DMG will be published. The preview build still
tests the old native code until the replacement is ready; it cannot upload to R2.
