# Pure-browser installation and update experiment

This is an isolated proof of concept, NOT a product release. No production
installer, Native Host, website, signing key or published artifacts are
changed. Only synthetic data and a disposable extension ID/profile are used.
The directory picker accepts a user-chosen **empty** directory; the test
uses its own directory in the user's home. No absolute path is required by
the product. The test portal substitutes the user's folder selection only.
A normal browser permission prompt must be approved; do not disable security
features or override file-system permissions.

The first experiment answers:
1. Can a secure web origin create a runnable extension tree via
   showDirectoryPicker({mode:'readwrite'})?
2. Can Chrome/Edge load it as an unpacked extension with a stable key?
3. Can a page of that extension select the same directory, prove it owns the
   installation, save the handle in IndexedDB, and replace its own JS/manifest?
4. Does runtime.reload() activate the new version without losing storage or
   the handle? Does a full browser restart preserve access, or require
   requestPermission / selection again?

Do not confuse Chromium smoke results with branded Chrome/Edge or
macOS/Windows acceptance. A successful per-file write is not an atomic
multi-file update; interruption, authenticity and cross-browser locking
are separate release gates.

## Run the isolated Linux experiment

Prerequisites: Node 22, Playwright dependencies, a desktop/Xvfb, isolated
D-Bus session, python3-dbus and python3-gi. Use a disposable profile. On an
interactive desktop run:

```sh
npm ci
ORNA_FS_BROWSER=/usr/bin/google-chrome-stable \
ORNA_FS_REPORT=/tmp/orna-pure-browser-chrome.json \
dbus-run-session -- node experiments/pure-browser/run.mjs
```

Substitute the Edge executable to repeat. The XDG portal responds with only
the freshly created fixture directory in the user's home. The harness invokes
the browser's real Load unpacked path as test instrumentation; a shipping
website cannot invoke that private API. Approve each browser-native write
permission dialog in the disposable test desktop. No pre-granted permission,
permission override, or native upgrade helper is used. The test cleans up its
directory and profile on completion. It uses a secure-context loopback web
origin and a newly generated key, never the real production extension ID.

## Initial measured result

Linux, Chrome for Testing 159.0.8154.6 and stable Google Chrome 158.0.8127.107 (both passed): the website wrote all six fixture
files, the browser registered the unpacked extension, the extension itself
obtained a second directory grant and rewrote its version module and
manifest from 0.0.1 to 0.0.2. Reload and a full browser restart preserved the
same extension ID, synthetic record, executable version and IndexedDB handle.

The write permission returned to `prompt` after reload and after restart.
The stored handle could regain permission through a user click and the real
browser prompt, without reselecting the directory; writing a new file then
succeeded. This is not proof of a permanent grant. Stable Edge and macOS/Windows still need separate verification.

## Experiment acceptance scope

Verify full Orna installation and in-browser upgrade on Chrome and Edge
on macOS and Windows. Check runtime identity, version, file integrity,
and whether directory permission can be recovered after restart. Keep
business functionality and production migration outside this experiment.
Existing product regression tests continue to cover business behavior.

## Phase 2 — actual release payload, measured 2026-12-02

Run the full-payload experiment from this draft branch (fetch the baseline
commit in advance):

```sh
npm ci
node --test experiments/pure-browser/package.test.mjs
ORNA_FS_BROWSER=/usr/bin/google-chrome-stable \
ORNA_FS_REPORT=/tmp/orna-full-payload.json \
dbus-run-session -- node experiments/pure-browser/full-run.mjs
```

The harness builds the existing 0.0.53 release and current 0.0.54 sources
with the standard distribution builder. Only experiment metadata, the
isolated identity, removal of Native Messaging, and the loopback fixture
are changed. A newly generated Ed25519 test key signs the complete file
inventory and SHA-256 digests. The page verifies every byte before writing;
the harness independently compares the resulting full tree. No native
installer is used. The extension updates changed files, deletes known
obsolete files, verifies the staged tree, and publishes the activation
marker last.

Linux Chrome for Testing 159: 302 installed files (5,581,328 bytes) and
294 upgraded files (5,551,495 bytes). The actual Orna backup import path
created three synthetic records, including imported page-7 PDF progress.
The actual record and cover stores, local account credential, theme and
language survived Reload and a browser restart. The credential is synthetic;
the test does NOT sign into production or claim server-side authentication
or native PDF progress capture. The saved directory handle returned to
`prompt` after restart and was reauthorized through the browser's own dialog.
See `full-chrome-for-testing-linux-evidence.json` for the measured report.

Six local package tests cover nested binary content, signature, size and
digest verification, unsafe paths, aliases/collisions, wrong installation
identity, activation ordering, and injected file-write failure. Not
publishing the marker after a failed write does NOT make a multi-file update
atomic: crash recovery is still a release gate.

PR #156 alone runs the experimental Chrome/Edge Linux matrix. Its CI
consent helper exercises the actual browser dialog using accessibility and
desktop clicks, rather than injecting permission grants. If that UI
cannot be identified the test fails; do not interpret an unexecuted
browser test as platform support.

Stable Microsoft Edge 158.0.4370.45 on Linux also completed the full
installation, upgrade, reload and restart sequence. See
`full-edge-linux-evidence.json`. Both reports predate the scope reduction:
their incidental business-data checks are historical evidence, not future
experiment gates. The current harness checks only installation, upgrade,
runtime identity/version and renewed file permission, without creating
reading records, account credentials or cover data.

The draft is not intended to merge or publish. Close it when installation
and upgrade have been verified on the target platforms; implement the
production architecture in a separate PR.
